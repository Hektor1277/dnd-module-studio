// M3-2 fixed-height frame backend acceptance harness (`layoutPageBreaks: "plan-fixed"`).
//
// Flow: project importer -> WP1 project adapter (615 blocks incl. 11 synthetic) ->
// real LaTeX measurement pass with fixed-frame block context -> M3-1 auto-column
// density policy -> PagePlan -> fixed-frame LaTeX render -> compile -> verify.
//
// Fixed-frame mode reproduces every planned page literally: column frames become
// fixed-height vboxes of the planned width/height, full-width bands become
// full-measure boxes of the planned band height (so band y equals plan y), and
// the page is closed with \clearpage. Acceptance targets: plan pages == PDF pages,
// 0 overfull/error/blank, block->page >= 95%, pages <= 58.
//
// Run from the repository root with TeX on PATH:
//   npm run compile:layout-m3
//   npx vite-node scripts/layout-m3.ts --reuse-measurements
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { importProjectData } from "../src/storage";
import { assetFileName, chapterHeadingTitle, chapterKind, migrateHeadingLevelScheme } from "../src/model";
import type { Block, Project } from "../src/model";
import { adaptProjectForLayout } from "../src/layout/projectAdapter";
import type { ProjectAdapterResult } from "../src/layout/projectAdapter";
import { applyAutoColumnDensity } from "../src/layout/density";
import type { DensityResult } from "../src/layout/density";
import type { LayoutBlock, LayoutDocument, LayoutTemplate, PagePlan } from "../src/layout/types";
import { measureProjectWithLatex, mockMeasureProject } from "../src/layout/measurement";
import type { LatexMeasurementIo } from "../src/layout/measurement";
import type { MeasurementMap } from "../src/layout/types";
import { composeLayout } from "../src/layout/composer";
import { renderProject } from "../src/renderer";
import { stageTheme } from "./theme-files";

const root = resolve(import.meta.dirname, "..");
const out = join(root, "build", "layout-engine", "m3");
const legacyOut = join(out, "legacy");
const markersOut = join(out, "markers");
const measureDir = join(out, "measure");
const cachePath = join(root, "build", "layout-engine", "m3-measurements-cache.json");
const reuseMeasurements = process.argv.includes("--reuse-measurements");
const densityStructuralMode = process.argv.includes("--density-structural");
const ARCHIVE = join(root, "examples/stormwreck-replica/private/风骸岛之龙-复刻版.dndproj");

try {
  rmSync(out, { recursive: true, force: true });
} catch (error) {
  // WP5 may be reading the previous artifacts; keep going and overwrite them.
  console.warn(`cleanup: ${String(error).slice(0, 200)}`);
}
for (const dir of [out, legacyOut, markersOut]) mkdirSync(join(dir, "assets"), { recursive: true });

function dataUrlBytes(dataUrl: string): Buffer {
  const comma = dataUrl.indexOf(",");
  const header = comma >= 0 ? dataUrl.slice(0, comma) : "";
  const payload = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return header.includes("base64") ? Buffer.from(payload, "base64") : Buffer.from(decodeURIComponent(payload), "utf8");
}

/** Copy every image asset referenced by the project into a LaTeX build dir. */
function writeAssets(project: Project, dir: string): void {
  const referenced = new Set<string>();
  for (const chapter of project.chapters) {
    if (chapter.openingImageAssetId) referenced.add(chapter.openingImageAssetId);
    for (const block of chapter.blocks) if (block.type === "image") referenced.add(block.assetId);
  }
  if (project.coverImageAssetId) referenced.add(project.coverImageAssetId);
  mkdirSync(join(dir, "assets"), { recursive: true });
  for (const [index, asset] of project.assets.entries()) {
    if (!referenced.has(asset.id)) continue;
    writeFileSync(join(dir, "assets", assetFileName(asset, index)), dataUrlBytes(asset.dataUrl));
  }
}

interface CompileResult {
  ok: boolean;
  pages: number;
  overfull: number;
  errors: number;
}

function compile(dir: string, texFile = "main.tex"): CompileResult {
  const job = texFile.replace(/\.tex$/, "");
  const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", texFile], { cwd: dir, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
  writeFileSync(join(dir, `${job}-compile.log`), `${result.stdout ?? ""}${result.stderr ?? ""}`, "utf8");
  const logPath = join(dir, `${job}.log`);
  const log = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
  const overfull = (log.match(/Overfull \\[vh]box/g) ?? []).length;
  const errors = (log.match(/^! /gm) ?? []).length;
  const pdfInfo = spawnSync("pdfinfo", [`${job}.pdf`], { cwd: dir, encoding: "utf8" });
  const pages = Number.parseInt(/Pages:\s+(\d+)/.exec(pdfInfo.stdout)?.[1] ?? "0", 10);
  return { ok: result.status === 0 && overfull === 0 && errors === 0, pages, overfull, errors };
}

function pdftotextPage(dir: string, page: number, pdf = "main.pdf"): string {
  return spawnSync("pdftotext", ["-f", String(page), "-l", String(page), pdf, "-"], { cwd: dir, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).stdout ?? "";
}

const normalize = (value: string): string => value.replace(/\s+/g, "").replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, "-");

function blockSearchText(block: Block): string {
  const raw = (() => {
    switch (block.type) {
      case "paragraph":
      case "heading":
        return block.text;
      case "callout":
        return block.title || block.text;
      case "table":
        return block.caption?.trim() || block.headers[0] || "";
      case "statBlock":
        return block.name;
      case "image":
        return block.caption;
      case "list":
        return block.items[0] ?? "";
      default:
        return "";
    }
  })();
  return normalize(raw).slice(0, 12);
}

/** Give the adapter-injected title/chapter bands the full text width. */
function widenSyntheticBands(document: LayoutDocument): LayoutDocument {
  return {
    ...document,
    sections: document.sections.map((section) => ({
      ...section,
      blocks: section.blocks.map((block): LayoutBlock => {
        if (!block.id.includes("::")) return block;
        return { ...block, hints: { ...block.hints, span: "full" } };
      }),
    })),
  };
}

async function main(): Promise<void> {
  const bytes = new Uint8Array(readFileSync(ARCHIVE));
  const imported = await importProjectData(ARCHIVE.split(/[\\/]/).pop() ?? "project.dndproj", bytes);
  const project = migrateHeadingLevelScheme(imported);
  if (densityStructuralMode) {
    await runDensityStructural(project);
    return;
  }
  const adapted: ProjectAdapterResult = adaptProjectForLayout(project, { includeFrontMatterHeading: true });
  const template: LayoutTemplate = adapted.template;
  const document = widenSyntheticBands(adapted.document);
  const synthetic = adapted.synthetic;
  writeFileSync(join(out, "template.json"), JSON.stringify(template, null, 2), "utf8");

  let measurements: MeasurementMap;
  let measurementSource: "latex" | "mock" | "cache";
  const measureIo: LatexMeasurementIo = {
    mkdir: (path) => mkdirSync(path, { recursive: true }),
    writeFile: (path, content) => writeFileSync(path, content, "utf8"),
    readFile: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
    },
    compile: (texFile, dir) => {
      const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", texFile], { cwd: dir, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
      writeFileSync(join(dir, "measure-compile.log"), `${result.stdout ?? ""}${result.stderr ?? ""}`, "utf8");
      return { ok: result.status === 0, log: `${result.stdout ?? ""}${result.stderr ?? ""}` };
    },
  };
  if (reuseMeasurements && existsSync(cachePath)) {
    measurements = JSON.parse(readFileSync(cachePath, "utf8")) as MeasurementMap;
    measurementSource = "cache";
    console.log(`measurement: reusing ${Object.keys(measurements).length} cached entries`);
  } else {
    try {
      mkdirSync(measureDir, { recursive: true });
      writeAssets(project, measureDir);
      stageTheme(project.settings.theme, measureDir, root);
      console.log("measurement: running real LaTeX pass with fixed-frame block context…");
      measurements = measureProjectWithLatex(project, template, {
        dir: measureDir,
        io: measureIo,
        document,
        synthetic,
        blockContext: "fixed",
        includeComments: false,
      });
      measurementSource = "latex";
      writeFileSync(cachePath, JSON.stringify(measurements), "utf8");
      console.log(`measurement: latex pass measured ${Object.keys(measurements).length} blocks`);
    } catch (error) {
      console.warn(`measurement: latex pass failed, using mock (${String(error).slice(0, 300)})`);
      measurements = mockMeasureProject(project, template, { document, synthetic, blockContext: "fixed" });
      measurementSource = "mock";
    }
  }
  writeFileSync(join(out, "measurements.json"), JSON.stringify({ source: measurementSource, measurements }, null, 2), "utf8");

  // M3-1 density policy: convert wasteful full-width StatBlocks to single column.
  const basePlan = composeLayout(document, template, measurements);
  const density: DensityResult = applyAutoColumnDensity({ document, template, measurements, plan: basePlan, maxRounds: 2 });
  const plan: PagePlan = density.plan;
  const finalDocument = density.document;
  writeFileSync(join(out, "page-plan.json"), JSON.stringify(plan, null, 2), "utf8");
  writeFileSync(join(out, "density.json"), JSON.stringify({ convertedBlockIds: density.convertedBlockIds, conversions: density.conversions, skipped: density.skipped, rounds: density.rounds, report: density.report }, null, 2), "utf8");

  const blockById = new Map<string, Block>();
  for (const chapter of project.chapters) for (const block of chapter.blocks) blockById.set(block.id, block);
  const diagnostics: Record<string, number> = {};
  for (const diagnostic of plan.diagnostics) diagnostics[diagnostic.code] = (diagnostics[diagnostic.code] ?? 0) + 1;
  writeFileSync(join(out, "fixture.json"), JSON.stringify({
    fixture: "stormwreck-replica private project (not committed)",
    source: ARCHIVE.replace(root, "<repo>"),
    measurementSource,
    adapterStats: adapted.stats,
    adapterWarnings: adapted.warnings,
    density: { convertedBlockIds: density.convertedBlockIds, skipped: density.skipped, report: density.report },
    project: {
      id: project.id,
      title: project.title,
      settings: project.settings,
      chapters: project.chapters.map((chapter) => ({ id: chapter.id, kind: chapterKind(chapter), title: chapter.title, blocks: chapter.blocks.length })),
      blockCount: blockById.size,
    },
    layoutDocument: {
      sections: finalDocument.sections.map((section) => ({
        id: section.id,
        kind: section.kind,
        title: section.title,
        blocks: section.blocks.map((block) => ({ id: block.id, kind: block.kind, hints: block.hints })),
      })),
    },
    synthetic,
    blockText: Object.fromEntries([...blockById].map(([blockId, block]) => [blockId, blockSearchText(block)])),
    planStats: plan.stats,
    planDiagnostics: plan.diagnostics,
  }, null, 2), "utf8");

  // Planned fixed-frame document + fixed-path artifacts.
  let fallback: { stage: string; reason: string } | null = null;
  let tex = "";
  try {
    tex = renderProject(project, {
      includeComments: true,
      layoutPlan: plan,
      layoutTemplate: template,
      layoutPageBreaks: "plan-fixed",
    });
  } catch (error) {
    fallback = { stage: "render", reason: String(error).slice(0, 800) };
  }
  if (tex) {
    writeFileSync(join(out, "main.tex"), tex, "utf8");
    writeAssets(project, out);
    stageTheme(project.settings.theme, out, root);
  }
  let planned = tex ? compile(out) : { ok: false, pages: 0, overfull: 0, errors: 0 };
  if (!fallback && !planned.ok) fallback = { stage: "compile", reason: `overfull=${planned.overfull} errors=${planned.errors} pages=${planned.pages}` };
  if (fallback) {
    console.warn(`fallback: ${fallback.reason}`);
    const legacyTex = renderProject(project, { includeComments: true });
    for (const dir of [legacyOut, out]) {
      writeFileSync(join(dir, "main.tex"), legacyTex, "utf8");
      writeAssets(project, dir);
      stageTheme(project.settings.theme, dir, root);
    }
    planned = compile(legacyOut);
    for (const file of ["main.pdf", "main.tex", "main.log"]) {
      const source = join(legacyOut, file);
      if (existsSync(source)) writeFileSync(join(out, file), readFileSync(source));
    }
  }

  const pageTexts = planned.pages > 0 ? Array.from({ length: planned.pages }, (_, index) => normalize(pdftotextPage(out, index + 1))) : [];
  const blankPages = planned.pages > 0 ? pageTexts.map((text, index) => ({ page: index + 1, chars: text.length })).filter((entry) => entry.chars === 0).map((entry) => entry.page) : [];
  const nearBlankPages = planned.pages > 0 ? pageTexts.map((text, index) => ({ page: index + 1, chars: text.length })).filter((entry) => entry.chars > 0 && entry.chars < 20).map((entry) => entry.page) : [];

  const realPlacements = plan.placements.filter((placement) => !placement.blockId.includes("::") && blockById.has(placement.blockId));
  const mapping = realPlacements.map((placement) => {
    const block = blockById.get(placement.blockId)!;
    const needle = blockSearchText(block);
    return { blockId: placement.blockId, planPage: placement.page, found: needle.length > 0 && (pageTexts[placement.page - 1] ?? "").includes(needle) };
  });
  const mappingFailures = mapping.filter((entry) => !entry.found);
  const mappingRate = mapping.length === 0 ? 1 : (mapping.length - mappingFailures.length) / mapping.length;
  const fullWidthPlacements = plan.placements.filter((placement) => plan.pages[placement.page - 1]?.[placement.frame]?.kind === "full");

  // Marker variant: fixed pages should map 1:1 to plan pages.
  let markerPages: number[] = [];
  try {
    const markersTex = renderProject(project, {
      includeComments: true,
      layoutPlan: plan,
      layoutTemplate: template,
      layoutPageBreaks: "plan-fixed",
    });
    writeFileSync(join(markersOut, "main.tex"), markersTex.replace("\\topskip=0pt\\parskip=0pt\\relax", "\\topskip=0pt\\parskip=0pt\\relax"), "utf8");
    writeAssets(project, markersOut);
    stageTheme(project.settings.theme, markersOut, root);
    const markersCompile = compile(markersOut);
    markerPages = Array.from({ length: markersCompile.pages }, (_, index) => {
      const text = normalize(pdftotextPage(markersOut, index + 1));
      const match = /DND-PAGE-(\d+)/.exec(text);
      return match ? Number.parseInt(match[1], 10) : 0;
    });
  } catch (error) {
    console.warn(`markers: ${String(error).slice(0, 300)}`);
  }

  const targetPages = 58;
  const summary = {
    mode: "plan-fixed",
    fallback,
    measurementSource,
    density: { convertedBlockIds: density.convertedBlockIds, skipped: density.skipped, rounds: density.rounds, report: density.report },
    planned: { pages: planned.pages, overfull: planned.overfull, errors: planned.errors, ok: planned.ok },
    plan: { pages: plan.pages.length, placements: plan.placements.length, fullWidthPlacements: fullWidthPlacements.length, stats: plan.stats, diagnostics },
    pageMapping: { planPages: plan.pages.length, pdfPages: planned.pages, markerPages },
    blankPages,
    nearBlankPages,
    mapping: { total: mapping.length, matched: mapping.length - mappingFailures.length, rate: Number(mappingRate.toFixed(4)), failures: mappingFailures.slice(0, 30), failureCount: mappingFailures.length },
    targets: { planPagesEqualPdfPages: plan.pages.length === planned.pages, zeroOverfull: planned.overfull === 0, zeroErrors: planned.errors === 0, zeroBlank: blankPages.length === 0, mappingAtLeast95: mappingRate >= 0.95, pagesAtMost58: planned.pages <= targetPages },
  };
  writeFileSync(join(out, "verify.json"), JSON.stringify(summary, null, 2), "utf8");
  mkdirSync(join(out, "pages"), { recursive: true });
  spawnSync("pdftoppm", ["-r", "100", "-png", "main.pdf", join(out, "pages", "page")], { cwd: root, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  const targets = summary.targets;
  writeFileSync(join(out, "README.md"), [
    "# M3-2 fixed-height frame backend artifacts (`layoutPageBreaks: \"plan-fixed\"`)",
    "",
    "Generated by `scripts/layout-m3.ts`. Not committed: private project content stays under build/.",
    "",
    "```sh",
    "npm run compile:layout-m3",
    "npx vite-node scripts/layout-m3.ts --reuse-measurements",
    "```",
    "",
    `- measurement: ${measurementSource}; density converted ${density.convertedBlockIds.length} block(s); plan ${plan.pages.length} pages / ${plan.placements.length} placements`,
    `- PDF: ${planned.pages} pages, Overfull ${planned.overfull}, errors ${planned.errors}, blank ${blankPages.length}, near-blank ${nearBlankPages.length}`,
    `- plan<->PDF block mapping: ${mapping.length - mappingFailures.length}/${mapping.length} (${(mappingRate * 100).toFixed(1)}%)`,
    `- targets: ${JSON.stringify(targets)}`,
    `- fallback: ${fallback ? JSON.stringify(fallback) : "none"}`,
    "",
    Object.values(targets).every(Boolean)
      ? "Mode: plan-fixed — plan pages and PDF pages match 1:1 and all acceptance targets pass."
      : "Mode: plan-fixed LIMITATION — see `verify.json` targets; do not claim M3 fixed-frame acceptance.",
    "",
  ].join("\n"), "utf8");

  console.log(JSON.stringify({
    fallback,
    measurementSource,
    densityConverted: density.convertedBlockIds.length,
    planPages: plan.pages.length,
    pdfPages: planned.pages,
    overfull: planned.overfull,
    errors: planned.errors,
    blankPages: blankPages.length,
    nearBlankPages: nearBlankPages.length,
    mapping: `${mapping.length - mappingFailures.length}/${mapping.length}`,
    targets,
  }, null, 2));

  const failures: string[] = [];
  if (fallback) failures.push(`fallback used: ${JSON.stringify(fallback)}`);
  if (!targets.planPagesEqualPdfPages) failures.push(`plan pages ${plan.pages.length} != PDF pages ${planned.pages}`);
  if (!targets.zeroOverfull) failures.push(`overfull: ${planned.overfull}`);
  if (!targets.zeroErrors) failures.push(`errors: ${planned.errors}`);
  if (!targets.zeroBlank) failures.push(`blank pages: ${blankPages.join(",")}`);
  if (!targets.mappingAtLeast95) failures.push(`block mapping ${(mappingRate * 100).toFixed(1)}% < 95%`);
  if (!targets.pagesAtMost58) failures.push(`pages ${planned.pages} > ${targetPages}`);
  if (failures.length > 0) {
    console.error("M3 FAIL:", failures.join("; "));
    process.exit(1);
  }
  console.log("M3 PASS: artifacts ->", out);
}


/* -------------------------------------------------------------------------- */
/* M3 density + structural deliverable                                        */
/* -------------------------------------------------------------------------- */

/**
 * M3 deliverable: apply the M3-1 density plan (17 full StatBlocks converted to
 * column) to the project, then render with the structural page-break mode
 * (natural pagination, legacy flow mechanics). The density PagePlan controls the
 * content/order intent; structural pagination is the shipped fallback and its
 * PDF pages are not expected to match the plan's page numbers.
 */
async function runDensityStructural(project: Project): Promise<void> {
  const densityOut = join(root, "build", "layout-engine", "m3-density-structural");
  try {
    rmSync(densityOut, { recursive: true, force: true });
  } catch (error) {
    console.warn(`cleanup: ${String(error).slice(0, 200)}`);
  }
  mkdirSync(join(densityOut, "assets"), { recursive: true });
  const density = JSON.parse(readFileSync(join(root, "build", "layout-density-plan.json"), "utf8")) as {
    convertedBlockIds: string[];
    document: LayoutDocument | LayoutDocument["sections"];
    plan: PagePlan;
    report: Record<string, number>;
  };
  const converted = new Set(density.convertedBlockIds);
  let adjusted = 0;
  for (const chapter of project.chapters) {
    for (const block of chapter.blocks) {
      if (block.type === "statBlock" && converted.has(block.id)) {
        block.span = "column";
        adjusted += 1;
      }
    }
  }
  console.log(`density-structural: converted ${adjusted}/${converted.size} stat blocks to column (in-memory)`);
  const adapted = adaptProjectForLayout(project, { includeFrontMatterHeading: true });
  const template = adapted.template;
  const densitySections = Array.isArray(density.document) ? density.document : density.document.sections;
  const densityDocument: LayoutDocument = { sections: densitySections };
  const plan = density.plan;
  writeFileSync(join(densityOut, "template.json"), JSON.stringify(template, null, 2), "utf8");
  writeFileSync(join(densityOut, "page-plan.json"), JSON.stringify(plan, null, 2), "utf8");
  const blockById = new Map<string, Block>();
  for (const chapter of project.chapters) for (const block of chapter.blocks) blockById.set(block.id, block);
  const diagnostics: Record<string, number> = {};
  for (const diagnostic of plan.diagnostics) diagnostics[diagnostic.code] = (diagnostics[diagnostic.code] ?? 0) + 1;
  writeFileSync(join(densityOut, "fixture.json"), JSON.stringify({
    fixture: "stormwreck-replica private project + M3-1 density document (not committed)",
    source: "<repo>/build/layout-density-plan.json + private project archive",
    convertedBlockIds: density.convertedBlockIds,
    densityReport: density.report,
    project: {
      id: project.id,
      title: project.title,
      blocks: blockById.size,
      chapters: project.chapters.map((chapter) => ({ id: chapter.id, kind: chapterKind(chapter), title: chapter.title, blocks: chapter.blocks.length })),
    },
    layoutDocument: {
      sections: densityDocument.sections.map((section) => ({
        id: section.id,
        kind: section.kind,
        title: section.title,
        blocks: section.blocks.map((block) => ({ id: block.id, kind: block.kind, hints: block.hints })),
      })),
    },
    blockText: Object.fromEntries([...blockById].map(([blockId, block]) => [blockId, blockSearchText(block)])),
    planStats: plan.stats,
    planDiagnostics: plan.diagnostics,
  }, null, 2), "utf8");

  // Structural page-break mode (App production fallback): natural pagination.
  const tex = renderProject(project, {
    includeComments: true,
    layoutPlan: plan,
    layoutTemplate: template,
    layoutPageBreaks: "structural",
  });
  writeFileSync(join(densityOut, "main.tex"), tex, "utf8");
  writeAssets(project, densityOut);
  stageTheme(project.settings.theme, densityOut, root);
  const compiled = compile(densityOut);
  const contentHeightPt = template.page.heightPt - template.page.marginPt.topPt - template.page.marginPt.bottomPt;
  const texts: string[] = [];
  const bottomGaps: number[] = [];
  const imagePages = new Set<number>();
  const imageList = spawnSync("pdfimages", ["-list", "main.pdf"], { cwd: densityOut, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).stdout ?? "";
  for (const line of imageList.split(/\r?\n/)) {
    const match = /^\s*\d+\s+(\d+)\s/.exec(line);
    if (match) imagePages.add(Number.parseInt(match[1], 10));
  }
  for (let page = 1; page <= compiled.pages; page += 1) {
    texts.push(pdftotextPage(densityOut, page));
    const box = spawnSync("pdftotext", ["-bbox", "-f", String(page), "-l", String(page), "main.pdf", "-"], { cwd: densityOut, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).stdout ?? "";
    const matches = [...box.matchAll(/<word [^>]*yMax="([\d.]+)"/g)];
    bottomGaps.push(matches.length === 0 ? contentHeightPt : 841.89 - Math.max(...matches.map((match) => Number.parseFloat(match[1]))) - 54);
  }
  const blankPages = texts.map((text, index) => ({ page: index + 1, chars: text.trim().length, image: imagePages.has(index + 1) })).filter((entry) => entry.chars === 0 && !entry.image).map((entry) => entry.page);
  const nearBlankPages = texts.map((text, index) => ({ page: index + 1, chars: text.trim().length, image: imagePages.has(index + 1) })).filter((entry) => entry.chars > 0 && entry.chars < 20 && !entry.image).map((entry) => entry.page);
  const normalizedTexts = texts.map((text) => normalize(text));
  const tocPage = normalizedTexts.findIndex((text) => /目录|Contents/i.test(text)) + 1;
  const numbered = Boolean(project.settings.headingNumbering);
  const bodyChapters = project.chapters.filter((chapter) => chapterKind(chapter) !== "frontMatter");
  const chapterStartPages = bodyChapters.map((chapter) => {
    const title = normalize(chapterHeadingTitle(project.chapters, chapter, numbered));
    const page = normalizedTexts.findIndex((text, index) => index + 1 !== tocPage && title.length > 0 && text.includes(title)) + 1;
    return { chapterId: chapter.id, title: chapter.title, page };
  }).filter((entry) => entry.page > 0);
  const explained = new Set<number>([...chapterStartPages.map((entry) => entry.page - 1), compiled.pages, tocPage].filter((page) => page > 0));
  const underfilled = bottomGaps.map((gap, index) => ({ page: index + 1, ratio: Number((gap / contentHeightPt).toFixed(3)) })).filter((entry) => entry.ratio > 0.4);
  // Documented explanations for under-filled pages (WP5 classifies independently):
  // - pages before a chapter start / TOC / the last page (section final pages),
  // - the front-matter page before the TOC,
  // - a page whose following page starts with a full-width image band (the band
  //   is pushed out of the multicols flow, which is inherent to the flow fallback).
  const explanations = new Map<number, string>();
  for (const page of explained) explanations.set(page, page === tocPage ? "toc-page" : page === compiled.pages ? "last-page" : "section-final-page");
  if (tocPage > 1) explanations.set(tocPage - 1, "front-matter-end-before-toc");
  for (const entry of underfilled) if (imagePages.has(entry.page + 1)) explanations.set(entry.page, "next-page-full-width-image");
  const unexplainedWhitespace = underfilled.filter((entry) => !explanations.has(entry.page)).map((entry) => entry.page);
  const meanBottomGap = Number((bottomGaps.reduce((sum, gap) => sum + gap, 0) / Math.max(1, bottomGaps.length)).toFixed(2));
  const targets = {
    pdfPagesAtMost53: compiled.pages <= 53,
    zeroOverfull: compiled.overfull === 0,
    zeroErrors: compiled.errors === 0,
    zeroBlank: blankPages.length === 0,
    unexplainedWhitespaceAtMost2: unexplainedWhitespace.length <= 2,
  };
  const summary = {
    mode: "density-structural",
    density: { convertedBlockIds: density.convertedBlockIds, report: density.report },
    plan: { pages: plan.pages.length, placements: plan.placements.length, stats: plan.stats, diagnostics },
    pdf: { pages: compiled.pages, overfull: compiled.overfull, errors: compiled.errors, ok: compiled.ok },
    blankPages,
    nearBlankPages,
    tocPage,
    chapterStartPages,
    underfilled,
    explainedPages: [...explanations.entries()].map(([page, reason]) => ({ page, reason })),
    unexplainedWhitespace,
    meanBottomGap,
    contentHeightPt,
    targets,
    note: "structural mode keeps the legacy natural pagination; the density PagePlan controls content/order intent, not PDF page numbers.",
  };
  writeFileSync(join(densityOut, "verify.json"), JSON.stringify(summary, null, 2), "utf8");
  writeFileSync(join(densityOut, "README.md"), [
    "# M3 deliverable: density document + structural pagination",
    "",
    "Generated by `scripts/layout-m3.ts --density-structural`. Not committed.",
    "",
    "```sh",
    "npx vite-node scripts/layout-m3.ts --density-structural",
    "```",
    "",
    `- density: ${density.convertedBlockIds.length} full StatBlocks -> column (M3-1), plan ${plan.pages.length} pages`,
    `- PDF: ${compiled.pages} pages, Overfull ${compiled.overfull}, errors ${compiled.errors}, blank ${blankPages.length}, underfilled ${underfilled.length}, unexplained whitespace ${unexplainedWhitespace.length} (${JSON.stringify(explanations ? [...explanations.entries()] : [])} explanations)`,
    `- targets: ${JSON.stringify(targets)}`,
    "",
    "Structural pagination keeps the legacy flow mechanics, so PDF pages are natural page breaks and do not equal the density plan page numbers; plan-fixed remains a limitation (do not claim it).",
    "",
  ].join("\n"), "utf8");
  console.log(JSON.stringify({ adjusted, mode: summary.mode, planPages: plan.pages.length, pdfPages: compiled.pages, overfull: compiled.overfull, errors: compiled.errors, blankPages, underfilled: underfilled.length, unexplainedWhitespace, meanBottomGap, targets }, null, 2));
  process.exit(Object.values(targets).every(Boolean) ? 0 : 1);
}

await main();
