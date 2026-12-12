// M4-6: compile the M4 density artifact through the structural page-break mode.
//
// Input : build/layout-density-m4.json (WP1 M4-3: base 58 -> plan 53, 19 StatBlock
//         conversions, keep 0 diagnostics)
// Output: build/layout-engine/m4-density-structural/{main.pdf,main.tex,main.log,
//         page-plan.json,template.json,fixture.json,verify.json}
//
// Structural mode keeps the legacy natural pagination; the density plan controls
// the content/order intent (converted stat spans). Target: PDF <= 55 pages
// (same as the M3 deliverable), 0 blank/Overfull/error. Page-count regressions
// are reported as a limitation, never silently accepted.
//
// Run from the repository root with TeX on PATH:
//   npx vite-node scripts/layout-m4.ts
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { importProjectData } from "../src/storage";
import { assetFileName, chapterHeadingTitle, chapterKind, migrateHeadingLevelScheme } from "../src/model";
import type { Block, Project } from "../src/model";
import { adaptProjectForLayout } from "../src/layout/projectAdapter";
import type { LayoutDocument, LayoutTemplate, PagePlan } from "../src/layout/types";
import { renderProject } from "../src/renderer";
import { stageTheme } from "./theme-files";

const root = resolve(import.meta.dirname, "..");
const out = join(root, "build", "layout-engine", "m4-density-structural");
const densityPath = join(root, "build", "layout-density-m4.json");
const ARCHIVE = join(root, "examples/stormwreck-replica/private/风骸岛之龙-复刻版.dndproj");
const M3_PDF_PAGES = 55;

interface DensityArtifact {
  convertedBlockIds: string[];
  m4NewlyConvertedBlockIds?: string[];
  report: Record<string, number>;
  keep: Record<string, unknown>;
  /** WP1 audit list for page breaks consumed by a kept heading (M4-7). */
  explicitPageBreaks?: Array<Record<string, unknown>>;
  template: LayoutTemplate;
  document: LayoutDocument["sections"];
  plan: PagePlan;
}

try {
  mkdirSync(join(out, "assets"), { recursive: true });
} catch (error) {
  console.log(`cleanup: ${String(error).slice(0, 200)}`);
}
if (!existsSync(densityPath)) throw new Error(`缺少 M4 density artifact：${densityPath}`);

function dataUrlBytes(dataUrl: string): Buffer {
  const comma = dataUrl.indexOf(",");
  const header = comma >= 0 ? dataUrl.slice(0, comma) : "";
  const payload = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return header.includes("base64") ? Buffer.from(payload, "base64") : Buffer.from(decodeURIComponent(payload), "utf8");
}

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

async function main(): Promise<void> {
  const density = JSON.parse(readFileSync(densityPath, "utf8")) as DensityArtifact;
  const converted = new Set(density.convertedBlockIds);
  const bytes = new Uint8Array(readFileSync(ARCHIVE));
  const project = migrateHeadingLevelScheme(await importProjectData("风骸岛之龙-复刻版.dndproj", bytes));
  let adjustedCount = 0;
  for (const chapter of project.chapters) {
    for (const block of chapter.blocks) {
      if (block.type !== "statBlock" || !converted.has(block.id)) continue;
      block.span = "column";
      adjustedCount += 1;
    }
  }
  console.log(`density: ${adjustedCount}/${converted.size} StatBlocks converted to column (in-memory)`);
  const adapted = adaptProjectForLayout(project);
  const template = density.template ?? adapted.template;
  const plan = density.plan;
  const blockById = new Map<string, Block>();
  for (const chapter of project.chapters) for (const block of chapter.blocks) blockById.set(block.id, block);

  // Structural production path: the legacy flow paginates naturally.
  const tex = renderProject(project, {
    includeComments: true,
    layoutPlan: plan,
    layoutTemplate: template,
    layoutPageBreaks: "structural",
  });
  writeFileSync(join(out, "main.tex"), tex, "utf8");
  writeAssets(project, out);
  stageTheme(project.settings.theme, out, root);
  const compiled = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: out, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
  writeFileSync(join(out, "compile.log"), `${compiled.stdout ?? ""}${compiled.stderr ?? ""}`, "utf8");
  const log = existsSync(join(out, "main.log")) ? readFileSync(join(out, "main.log"), "utf8") : "";
  const overfull = (log.match(/Overfull \\[vh]box/g) ?? []).length;
  const errors = (log.match(/^! /gm) ?? []).length;
  const pdfInfo = spawnSync("pdfinfo", ["main.pdf"], { cwd: out, encoding: "utf8" });
  const pages = Number.parseInt(/Pages:\s+(\d+)/.exec(pdfInfo.stdout)?.[1] ?? "0", 10);

  const texts: string[] = [];
  const bottomGaps: number[] = [];
  const imagePages = new Set<number>();
  const imageList = spawnSync("pdfimages", ["-list", "main.pdf"], { cwd: out, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).stdout ?? "";
  for (const line of imageList.split(/\r?\n/)) {
    const match = /^\s*\d+\s+(\d+)\s/.exec(line);
    if (match) imagePages.add(Number.parseInt(match[1], 10));
  }
  for (let page = 1; page <= pages; page += 1) {
    texts.push(spawnSync("pdftotext", ["-f", String(page), "-l", String(page), "main.pdf", "-"], { cwd: out, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).stdout ?? "");
    const box = spawnSync("pdftotext", ["-bbox", "-f", String(page), "-l", String(page), "main.pdf", "-"], { cwd: out, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).stdout ?? "";
    const matches = [...box.matchAll(/<word [^>]*yMax="([\d.]+)"/g)];
    bottomGaps.push(matches.length === 0 ? 740.89 : 841.89 - Math.max(...matches.map((match) => Number.parseFloat(match[1]))) - 54);
  }
  const blankPages = texts.map((text, index) => ({ page: index + 1, chars: text.trim().length, image: imagePages.has(index + 1) })).filter((entry) => entry.chars === 0 && !entry.image).map((entry) => entry.page);
  const nearBlankPages = texts.map((text, index) => ({ page: index + 1, chars: text.trim().length, image: imagePages.has(index + 1) })).filter((entry) => entry.chars > 0 && entry.chars < 20 && !entry.image).map((entry) => entry.page);
  const meanBottomGap = Number((bottomGaps.reduce((sum, gap) => sum + gap, 0) / Math.max(1, bottomGaps.length)).toFixed(2));

  // Section-boundary + image-band explanations for under-filled pages (same
  // heuristic as M3; WP5 classifies independently).
  const normalizedTexts = texts.map((text) => normalize(text));
  const tocPage = normalizedTexts.findIndex((text) => /目录|Contents/i.test(text)) + 1;
  const numbered = Boolean(project.settings.headingNumbering);
  const chapterStartPages = project.chapters
    .filter((chapter) => chapterKind(chapter) !== "frontMatter")
    .map((chapter) => {
      const title = normalize(chapterHeadingTitle(project.chapters, chapter, numbered));
      const page = normalizedTexts.findIndex((text, index) => index + 1 !== tocPage && title.length > 0 && text.includes(title)) + 1;
      return { chapterId: chapter.id, page };
    })
    .filter((entry) => entry.page > 0);
  const explanations = new Map<number, string>();
  for (const entry of chapterStartPages) explanations.set(entry.page - 1, "section-final-page");
  if (tocPage > 1) explanations.set(tocPage - 1, "front-matter-end-before-toc");
  if (tocPage > 0) explanations.set(tocPage, "toc-page");
  explanations.set(pages, "last-page");
  const underfilled = bottomGaps.map((gap, index) => ({ page: index + 1, ratio: Number((gap / 740.89).toFixed(3)) })).filter((entry) => entry.ratio > 0.4);
  for (const entry of underfilled) if (imagePages.has(entry.page + 1)) explanations.set(entry.page, "next-page-full-width-image");
  const unexplainedWhitespace = underfilled.filter((entry) => !explanations.has(entry.page)).map((entry) => entry.page);

  writeFileSync(join(out, "template.json"), JSON.stringify(template, null, 2), "utf8");
  writeFileSync(join(out, "page-plan.json"), JSON.stringify(plan, null, 2), "utf8");
  writeFileSync(join(out, "fixture.json"), JSON.stringify({
    fixture: "M4-3 density artifact + private project (not committed)",
    source: "<repo>/build/layout-density-m4.json",
    convertedBlockIds: density.convertedBlockIds,
    m4NewlyConvertedBlockIds: density.m4NewlyConvertedBlockIds ?? [],
    adjustedBlocks: adjustedCount,
    densityReport: density.report,
    keep: density.keep,
    explicitPageBreaks: density.explicitPageBreaks ?? [],
    layoutDocument: {
      sections: density.document.map((section) => ({
        id: section.id,
        kind: section.kind,
        title: section.title,
        blocks: section.blocks.map((block) => ({ id: block.id, kind: block.kind, hints: block.hints })),
      })),
    },
    synthetic: adapted.synthetic,
    blockText: Object.fromEntries([...blockById].map(([blockId, block]) => [blockId, blockSearchText(block)])),
    planStats: plan.stats,
    planDiagnostics: plan.diagnostics,
  }, null, 2), "utf8");

  const targets = {
    pdfPagesAtMost55: pages > 0 && pages <= M3_PDF_PAGES,
    zeroOverfull: overfull === 0,
    zeroErrors: errors === 0,
    zeroBlank: blankPages.length === 0,
  } as const;
  const verify = {
    mode: "m4-density-structural",
    input: densityPath.replace(root, "<repo>"),
    density: { convertedBlockIds: density.convertedBlockIds, m4NewlyConvertedBlockIds: density.m4NewlyConvertedBlockIds ?? [], report: density.report, keep: density.keep },
    explicitPageBreaks: density.explicitPageBreaks ?? [],
    plan: { pages: plan.pages.length, placements: plan.placements.length, stats: plan.stats, diagnostics: plan.diagnostics },
    pdf: { pages, overfull, errors, ok: compiled.status === 0 && overfull === 0 && errors === 0 },
    m3Reference: { pdfPages: M3_PDF_PAGES, pageDelta: pages - M3_PDF_PAGES },
    blankPages,
    nearBlankPages,
    underfilled,
    explainedPages: [...explanations.entries()].map(([page, reason]) => ({ page, reason })),
    unexplainedWhitespace,
    meanBottomGapPt: meanBottomGap,
    targets,
    note: "structural mode keeps the legacy natural pagination; the density plan controls content/order intent, not PDF page numbers.",
  };
  writeFileSync(join(out, "verify.json"), JSON.stringify(verify, null, 2), "utf8");
  mkdirSync(join(out, "pages"), { recursive: true });
  spawnSync("pdftoppm", ["-r", "100", "-png", "main.pdf", join(root, "build", "layout-engine", "m4-density-structural", "pages", "page")], { cwd: root, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  writeFileSync(join(out, "README.md"), [
    "# M4-6 density + structural PDF",
    "",
    "Generated by `scripts/layout-m4.ts` from `build/layout-density-m4.json`. Not committed.",
    "",
    "```sh",
    "npx vite-node scripts/layout-m4.ts",
    "```",
    "",
    `- density: ${density.convertedBlockIds.length} StatBlocks converted (M4 additions: ${(density.m4NewlyConvertedBlockIds ?? []).join(", ") || "none"}); plan ${plan.pages.length} pages`,
    `- PDF: ${pages} pages, Overfull ${overfull}, errors ${errors}, blank ${blankPages.length}, near-blank ${nearBlankPages.length}, mean bottom gap ${meanBottomGap}pt`,
    `- M3 reference: ${M3_PDF_PAGES} pages (delta ${pages - M3_PDF_PAGES})`,
    `- targets: ${JSON.stringify(targets)}`,
    "",
    "structural mode delegates pagination to the legacy flow (natural page breaks); plan page numbers are content/order intent only.",
    "",
  ].join("\n"), "utf8");

  const summary = { pages, overfull, errors, blankPages, nearBlankPages, planPages: plan.pages.length, converted: density.convertedBlockIds.length, meanBottomGapPt: meanBottomGap, m3PageDelta: pages - M3_PDF_PAGES, targets, unexplainedWhitespace };
  console.log(JSON.stringify(summary, null, 2));
  const failed = overfull > 0 || errors > 0 || blankPages.length > 0 || compiled.status !== 0;
  process.exit(failed ? 1 : 0);
}

await main();
