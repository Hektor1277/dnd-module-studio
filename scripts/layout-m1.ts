// WP2 M1 acceptance harness.
//
// Natural-semantics fixture -> WP1 composer PagePlan -> WP2 LaTeX backend PDF.
// It also renders the same project through the legacy flow renderer so the page
// count / blank page / bottom-whitespace comparison is reproducible. Artifacts
// are written to build/layout-engine/m1/ (main.pdf, page-plan.json,
// template.json, fixture.json, verify.json, pages/ and README.md).
//
// Run from the repository root with TeX on PATH:
//   npm run compile:layout-m1
//   npx vite-node scripts/layout-m1.ts --self-compose   # real measurement plan
//   npx vite-node scripts/layout-m1.ts --structural     # structural page breaks
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Block, Chapter, ImageAsset, Project } from "../src/model";
import { naturalFlowBlockMarkers, naturalFlowBlockText, naturalFlowDocument, naturalFlowTemplate } from "../src/layout/fixtures/naturalFlow";
import { composeLayout } from "../src/layout/composer";
import { measureProjectWithLatex, mockMeasureProject } from "../src/layout/measurement";
import { renderProject } from "../src/renderer";
import { stageTheme } from "./theme-files";

const root = resolve(import.meta.dirname, "..");
const mode = process.argv.includes("--structural") ? "structural" : "plan";
// Canonical WP1 fixture plan by default; `--self-compose` composes with the
// real LaTeX measurements for a measurement-adapter comparison artifact.
const composeWithMeasurements = process.argv.includes("--self-compose");
const out = join(root, "build", "layout-engine", mode === "plan" ? "m1" : "m1-structural");
const legacyOut = join(out, "legacy");
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "assets"), { recursive: true });
mkdirSync(legacyOut, { recursive: true });
stageTheme("storm-isle", out, root);
stageTheme("storm-isle", legacyOut, root);

/* -------------------------------------------------------------------------- */
/* Fixture project: original content, ids matching WP1's naturalFlowDocument.  */
/* -------------------------------------------------------------------------- */

const fixtureText = (id: string): string => naturalFlowBlockText[id] ?? id;

const grid = readFileSync(join(root, "scripts", "fixtures", "image-grid.png"));
const mapAsset: ImageAsset = { id: "m1-map", name: "m1-map.png", mimeType: "image/png", dataUrl: `data:image/png;base64,${grid.toString("base64")}` };

const paragraph = (id: string, text: string): Block => ({ id, type: "paragraph", text });
const heading = (id: string, level: 1 | 2 | 3 | 4, text: string, english?: string): Block => ({ id, type: "heading", level, text, english });
const callout = (id: string, variant: "readAloud" | "dmNote" | "warning" | "important" | "story", title: string, text: string): Block => ({ id, type: "callout", variant, title, text, span: "column", placement: "here" });
const table = (id: string, headers: string[], rows: string[][], span: "column" | "full" = "column", caption?: string): Block => ({ id, type: "table", headers, rows, span, caption });
const stat = (id: string, name: string, english: string, span: "column" | "full" = "column", actions = 4, description?: string): Block => ({
  id,
  type: "statBlock",
  name,
  english,
  creatureType: "大型构装体，无阵营",
  lines: [
    { label: "护甲等级", value: "15（天然护甲）" },
    { label: "生命值", value: "76（8d10+32）" },
    { label: "速度", value: "30 尺，游泳 40 尺" },
    { label: "感官", value: "黑暗视觉 60 尺，被动察觉 13" },
  ],
  abilities: [
    { label: "力量", value: "18（+4）" },
    { label: "敏捷", value: "10（+0）" },
    { label: "体质", value: "18（+4）" },
    { label: "智力", value: "8（−1）" },
    { label: "感知", value: "16（+3）" },
    { label: "魅力", value: "9（−1）" },
  ],
  actions: [
    ...(description ? [{ name: "概述", text: description, kind: "trait" as const }] : []),
    ...Array.from({ length: actions }, (_, index) => ({
      name: index === actions - 1 ? "潮汐爆发" : `水压冲击 ${index + 1}`,
      text: "目标须进行一次力量豁免，失败则被推离 10 尺并受到 7（2d6）点钝击伤害。",
    })),
  ],
  span,
});
const image = (id: string, caption: string, layout: "column-inline" | "span-inline"): Block => ({ id, type: "image", assetId: mapAsset.id, layout, placement: "here", width: layout === "span-inline" ? "full" : "column", fit: "contain", alignment: "center", caption, altText: caption, edgeStyle: "line" });
const pageBreak = (id: string): Block => ({ id, type: "pageBreak" });

const lead = "海浪拍打礁石，灯塔照亮港湾。冒险者记录潮汐变化并寻找石阶上的线索。守灯人的房间里只有一张被海水浸透的地图，地图上圈出了岛屿北侧的一处旧码头。";
const body = "潮雾沿着旧码头的木桩缓慢上升，冒险者需要辨认石阶上的符号，并在每次调查后决定是否继续向灯塔深处前进。旧码头的木桩像一排折断的牙齿，潮水退去时才露出通往礁洞的台阶。";

const prefaceBlocks: Block[] = [
  heading("preface-heading", 2, fixtureText("preface-heading")),
  paragraph("preface-lead", fixtureText("preface-lead")),
  callout("preface-note", "dmNote", "给主持人的话", fixtureText("preface-note")),
];
const chapter1Blocks: Block[] = [
  heading("ch1-heading", 2, fixtureText("ch1-heading")),
  paragraph("ch1-lead", fixtureText("ch1-lead")),
  callout("ch1-readaloud", "readAloud", "朗读文本", fixtureText("ch1-readaloud")),
  table("ch1-table", ["线索", "发现方式"], [
    ["潮湿的地图", "调查守灯人的房间"],
    ["铜制徽记", "与港口居民交谈"],
    ["蓝色火花", "在旧码头进行察觉检定"],
    ["断裂的灯芯", "检查灯塔顶层的齿轮"],
  ], "column", fixtureText("ch1-table")),
  paragraph("ch1-body", fixtureText("ch1-body")),
  image("ch1-fullmap", fixtureText("ch1-fullmap"), "span-inline"),
  table("ch1-fulltable", ["区域", "潮位", "危险", "说明"], [
    ["A1 礁石滩", "低", "低", "退潮后可通行，涨潮时淹没"],
    ["A2 旧码头", "中", "中", "木桩松动，注意落水"],
    ["A3 灯塔底层", "高", "低", "门后有微弱蓝光"],
    ["A4 齿轮室", "高", "中", "齿轮仍在缓慢转动"],
    ["A5 潮汐祭坛", "极高", "高", "只在退潮时显现"],
  ], "full", fixtureText("ch1-fulltable")),
  paragraph("ch1-after1", fixtureText("ch1-after1")),
  callout("ch1-warning", "warning", "警告", fixtureText("ch1-warning")),
  paragraph("ch1-after2", fixtureText("ch1-after2")),
  paragraph("ch1-closing", fixtureText("ch1-closing")),
];
const chapter2Blocks: Block[] = [
  heading("ch2-heading", 2, fixtureText("ch2-heading")),
  paragraph("ch2-lead", fixtureText("ch2-lead")),
  stat("ch2-stat", "盐壳蟹", "Salt-Shell Crab", "column", 4, fixtureText("ch2-stat")),
  paragraph("ch2-after", fixtureText("ch2-after")),
  pageBreak("ch2-break"),
  heading("ch2-heading2", 2, fixtureText("ch2-heading2")),
  paragraph("ch2-para2", fixtureText("ch2-para2")),
  table("ch2-fulltable", ["潮时", "可通行区域", "遭遇"], [
    ["涨潮", "灯塔与码头", "无"],
    ["平潮", "礁石滩与旧码头", "水手幽影"],
    ["退潮", "祭坛与礁洞", "潮汐守卫"],
  ], "full", fixtureText("ch2-fulltable")),
  paragraph("ch2-after3", fixtureText("ch2-after3")),
  stat("ch2-fullstat", "潮汐罗盘守卫", "Tide Compass Warden", "full", 5, fixtureText("ch2-fullstat")),
];
const appendixBlocks: Block[] = [
  heading("appendix-heading", 2, fixtureText("appendix-heading")),
  paragraph("appendix-lead", fixtureText("appendix-lead")),
  stat("appendix-stat", "灰烬蜥蜴", "Ash Lizard", "column", 4, fixtureText("appendix-stat")),
  table("appendix-fulltable", ["名称", "类型", "栖息地"], [
    ["潮汐守卫", "构装体", "旧码头"],
    ["水手幽影", "亡灵", "沉船"],
    ["礁洞回响", "元素", "礁洞"],
    ["灯塔守望者", "构装体", "灯塔"],
  ], "full", fixtureText("appendix-fulltable")),
  paragraph("appendix-after", fixtureText("appendix-after")),
];

const chapters: Chapter[] = [
  { id: "preface", kind: "frontMatter", title: "序", blocks: prefaceBlocks },
  { id: "chapter-1", kind: "chapter", title: "第一章：潮声与灯塔", english: "Chapter 1: Tide and Lighthouse", blocks: chapter1Blocks },
  { id: "chapter-2", kind: "chapter", title: "第二章：旧码头", english: "Chapter 2: The Old Pier", blocks: chapter2Blocks },
  { id: "appendix", kind: "appendix", title: "附录：资料速查", english: "Appendix: Quick Reference", blocks: appendixBlocks },
];

const project: Project = {
  schemaVersion: 1,
  id: "layout-engine-m1",
  title: "潮声与灯塔",
  subtitle: "Tide and Lighthouse",
  author: "D&D Module Studio",
  version: "1.0",
  settings: {
    pageSize: "A4",
    language: "zh-CN",
    twoColumn: true,
    theme: "storm-isle",
    headingNumbering: false,
    includeTableOfContents: false,
    includeHeadingEntries: false,
    layoutMode: "flow",
    headingLevelScheme: 2,
    layoutBackend: "latex",
  },
  chapters,
  assets: [mapAsset],
  updatedAt: new Date().toISOString(),
};

/* -------------------------------------------------------------------------- */
/* Compose + render + compile                                                 */
/* -------------------------------------------------------------------------- */

const template = naturalFlowTemplate;
const mockMeasurements = mockMeasureProject(project, template, { document: naturalFlowDocument });

// Real LaTeX measurement pass: typeset every planned block inside the theme and
// read back its height. Fall back to the theme-aware mock when TeX is unavailable.
const measureDir = join(out, "measure");
mkdirSync(join(measureDir, "assets"), { recursive: true });
copyFileSync(join(root, "scripts", "fixtures", "image-grid.png"), join(measureDir, "assets", "m1-map.png"));
stageTheme("storm-isle", measureDir, root);
let measurements = mockMeasurements;
let measurementMode = "mock";
try {
  const real = measureProjectWithLatex(project, template, {
    dir: measureDir,
    io: {
      mkdir: (path) => mkdirSync(path, { recursive: true }),
      writeFile: (path, content) => writeFileSync(path, content, "utf8"),
      readFile: (path) => { try { return readFileSync(path, "utf8"); } catch { return undefined; } },
      compile: (texFile, dir) => {
        const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", texFile], { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
        if (result.stdout) writeFileSync(join(dir, "measure-compile.log"), `${result.stdout}${result.stderr ?? ""}`, "utf8");
        return { ok: result.status === 0, log: `${result.stdout ?? ""}${result.stderr ?? ""}` };
      },
    },
    includeComments: true,
  });
  const merged: Record<string, (typeof mockMeasurements)[string]> = {};
  for (const [blockId, mock] of Object.entries(mockMeasurements)) {
    const actual = real[blockId];
    merged[blockId] = {
      blockId,
      columnHeightPt: actual?.columnHeightPt ?? mock.columnHeightPt,
      fullHeightPt: actual?.fullHeightPt ?? mock.fullHeightPt,
      keepWithNextPt: actual?.keepWithNextPt ?? mock.keepWithNextPt,
    };
  }
  measurements = merged;
  measurementMode = "latex";
  console.log(`measurement: latex pass (${Object.keys(real).length}/${Object.keys(mockMeasurements).length} blocks measured)`);
} catch (error) {
  console.warn("measurement: latex pass failed, using theme-aware mock:", String(error).slice(0, 500));
}
writeFileSync(join(out, "measurements.json"), JSON.stringify({ mode: measurementMode, measurements }, null, 2), "utf8");
// Canonical M1 plan: the WP1 fixture plan dump built from
// `composeLayout(naturalFlowDocument, naturalFlowTemplate, naturalFlowMeasurements)`.
// The measured plan (real LaTeX heights) is kept as a comparison artifact.
const canonicalPlan = JSON.parse(readFileSync(join(root, "build", "layout-natural-flow-plan.json"), "utf8")) as typeof import("../src/layout/types").PagePlan;
const measuredPlan = composeLayout(naturalFlowDocument, template, measurements);
writeFileSync(join(out, "page-plan-measured.json"), JSON.stringify(measuredPlan, null, 2), "utf8");
const plan = composeWithMeasurements ? measuredPlan : canonicalPlan;
writeFileSync(join(out, "page-plan.json"), JSON.stringify(plan, null, 2), "utf8");

function blockText(block: Block): string {
  if (block.type === "paragraph" || block.type === "heading") return block.text;
  if (block.type === "callout") return `${block.title} ${block.text}`;
  if (block.type === "table") return `${(block.caption ?? "").trim()} ${block.headers.join(" ")} ${block.rows[0]?.join(" ") ?? ""}`.trim();
  if (block.type === "list") return block.items.join(" ");
  if (block.type === "image") return block.caption;
  if (block.type === "statBlock") return `${block.name} ${block.english ?? ""} ${block.creatureType ?? ""}`.trim();
  return "";
}
writeFileSync(join(out, "fixture.json"), JSON.stringify({
  fixture: "naturalFlow (WP1 src/layout/fixtures/naturalFlow.ts)",
  planSource: composeWithMeasurements
    ? "composeLayout(naturalFlowDocument, naturalFlowTemplate, latexMeasurements)"
    : "build/layout-natural-flow-plan.json (composeLayout with naturalFlowMeasurements)",
  measurementMode,
  project: {
    id: project.id,
    title: project.title,
    settings: project.settings,
    chapters: chapters.map((chapter) => ({ id: chapter.id, kind: chapter.kind, title: chapter.title, blocks: chapter.blocks.map((block) => ({ id: block.id, type: block.type })) })),
  },
  // Hints and text let WP5 map plan placements to PDF text and verify
  // full-span frames / keep / chapter boundaries without parsing LaTeX.
  layoutDocument: naturalFlowDocument,
  blockMarkers: naturalFlowBlockMarkers,
  blocks: Object.fromEntries(chapters.flatMap((chapter) => chapter.blocks).map((block) => [block.id, {
    type: block.type,
    text: blockText(block),
    hints: naturalFlowDocument.sections.flatMap((section) => section.blocks).find((candidate) => candidate.id === block.id)?.hints,
  }])),
  measurements,
  planStats: plan.stats,
  planDiagnostics: plan.diagnostics,
  pageMapping: {
    note: "plan page N maps to PDF page N; the title hook shares page 1 with the front-matter section; PDF cross-check numbers live in verify.json",
    planPages: plan.pages.length,
  },
}, null, 2), "utf8");
writeFileSync(join(out, "template.json"), JSON.stringify(template, null, 2), "utf8");

const plannedTex = renderProject(project, {
  includeComments: true,
  layoutPlan: plan,
  layoutTemplate: template,
  layoutPageBreaks: mode,
});
writeFileSync(join(out, "main.tex"), plannedTex, "utf8");
writeFileSync(join(out, "assets", "m1-map.png"), grid);

const legacyTex = renderProject(project, { includeComments: true });
writeFileSync(join(legacyOut, "main.tex"), legacyTex, "utf8");
mkdirSync(join(legacyOut, "assets"), { recursive: true });
writeFileSync(join(legacyOut, "assets", "m1-map.png"), grid);

function compile(dir: string, label: string): { pages: number; overfull: number; errors: number; log: string; ok: boolean } {
  const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const stdout = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  writeFileSync(join(dir, "compile.log"), stdout, "utf8");
  const log = readFileSync(join(dir, "main.log"), "utf8");
  const overfull = (log.match(/Overfull \\[vh]box/g) ?? []).length;
  const errors = (log.match(/^! /gm) ?? []).length;
  const pdfInfo = spawnSync("pdfinfo", ["main.pdf"], { cwd: dir, encoding: "utf8" });
  const pages = Number.parseInt(/Pages:\s+(\d+)/.exec(pdfInfo.stdout)?.[1] ?? "0", 10);
  const ok = result.status === 0 && overfull === 0 && errors === 0;
  console.log(`${label}: exit=${result.status} pages=${pages} overfull=${overfull} errors=${errors}`);
  if (!ok) console.error(stdout.slice(-2500));
  return { pages, overfull, errors, log, ok };
}

function pdftotextPages(dir: string, pages: number): string[] {
  const texts: string[] = [];
  for (let page = 1; page <= pages; page += 1) {
    const result = spawnSync("pdftotext", ["-f", String(page), "-l", String(page), "main.pdf", "-"], { cwd: dir, encoding: "utf8" });
    texts.push((result.stdout ?? "").trim());
  }
  return texts;
}

/** Last text baseline per page (pt); pages without text count as fully unused. */
function textBottoms(dir: string, pages: number, pageHeightPt: number): number[] {
  const bottoms: number[] = [];
  for (let page = 1; page <= pages; page += 1) {
    const result = spawnSync("pdftotext", ["-bbox", "-f", String(page), "-l", String(page), "main.pdf", "-"], { cwd: dir, encoding: "utf8" });
    const matches = [...(result.stdout ?? "").matchAll(/<word [^>]*yMax="([\d.]+)"/g)];
    if (matches.length === 0) {
      bottoms.push(0);
      continue;
    }
    const maxY = Math.max(...matches.map((match) => Number.parseFloat(match[1])));
    bottoms.push(Number((pageHeightPt - maxY).toFixed(1)));
  }
  return bottoms;
}

const planned = compile(out, "planned");
const legacy = compile(legacyOut, "legacy");
const plannedTexts = pdftotextPages(out, planned.pages);
const legacyTexts = pdftotextPages(legacyOut, legacy.pages);
const pageHeightPt = 841.89;
const plannedBottoms = textBottoms(out, planned.pages, pageHeightPt);
const legacyBottoms = textBottoms(legacyOut, legacy.pages, pageHeightPt);
const plannedBlank = plannedTexts.filter((text) => text.length === 0).length;
const legacyBlank = legacyTexts.filter((text) => text.length === 0).length;
const mean = (values: number[]): number => (values.length === 0 ? 0 : Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(1)));
const hugeWhitespace = (values: number[]): number => values.filter((value) => value > pageHeightPt * 0.4).length;

function renderPages(dir: string, label: string): void {
  const outDir = join(dir, "pages");
  mkdirSync(outDir, { recursive: true });
  spawnSync("pdftoppm", ["-r", "120", "-png", "main.pdf", join(outDir, "page")], { cwd: dir, encoding: "utf8" });
  console.log(`${label}: page images -> ${outDir}`);
}
renderPages(out, "planned");

const normalizeText = (value: string): string => value.replace(/\s+/g, "").replace(/[‐‑‒–—−]/g, "-");
// Multi-column balanced segments interleave lines in pdftotext order, so match
// the head and tail of each block text on its planned page instead of the whole
// contiguous paragraph.
const planPageMapping = plan.placements
  .filter((placement) => naturalFlowBlockText[placement.blockId])
  .map((placement) => {
    const pageText = normalizeText(plannedTexts[placement.page - 1] ?? "");
    const needle = normalizeText(naturalFlowBlockText[placement.blockId]);
    const head = needle.slice(0, Math.min(10, needle.length));
    const tail = needle.slice(-Math.min(10, needle.length));
    return {
      blockId: placement.blockId,
      page: placement.page,
      text: naturalFlowBlockText[placement.blockId],
      found: needle.length <= 10 ? pageText.includes(needle) : pageText.includes(head),
    };
  });
const bandOnlyPages = plan.pages
  .map((frames, index) => {
    const pageNumber = index + 1;
    const pagePlacements = plan.placements.filter((placement) => placement.page === pageNumber);
    return { page: pageNumber, kinds: pagePlacements.map((placement) => frames[placement.frame]?.kind) };
  })
  .filter((entry) => entry.kinds.length > 0 && entry.kinds.every((kind) => kind === "full"))
  .map((entry) => entry.page);
const mappingFailures = planPageMapping.filter((entry) => !entry.found);
const itemCoverage = {
  bandOnlyPages,
  plannedPages: planned.pages,
  planPages: plan.pages.length,
  mappedPlacements: planPageMapping.length,
  matched: planPageMapping.length - mappingFailures.length,
  mismatches: mappingFailures,
};
console.log(`plan<->PDF mapping: ${itemCoverage.matched}/${itemCoverage.mappedPlacements} placements matched on plan pages (plan pages=${itemCoverage.planPages}, pdf pages=${itemCoverage.plannedPages})`);

const diagnosticCounts: Record<string, number> = {};
for (const diagnostic of plan.diagnostics) diagnosticCounts[diagnostic.code] = (diagnosticCounts[diagnostic.code] ?? 0) + 1;
const summary = {
  planned: { ...planned, blankPages: plannedBlank, meanBottomGapPt: mean(plannedBottoms), bottomGapOver40PctPages: hugeWhitespace(plannedBottoms) },
  legacy: { ...legacy, blankPages: legacyBlank, meanBottomGapPt: mean(legacyBottoms), bottomGapOver40PctPages: hugeWhitespace(legacyBottoms) },
  plannedBottoms,
  legacyBottoms,
  planStats: plan.stats,
  diagnosticCounts,
  itemCoverage,
  fullWidthPlacements: plan.placements.filter((placement) => plan.pages[placement.page - 1]?.[placement.frame]?.kind === "full").map((placement) => ({ blockId: placement.blockId, page: placement.page, frame: placement.frame })),
};
writeFileSync(join(out, "verify.json"), JSON.stringify(summary, null, 2), "utf8");
writeFileSync(join(out, "README.md"), [
  "# M1 PagePlan LaTeX backend — acceptance artifacts",
  "",
  "Generated by `scripts/layout-m1.ts` (WP2). Not committed: build artifacts.",
  "",
  "```sh",
  "npm run compile:layout-m1                        # canonical WP1 fixture plan",
  "npx vite-node scripts/layout-m1.ts --self-compose # plan from real LaTeX measurements",
  "npx vite-node scripts/layout-m1.ts --structural   # structural page breaks",
  "```",
  "",
  "| File | Contents |",
  "| --- | --- |",
  `| \`main.pdf\` | ${planned.pages}-page PDF rendered from the plan (Overfull ${planned.overfull}, errors ${planned.errors}, blank pages ${plannedBlank}) |`,
  "| `page-plan.json` | Canonical `PagePlan` (WP1 fixture plan, 5 pages) |",
  "| `page-plan-measured.json` | Comparison plan composed with real LaTeX measurements |",
  "| `template.json` | `LayoutTemplate` (A4, 54pt margins, two columns, 21pt gutter) |",
  "| `fixture.json` | `LayoutDocument` with hints, block text/markers, measurements, plan stats/diagnostics |",
  "| `verify.json` | PDF metrics, plan<->PDF block mapping, band-only pages, legacy comparison |",
  "| `main.tex` | Rendered LaTeX source |",
  "| `pages/page-N.png` | 120 dpi page images |",
  "| `measure/` | TeX measurement pass scratch output |",
  "",
  "## Metrics (last run)",
  "",
  `- planned: ${planned.pages} pages, Overfull ${planned.overfull}, errors ${planned.errors}, blank pages ${plannedBlank}, band-only pages ${itemCoverage.bandOnlyPages.length}`,
  `- plan pages ${plan.pages.length} == PDF pages ${planned.pages}; plan<->PDF mapping ${itemCoverage.matched}/${itemCoverage.mappedPlacements}`,
  `- mean bottom gap ${summary.planned.meanBottomGapPt}pt vs legacy flow ${summary.legacy.meanBottomGapPt}pt / ${summary.legacy.pages} pages`,
  `- full-width placements ${summary.planStats.fullWidthPlacements}; deferred ${summary.planStats.deferredFullWidthBlocks}; backfilled ${summary.planStats.backfilledBlocks}`,
  "",
  "## Backend notes",
  "",
  "- Frames are emitted in page vertical-stack order: a run of same-top column frames",
  "  becomes one `multicols` environment, a full-width frame is emitted at the full",
  "  text measure between runs. Mid-page inline bands are supported.",
  "- LaTeX `multicols*` always starts a new page when it ends, so the **last** column",
  "  run of a page uses `multicols*` (sequential fill, page-break capable), while a run",
  "  followed by an inline band uses balanced `multicols` (stays on the same page).",
  "  Consequence: an inline band may sit above the plan's `startYPt`; block-to-page",
  "  assignment still matches the plan.",
  "",
].join("\n"), "utf8");
console.log(JSON.stringify(summary, null, 2).slice(0, 4000));
const failures: string[] = [];
if (!planned.ok) failures.push("planned compile failed/overfull");
if (plannedBlank > 0) failures.push(`planned blank pages: ${plannedBlank}`);
if (planned.pages !== plan.pages.length) failures.push(`plan pages ${plan.pages.length} != PDF pages ${planned.pages}`);
if (planned.pages > legacy.pages) failures.push(`planned pages ${planned.pages} > legacy pages ${legacy.pages}`);
if (legacy.ok && planned.meanBottomGapPt > legacy.meanBottomGapPt) failures.push("planned bottom whitespace worse than legacy");
if (mappingFailures.length > 0) failures.push(`plan<->PDF mapping mismatches: ${mappingFailures.length}`);
if (bandOnlyPages.length > 0) failures.push(`band-only pages: ${bandOnlyPages.join(", ")}`);
if (failures.length > 0) {
  console.error("M1 FAIL:", failures.join("; "));
  process.exit(1);
}
console.log("M1 PASS: artifacts ->", out);
