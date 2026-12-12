// M2-2 real-project PagePlan LaTeX compilation harness.
//
// Loads the full structured project through the editor importer, adapts it to a
// layout document with the WP1 project adapter (`adaptProjectForLayout`), measures
// blocks with the real LaTeX measurement pass (theme-aware fallback to the mock),
// composes a PagePlan, renders the planned LaTeX document and compiles it.
//
// Fixed artifacts: build/layout-engine/m2/{main.pdf,page-plan.json,template.json,
// fixture.json,verify.json,main.log,README.md,pages/}. Extra diagnostics:
// markers/ (same document with invisible page markers, used to map plan pages to
// PDF pages), structural/ (structural page-break variant), legacy/ (flow baseline).
//
// The planned path falls back to the legacy flow renderer only when rendering or
// compilation fails; a plan/PDF pagination mismatch is reported as FAIL (never
// silently downgraded).
//
// Run from the repository root with TeX on PATH:
//   npm run compile:layout-m2
//   npx vite-node scripts/layout-m2.ts --reuse-measurements
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { importProjectData } from "../src/storage";
import { assetFileName, chapterKind, migrateHeadingLevelScheme } from "../src/model";
import type { Block, Project } from "../src/model";
import { adaptProjectForLayout, formatAdapterStats } from "../src/layout/projectAdapter";
import type { ProjectAdapterResult } from "../src/layout/projectAdapter";
import type { LayoutTemplate, PagePlan } from "../src/layout/types";
import { renderLatex } from "../src/layout/backends/latex";
import { measureProjectWithLatex, mockMeasureProject } from "../src/layout/measurement";
import type { LatexMeasurementIo } from "../src/layout/measurement";
import type { MeasurementMap } from "../src/layout/types";
import { composeLayout } from "../src/layout/composer";
import { renderProject } from "../src/renderer";
import { stageTheme } from "./theme-files";

const root = resolve(import.meta.dirname, "..");
/** Time-boxed M2 variants: strict (deliverable attempt), structural fallback, column-stat experiment. */
const structuralMode = process.argv.includes("--structural");
const columnStatMode = process.argv.includes("--column-stat");
const outName = structuralMode && columnStatMode ? "m2-columnstat-structural" : structuralMode ? "m2-structural" : columnStatMode ? "m2-columnstat" : "m2";
const out = join(root, "build", "layout-engine", outName);
const legacyOut = join(out, "legacy");
const structuralOut = join(out, "structural");
const markersOut = join(out, "markers");
const measureDir = join(out, "measure");
const cachePath = join(root, "build", "layout-engine", `${outName}-measurements-cache.json`);
const reuseMeasurements = process.argv.includes("--reuse-measurements");
const pageBreaksMode: "plan" | "structural" = structuralMode ? "structural" : "plan";
const ARCHIVE = join(root, "examples/stormwreck-replica/private/风骸岛之龙-复刻版.dndproj");

rmSync(out, { recursive: true, force: true });
for (const dir of [out, legacyOut, structuralOut, markersOut]) {
  mkdirSync(join(dir, "assets"), { recursive: true });
}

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

function compile(dir: string): CompileResult {
  const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: dir, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
  writeFileSync(join(dir, "compile.log"), `${result.stdout ?? ""}${result.stderr ?? ""}`, "utf8");
  const logPath = join(dir, "main.log");
  const log = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
  const overfull = (log.match(/Overfull \\[vh]box/g) ?? []).length;
  const errors = (log.match(/^! /gm) ?? []).length;
  const pdfInfo = spawnSync("pdfinfo", ["main.pdf"], { cwd: dir, encoding: "utf8" });
  const pages = Number.parseInt(/Pages:\s+(\d+)/.exec(pdfInfo.stdout)?.[1] ?? "0", 10);
  return { ok: result.status === 0 && overfull === 0 && errors === 0, pages, overfull, errors };
}

function pdftotextPage(dir: string, page: number): string {
  return spawnSync("pdftotext", ["-f", String(page), "-l", String(page), "main.pdf", "-"], { cwd: dir, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).stdout ?? "";
}

const normalize = (value: string): string => value.replace(/\s+/g, "").replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, "-");

/** PDF pages, per-page normalized text, bottom text gap and image pages. */
function readPdf(dir: string): { pages: number; texts: string[]; bottomGaps: number[]; imagePages: Set<number> } {
  const pdfInfo = spawnSync("pdfinfo", ["main.pdf"], { cwd: dir, encoding: "utf8" });
  const pages = Number.parseInt(/Pages:\s+(\d+)/.exec(pdfInfo.stdout)?.[1] ?? "0", 10);
  const texts: string[] = [];
  const bottomGaps: number[] = [];
  for (let page = 1; page <= pages; page += 1) {
    texts.push(pdftotextPage(dir, page));
    const box = spawnSync("pdftotext", ["-bbox", "-f", String(page), "-l", String(page), "main.pdf", "-"], { cwd: dir, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).stdout ?? "";
    const matches = [...box.matchAll(/<word [^>]*yMax="([\d.]+)"/g)];
    bottomGaps.push(matches.length === 0 ? 0 : Number((841.89 - Math.max(...matches.map((match) => Number.parseFloat(match[1])))).toFixed(1)));
  }
  const imageList = spawnSync("pdfimages", ["-list", "main.pdf"], { cwd: dir, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).stdout ?? "";
  const imagePages = new Set<number>();
  for (const line of imageList.split(/\r?\n/)) {
    const match = /^\s*\d+\s+(\d+)\s/.exec(line);
    if (match) imagePages.add(Number.parseInt(match[1], 10));
  }
  return { pages, texts, bottomGaps, imagePages };
}

/** Searchable head text per block id (12 normalized characters). */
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

/** Map planned pages to PDF pages by invisible `DND-PAGE-<n>` markers. */
function readPageMarkers(dir: string, pageCount: number): Map<number, number[]> {
  const mapping = new Map<number, number[]>();
  for (let page = 1; page <= pageCount; page += 1) {
    const text = normalize(pdftotextPage(dir, page));
    for (const match of text.matchAll(/DND-PAGE-(\d+)/g)) {
      const planPage = Number.parseInt(match[1], 10);
      mapping.set(planPage, [...(mapping.get(planPage) ?? []), page]);
    }
  }
  return mapping;
}

async function main(): Promise<void> {
  const bytes = new Uint8Array(readFileSync(ARCHIVE));
  const imported = await importProjectData(ARCHIVE.split(/[\\/]/).pop() ?? "project.dndproj", bytes);
  const project = migrateHeadingLevelScheme(imported);
  // Time-boxed experiment: treat the listed wasteful full-width stat blocks as
  // column components on an in-memory copy; the private project is untouched.
  if (columnStatMode) {
    const columnStatIds = new Set(["statBlock-558", "statBlock-566", "statBlock-567", "statBlock-572", "statBlock-574", "statBlock-594", "statBlock-598", "statBlock-602"]);
    let converted = 0;
    for (const chapter of project.chapters) {
      for (const block of chapter.blocks) {
        if (block.type !== "statBlock" || !columnStatIds.has(block.id)) continue;
        block.span = "column";
        converted += 1;
      }
    }
    console.log(`column-stat experiment: converted ${converted}/${columnStatIds.size} stat blocks to column`);
  }
  const adapted: ProjectAdapterResult = adaptProjectForLayout(project, { includeFrontMatterHeading: true });
  const template: LayoutTemplate = adapted.template;
  const document = adapted.document;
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
      console.log("measurement: running real LaTeX pass…");
      measurements = measureProjectWithLatex(project, template, { dir: measureDir, io: measureIo, document, synthetic, includeComments: false });
      measurementSource = "latex";
      writeFileSync(cachePath, JSON.stringify(measurements), "utf8");
      console.log(`measurement: latex pass measured ${Object.keys(measurements).length} blocks`);
    } catch (error) {
      console.warn(`measurement: latex pass failed, using mock (${String(error).slice(0, 300)})`);
      measurements = mockMeasureProject(project, template, { document, synthetic });
      measurementSource = "mock";
    }
  }
  writeFileSync(join(out, "measurements.json"), JSON.stringify({ source: measurementSource, measurements }, null, 2), "utf8");

  const plan: PagePlan = composeLayout(document, template, measurements);
  writeFileSync(join(out, "page-plan.json"), JSON.stringify(plan, null, 2), "utf8");

  const diagnostics: Record<string, number> = {};
  for (const diagnostic of plan.diagnostics) diagnostics[diagnostic.code] = (diagnostics[diagnostic.code] ?? 0) + 1;
  const blockById = new Map<string, Block>();
  for (const chapter of project.chapters) for (const block of chapter.blocks) blockById.set(block.id, block);
  writeFileSync(join(out, "fixture.json"), JSON.stringify({
    fixture: "stormwreck-replica private project (not committed)",
    source: ARCHIVE.replace(root, "<repo>"),
    measurementSource,
    adapterStats: adapted.stats,
    adapterWarnings: adapted.warnings,
    project: {
      id: project.id,
      title: project.title,
      settings: project.settings,
      chapters: project.chapters.map((chapter) => ({ id: chapter.id, kind: chapterKind(chapter), title: chapter.title, blocks: chapter.blocks.length })),
      blockCount: blockById.size,
    },
    layoutDocument: {
      sections: document.sections.map((section) => ({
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

  // Planned document + fixed-path artifacts.
  let fallback: { stage: string; reason: string } | null = null;
  let tex = "";
  try {
    tex = renderProject(project, {
      includeComments: true,
      layoutPlan: plan,
      layoutTemplate: template,
      layoutPageBreaks: pageBreaksMode,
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

  const plannedPdf = readPdf(out);
  const pageTexts = plannedPdf.texts.map(normalize);
  const blankPages = plannedPdf.texts.map((text, index) => ({ page: index + 1, chars: text.trim().length, image: plannedPdf.imagePages.has(index + 1) })).filter((entry) => entry.chars === 0 && !entry.image).map((entry) => entry.page);
  const nearBlankPages = plannedPdf.texts.map((text, index) => ({ page: index + 1, chars: text.trim().length, image: plannedPdf.imagePages.has(index + 1) })).filter((entry) => entry.chars > 0 && entry.chars < 20 && !entry.image).map((entry) => entry.page);

  // Marker variant: invisible `DND-PAGE-<n>` overlays map plan pages to PDF pages.
  // Structural mode delegates pagination to the legacy flow, so plan pages have no
  // 1:1 PDF counterpart and the marker pass is skipped.
  let pageMapping: Array<{ planPage: number; pdfPages: number[] }> = [];
  const spillPages: Array<{ planPage: number; pdfPage: number; spilledTo: number }> = [];
  let unmarkedPdfPages: number[] = [];
  if (structuralMode) {
    console.log("markers: skipped in structural mode (natural pagination)");
  } else try {
    const markersTex = renderLatex(plan, document, template, project, { includeComments: true, pageBreaks: pageBreaksMode, debugPageMarkers: true });
    writeFileSync(join(markersOut, "main.tex"), markersTex, "utf8");
    writeAssets(project, markersOut);
    stageTheme(project.settings.theme, markersOut, root);
    const markersCompile = compile(markersOut);
    const markerPages = readPageMarkers(markersOut, markersCompile.pages);
    pageMapping = [...markerPages.entries()].sort((a, b) => a[0] - b[0]).map(([planPage, pdfPages]) => ({ planPage, pdfPages }));
    for (let index = 0; index < pageMapping.length; index += 1) {
      const current = pageMapping[index];
      const next = pageMapping[index + 1];
      const end = next ? next.pdfPages[0] : markersCompile.pages + 1;
      if (end - current.pdfPages[0] > 1) spillPages.push({ planPage: current.planPage, pdfPage: current.pdfPages[0], spilledTo: end - 1 });
    }
    const marked = new Set(pageMapping.flatMap((entry) => entry.pdfPages));
    unmarkedPdfPages = Array.from({ length: markersCompile.pages }, (_, index) => index + 1).filter((page) => !marked.has(page));
  } catch (error) {
    console.warn(`markers: ${String(error).slice(0, 300)}`);
  }

  const planPageToPdf = new Map(pageMapping.map((entry) => [entry.planPage, entry.pdfPages[0]]));
  const realPlacements = plan.placements.filter((placement) => !placement.blockId.includes("::") && blockById.has(placement.blockId));
  const mapping = realPlacements.map((placement) => {
    const block = blockById.get(placement.blockId)!;
    const needle = blockSearchText(block);
    const expectedPdfPage = planPageToPdf.get(placement.page) ?? 0;
    const onPlanPage = expectedPdfPage > 0 && needle.length > 0 && (pageTexts[expectedPdfPage - 1] ?? "").includes(needle);
    const locatedPdfPage = onPlanPage ? expectedPdfPage : (needle.length > 0 ? pageTexts.findIndex((text) => text.includes(needle)) + 1 : 0);
    return { blockId: placement.blockId, planPage: placement.page, pdfPage: locatedPdfPage || expectedPdfPage, expectedPdfPage, found: locatedPdfPage > 0, onPlanPage };
  });
  const mappingFailures = mapping.filter((entry) => !entry.found);
  const planPageMismatch = mapping.filter((entry) => !entry.onPlanPage && entry.found).length;
  const fullWidthPlacements = plan.placements.filter((placement) => plan.pages[placement.page - 1]?.[placement.frame]?.kind === "full");
  const chapterStarts = project.chapters.filter((chapter) => chapterKind(chapter) !== "frontMatter").map((chapter) => {
    const first = plan.placements.find((placement) => placement.sectionId === chapter.id);
    return { chapterId: chapter.id, title: chapter.title, planPage: first?.page ?? 0, pdfPage: first ? planPageToPdf.get(first.page) ?? 0 : 0 };
  });
  const tocPlanPage = plan.placements.find((placement) => blockById.get(placement.blockId)?.type === "toc")?.page ?? 0;
  const tocPage = pageTexts.findIndex((text) => /目录|Contents/i.test(text)) + 1;

  // Structural page-break comparison (reported, not the deliverable).
  let structural: { pages: number; overfull: number; errors: number } | null = null;
  try {
    if (!structuralMode) {
      writeFileSync(join(structuralOut, "main.tex"), renderProject(project, {
        includeComments: true,
        layoutPlan: plan,
        layoutTemplate: template,
        layoutPageBreaks: "structural",
      }), "utf8");
      writeAssets(project, structuralOut);
      stageTheme(project.settings.theme, structuralOut, root);
      structural = compile(structuralOut);
    }
  } catch (error) {
    console.warn(`structural: ${String(error).slice(0, 300)}`);
  }

  // Legacy flow baseline for page/whitespace comparison.
  let legacy: { pages: number; overfull: number; errors: number; blank: number; meanBottomGapPt: number } | null = null;
  try {
    writeFileSync(join(legacyOut, "main.tex"), renderProject(project, { includeComments: true }), "utf8");
    writeAssets(project, legacyOut);
    stageTheme(project.settings.theme, legacyOut, root);
    const compiled = compile(legacyOut);
    const legacyPdf = readPdf(legacyOut);
    legacy = {
      pages: compiled.pages,
      overfull: compiled.overfull,
      errors: compiled.errors,
      blank: legacyPdf.texts.filter((text) => text.trim().length === 0).length,
      meanBottomGapPt: Number((legacyPdf.bottomGaps.reduce((sum, value) => sum + value, 0) / Math.max(1, legacyPdf.bottomGaps.length)).toFixed(1)),
    };
  } catch (error) {
    console.warn(`legacy: ${String(error).slice(0, 300)}`);
  }
  const meanBottomGapPt = Number((plannedPdf.bottomGaps.reduce((sum, value) => sum + value, 0) / Math.max(1, plannedPdf.bottomGaps.length)).toFixed(1));

  const summary = {
    mode: structuralMode ? "structural" : columnStatMode ? "columnstat" : "strict",
    pageBreakMode: pageBreaksMode,
    fallback,
    measurementSource,
    adapter: { stats: adapted.stats, warnings: adapted.warnings, statsText: formatAdapterStats(adapted.stats) },
    planned: { pages: planned.pages, overfull: planned.overfull, errors: planned.errors, ok: planned.ok, meanBottomGapPt },
    plan: { pages: plan.pages.length, placements: plan.placements.length, fullWidthPlacements: fullWidthPlacements.length, stats: plan.stats, diagnostics },
    pageMapping,
    spillPages,
    unmarkedPdfPages,
    blankPages,
    nearBlankPages,
    toc: { planPage: tocPlanPage, pdfPage: tocPage },
    chapterStarts,
    mapping: { total: mapping.length, matched: mapping.length - mappingFailures.length, notFound: mappingFailures.length, planPageMismatch, failures: mappingFailures.slice(0, 25), onPlanPage: mapping.length - planPageMismatch - mappingFailures.length },
    structural,
    legacy,
  };
  writeFileSync(join(out, "verify.json"), JSON.stringify(summary, null, 2), "utf8");
  mkdirSync(join(out, "pages"), { recursive: true });
  spawnSync("pdftoppm", ["-r", "100", "-png", "main.pdf", join(out, "pages", "page")], { cwd: root, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  writeFileSync(join(out, "README.md"), [
    `# M2-2 real-project PagePlan LaTeX artifacts (${structuralMode && columnStatMode ? "column-stat + structural" : structuralMode ? "structural fallback" : columnStatMode ? "column-stat experiment" : "strict"})`,
    "",
    "Generated by `scripts/layout-m2.ts`. Not committed: private project content stays under build/.",
    "",
    "```sh",
    "npm run compile:layout-m2",
    "npx vite-node scripts/layout-m2.ts --reuse-measurements",
    "```",
    "",
    `- plan: ${plan.pages.length} pages / ${plan.placements.length} placements / full-width ${fullWidthPlacements.length} / measurement ${measurementSource}`,
    `- PDF: ${planned.pages} pages, Overfull ${planned.overfull}, errors ${planned.errors}, blank ${blankPages.length}, near-blank ${nearBlankPages.length}`,
    `- marker page map: ${pageMapping.length}/${plan.pages.length}; spill pages: ${JSON.stringify(spillPages)}; unmarked PDF pages: ${JSON.stringify(unmarkedPdfPages)}`,
    `- plan<->PDF block text: found ${mapping.length - mappingFailures.length}/${mapping.length}; on mapped plan page ${mapping.length - mappingFailures.length - planPageMismatch}/${mapping.length}; spills ${spillPages.length}`,
    `- TOC: plan page ${tocPlanPage || "?"} / PDF page ${tocPage || "?"}`,
    `- fallback: ${fallback ? JSON.stringify(fallback) : "none"}`,
    `- structural variant: ${JSON.stringify(structural)}`,
    `- legacy baseline: ${JSON.stringify(legacy)}`,
    structuralMode
      ? "Mode: structural fallback — the plan fixes chapter/full-width order and the TOC; LaTeX paginates naturally (legacy flow mechanics), so plan page numbers do not apply to PDF pages. Acceptance is print quality: 0 Overfull/error/blank and page count not worse than the legacy baseline."
      : planned.pages === plan.pages.length && spillPages.length === 0
        ? "Mode: strict — plan and PDF pages match 1:1."
        : "Mode: strict LIMITATION — plan and PDF pagination do not match 1:1; use the structural fallback (`--structural`) for M2 delivery.",
    "",
  ].join("\n"), "utf8");

  console.log(JSON.stringify({
    mode: structuralMode ? "structural" : columnStatMode ? "columnstat" : "strict",
    fallback,
    measurementSource,
    planPages: plan.pages.length,
    pdfPages: planned.pages,
    overfull: planned.overfull,
    errors: planned.errors,
    blankPages: blankPages.length,
    nearBlankPages: nearBlankPages.length,
    spills: spillPages.length,
    unmarkedPdfPages,
    mapping: { found: `${mapping.length - mappingFailures.length}/${mapping.length}`, onPlanPage: `${mapping.length - mappingFailures.length - planPageMismatch}/${mapping.length}` },
    toc: { planPage: tocPlanPage, pdfPage: tocPage },
    structural,
    legacy,
  }, null, 2));

  const failures: string[] = [];
  if (fallback) failures.push(`fallback used: ${JSON.stringify(fallback)}`);
  if (!planned.ok) failures.push(`planned compile not OK (overfull=${planned.overfull} errors=${planned.errors})`);
  if (blankPages.length > 0) failures.push(`blank pages: ${blankPages.join(",")}`);
  if (structuralMode) {
    // Structural pagination deliberately lets LaTeX break pages naturally, so plan
    // page numbers and PDF pages are not required to match; the acceptance gate is
    // print quality + not worse than the legacy flow baseline.
    if (legacy && planned.pages > legacy.pages) failures.push(`structural pages ${planned.pages} > legacy ${legacy.pages}`);
  } else {
    if (planned.pages !== plan.pages.length) failures.push(`plan pages ${plan.pages.length} != PDF pages ${planned.pages}`);
    if (spillPages.length > 0) failures.push(`spilled plan pages: ${spillPages.length}`);
    if (mappingFailures.length > 0) failures.push(`block text not found in PDF: ${mappingFailures.length}`);
  }
  if (failures.length > 0) {
    console.error("M2 FAIL:", failures.join("; "));
    process.exit(1);
  }
  console.log("M2 PASS: artifacts ->", out);
}

await main();
