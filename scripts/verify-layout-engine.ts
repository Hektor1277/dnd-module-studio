/**
 * Independent verification harness for the page-aware layout layer (WP5).
 *
 * The harness is deliberately independent of the production layout code: it
 * reads persisted PagePlan JSON, project/fixture JSON and PDF files through
 * Poppler, then re-derives every acceptance metric itself. It never imports
 * `src/layout/` and never trusts `PagePlan.stats` without recomputation.
 *
 * What it measures:
 *  - PagePlan: page/frame geometry, placement coverage/order/flow, full-width
 *    frames, keep-with-next, chapter starts, explicit breaks, diagnostics and
 *    stats consistency (recomputed from placements).
 *  - PDF: page count/size, blank/near-blank pages, text and image overflow,
 *    bottom whitespace (页底未用高度), full-width text/image bands, Overfull /
 *    LaTeX errors from the compile log.
 *  - Plan <-> PDF: page-count equality, block->page mapping via text tokens,
 *    full-width page correspondence, section start pages.
 *  - Preview <-> Plan: page count and block->page equality when a preview
 *    PagePlan export exists; otherwise UNVERIFIED (never faked).
 *
 * Usage:
 *   npx vite-node scripts/verify-layout-engine.ts --self-test
 *   npx vite-node scripts/verify-layout-engine.ts --baseline
 *   npx vite-node scripts/verify-layout-engine.ts --baseline --all-baselines
 *   npx vite-node scripts/verify-layout-engine.ts \
 *     --pdf=build/layout-engine/m1/main.pdf \
 *     --plan=build/layout-engine/m1/page-plan.json \
 *     --fixture=build/layout-engine/m1/fixture.json \
 *     --template=build/layout-engine/m1/template.json \
 *     --log=build/layout-engine/m1/main.log \
 *     --preview-plan=build/layout-engine/preview/page-plan.json \
 *     --target-pages=52 --label=m1
 *
 * Exit code: 0 when no check FAILs (UNVERIFIED is allowed), 1 when any check
 * FAILs or when the harness itself cannot run. Use --soft for report-only runs
 * (for example when measuring the intentionally pre-M1 baseline).
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import JSZip from "jszip";

const ROOT = resolve(import.meta.dirname, "..");
const DEFAULT_OUT = join(ROOT, "build/layout-verification");
const M1_DIR = join(ROOT, "build/layout-engine/m1");
const PREVIEW_PLAN = join(ROOT, "build/layout-engine/preview/page-plan.json");

// ---------------------------------------------------------------------------
// Thresholds and defaults
// ---------------------------------------------------------------------------

/** Acceptance thresholds; every number is reported in the JSON/Markdown. */
const THRESHOLDS = {
  blankPagesMax: 0,
  nearBlankPagesMax: 0,
  overfullMax: 0,
  latexErrorsMax: 0,
  pageOverflowMax: 0,
  marginOverflowMax: 0,
  imageOverflowMax: 0,
  unexplainedWhitespaceMax: 0,
  fullWidthUnusedDiagnosticsMax: 0,
  fullBandOnlyPagesMax: 0,
  /** M3: auto-density must columnize wasteful full-width StatBlocks. */
  statBlockFullPlacementsMax: 0,
  /** A page whose only content is a full band is a defect below this usage ratio. */
  fullBandOnlyMinUsageRatio: 0.8,
  keepViolationsMax: 0,
  fullWidthFrameViolationsMax: 0,
  chapterStartViolationsMax: 0,
  pageDeltaMax: 0,
  blockPageMatchRateMin: 0.98,
  planStatsTolerancePt: 2,
  frameTolerancePt: 1,
  /** Whitespace below the last content item is "unexplained" above this ratio. */
  unexplainedWhitespaceRatio: 0.4,
  /** Margin overflows smaller than this are CJK punctuation hanging, not overflow. */
  marginOverflowTolerancePt: 12,
  /** Text/image bands wider than this fraction of the content width are full-width. */
  fullWidthBandRatio: 0.8,
  /** Page-plan placement order/geometry tolerance. */
  placementTolerancePt: 0.5,
};

const RASTER_SOURCE = '"""Raster full-width band probe (Pillow).\n\nFor each requested page, render at 100 dpi and find the widest horizontal ink\nrun inside the content area. Full-width tables/panels have a shading band that\nspans most of the content width even when their text lines are short.\n"""\nimport json\nimport subprocess\nimport sys\nimport tempfile\nfrom pathlib import Path\n\nfrom PIL import Image\n\npdf = sys.argv[1]\nout = sys.argv[2]\npages = [int(value) for value in sys.argv[3].split(",") if value.strip()]\nmargin_left = float(sys.argv[4])\ncontent_width = float(sys.argv[5])\ndpi = float(sys.argv[6]) if len(sys.argv) > 6 else 100.0\nscale = dpi / 72.0\nleft = max(0, int(round(margin_left * scale)))\nright = int(round((margin_left + content_width) * scale))\nresults = []\nwith tempfile.TemporaryDirectory() as tmp:\n    for page in pages:\n        prefix = str(Path(tmp) / f"p{page}")\n        completed = subprocess.run(\n            ["pdftoppm", "-png", "-r", str(int(dpi)), "-f", str(page), "-l", str(page), "-singlefile", pdf, prefix],\n            capture_output=True,\n        )\n        png = Path(prefix + ".png")\n        if completed.returncode != 0 or not png.exists():\n            results.append({"page": page, "error": "render-failed"})\n            continue\n        image = Image.open(png).convert("L")\n        width, height = image.size\n        start = max(0, left)\n        end = min(width, right)\n        widest = 0\n        widest_row = None\n        for y in range(height):\n            box = image.crop((start, y, end, y + 1)).getbbox()\n            if not box:\n                continue\n            span = box[2] - box[0]\n            if span > widest:\n                widest = span\n                widest_row = y\n        results.append({\n            "page": page,\n            "maxBandSpanPt": round(widest / scale, 1),\n            "fullBand": widest / scale >= 0.8 * content_width,\n            "widestRowPx": widest_row,\n            "contentWidthPt": round(content_width, 2),\n        })\nprint(json.dumps(results, ensure_ascii=False))\n';

interface PageGeometryDefaults {
  widthPt: number;
  heightPt: number;
  marginTopPt: number;
  marginRightPt: number;
  marginBottomPt: number;
  marginLeftPt: number;
  columns: number;
  gutterPt: number;
}

let currentOutDir = DEFAULT_OUT;

const A4: PageGeometryDefaults = { widthPt: 595.28, heightPt: 841.89, marginTopPt: 54, marginRightPt: 54, marginBottomPt: 54, marginLeftPt: 54, columns: 2, gutterPt: 21 };
const LETTER: PageGeometryDefaults = { widthPt: 612, heightPt: 792, marginTopPt: 54, marginRightPt: 54, marginBottomPt: 54, marginLeftPt: 54, columns: 2, gutterPt: 21 };

interface LayoutPoliciesModel {
  fullWidthPlacement: "next-page-top" | "current-page-top" | "auto";
  chapterStartsNewPage: boolean;
  keepHeadingWithNext: boolean;
  balanceColumns: boolean;
}

const DEFAULT_POLICIES: LayoutPoliciesModel = { fullWidthPlacement: "next-page-top", chapterStartsNewPage: true, keepHeadingWithNext: true, balanceColumns: false };

// ---------------------------------------------------------------------------
// Verdict model
// ---------------------------------------------------------------------------

type Verdict = "PASS" | "FAIL" | "UNVERIFIED";

interface CheckResult {
  id: string;
  label: string;
  verdict: Verdict;
  summary: string;
  metrics?: Record<string, unknown>;
  evidence?: string[];
}

function overallVerdict(checks: CheckResult[]): Verdict {
  if (checks.some((check) => check.verdict === "FAIL")) return "FAIL";
  if (checks.some((check) => check.verdict === "UNVERIFIED")) return "UNVERIFIED";
  return "PASS";
}

function makeCheck(id: string, label: string, verdict: Verdict, summary: string, metrics?: Record<string, unknown>): CheckResult {
  return { id, label, verdict, summary, metrics };
}

// ---------------------------------------------------------------------------
// Process helpers
// ---------------------------------------------------------------------------

function commandEnvironment(): NodeJS.ProcessEnv {
  const candidates = [
    process.env.DND_POPPLER_BIN,
    "E:/Tools/texlive/2025/bin/windows",
    "C:/texlive/2025/bin/windows",
  ].filter((candidate): candidate is string => Boolean(candidate) && existsSync(candidate ?? ""));
  const path = candidates.length > 0 ? `${candidates.join(";")};${process.env.PATH ?? ""}` : process.env.PATH;
  return { ...process.env, PATH: path };
}

interface ExecResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function exec(command: string, args: string[], cwd = ROOT, maxBuffer = 512 * 1024 * 1024): ExecResult {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env: commandEnvironment(), maxBuffer });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function execOrThrow(command: string, args: string[], cwd = ROOT): string {
  const result = exec(command, args, cwd);
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} 失败（exit ${result.status}）：${result.stderr || result.stdout}`);
  return result.stdout;
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, "");
}

// ---------------------------------------------------------------------------
// Page template handling
// ---------------------------------------------------------------------------

interface TemplateModel {
  geometry: PageGeometryDefaults;
  policies: LayoutPoliciesModel;
  source: string;
}

function geometryFromTemplate(template: Record<string, unknown> | null): PageGeometryDefaults | null {
  if (!template) return null;
  const page = (template.page ?? template) as Record<string, unknown>;
  const widthPt = Number(page.widthPt);
  const heightPt = Number(page.heightPt);
  if (!Number.isFinite(widthPt) || !Number.isFinite(heightPt)) return null;
  const margin = (page.marginPt ?? page.margins ?? {}) as Record<string, unknown>;
  const marginAt = (key: string, fallback: number): number => {
    const value = Number(margin[key]);
    return Number.isFinite(value) ? value : fallback;
  };
  return {
    widthPt,
    heightPt,
    marginTopPt: marginAt("topPt", marginAt("top", 54)),
    marginRightPt: marginAt("rightPt", marginAt("right", 54)),
    marginBottomPt: marginAt("bottomPt", marginAt("bottom", 54)),
    marginLeftPt: marginAt("leftPt", marginAt("left", 54)),
    columns: Number.isFinite(Number(page.columns)) ? Number(page.columns) : 2,
    gutterPt: Number.isFinite(Number(page.gutterPt)) ? Number(page.gutterPt) : 21,
  };
}

function policiesFromTemplate(template: Record<string, unknown> | null): LayoutPoliciesModel {
  const policies = (template?.policies ?? {}) as Record<string, unknown>;
  const placement = String(policies.fullWidthPlacement ?? "");
  return {
    fullWidthPlacement: placement === "current-page-top" || placement === "auto" ? placement : "next-page-top",
    chapterStartsNewPage: policies.chapterStartsNewPage === undefined ? true : Boolean(policies.chapterStartsNewPage),
    keepHeadingWithNext: policies.keepHeadingWithNext === undefined ? true : Boolean(policies.keepHeadingWithNext),
    balanceColumns: Boolean(policies.balanceColumns),
  };
}

function loadTemplate(path: string | undefined): TemplateModel | null {
  if (!path || !existsSync(path)) return null;
  const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  const template = (raw.template as Record<string, unknown> | undefined) ?? raw;
  const geometry = geometryFromTemplate(template);
  if (!geometry) return null;
  return { geometry, policies: policiesFromTemplate(template), source: path };
}

// ---------------------------------------------------------------------------
// Document model (project JSON or LayoutDocument fixture JSON)
// ---------------------------------------------------------------------------

type DocBlockKind = "heading" | "paragraph" | "callout" | "table" | "image" | "statBlock" | "list" | "divider" | "pageBreak" | "toc";

interface DocBlockModel {
  id: string;
  kind: DocBlockKind;
  span: "column" | "full";
  keep: "auto" | "with-next" | "together";
  float?: "none" | "top" | "bottom" | "next-page";
  breakBefore?: "auto" | "column" | "page";
  token: string | null;
}

interface DocSectionModel {
  id: string;
  kind: "frontMatter" | "chapter" | "appendix";
  title: string;
  blocks: DocBlockModel[];
}

interface DocumentModel {
  sections: DocSectionModel[];
  source: string;
}

const FULL_WIDTH_IMAGE_LAYOUTS = new Set(["span-inline", "span-top", "half-page", "page-top"]);

function blockKindOf(type: string): DocBlockKind {
  switch (type) {
    case "heading": case "paragraph": case "callout": case "table": case "image":
    case "statBlock": case "list": case "divider": case "pageBreak": case "toc":
      return type;
    default:
      return "paragraph";
  }
}

function textTokenOf(block: Record<string, unknown>, kind: DocBlockKind): string | null {
  const candidates: string[] = [];
  const push = (value: unknown): void => {
    if (typeof value === "string" && value.trim().length > 0) candidates.push(value);
  };
  if (kind === "paragraph" || kind === "heading") push(block.text);
  if (kind === "callout") { push(block.title); push(block.text); }
  if (kind === "statBlock") {
    push(block.name);
    const lines = block.lines;
    if (Array.isArray(lines)) {
      for (const line of lines) {
        if (isRecord(line)) { push(line.label); push(line.value); }
      }
    }
    const actions = block.actions;
    if (Array.isArray(actions)) {
      for (const action of actions) {
        if (isRecord(action)) { push(action.name); push(action.text); }
      }
    }
  }
  if (kind === "table") {
    push(block.caption);
    const headers = block.headers;
    if (Array.isArray(headers)) for (const header of headers) push(header);
    const rows = block.rows;
    if (Array.isArray(rows)) {
      for (const row of rows) { if (Array.isArray(row)) for (const cell of row) push(cell); }
    }
  }
  if (kind === "image") push(block.caption);
  if (kind === "list") {
    const items = block.items;
    if (Array.isArray(items) && items.length > 0) push(items[0]);
  }
  // Headings also appear in the table of contents; matching them by text would
  // be ambiguous, so heading/divider/toc evidence is deliberately excluded.
  if (kind === "heading" || kind === "toc" || kind === "divider" || kind === "pageBreak") return null;
  // The comprehensive fixture embeds unique QA### markers in visible block text;
  // prefer them because repeated fixture paragraphs would otherwise be ambiguous.
  for (const candidate of candidates) {
    const marker = /QA\d{3}/.exec(candidate);
    if (marker) return marker[0];
  }
  // Prefer the longest candidate: short table headers / statBlock names are
  // ambiguous (a 2-4 char token can match an earlier page); full cell/action
  // text is far more likely to identify the block uniquely.
  const sorted = [...candidates].sort((left, right) => normalizeText(right).length - normalizeText(left).length);
  const raw = sorted[0] ?? null;
  if (!raw) return null;
  return normalizeText(raw).slice(0, 40);
}

function documentFromProjectJson(raw: Record<string, unknown>, source: string): DocumentModel | null {
  const chapters = raw.chapters;
  if (!Array.isArray(chapters)) return null;
  const sections: DocSectionModel[] = chapters.map((chapterValue) => {
    const chapter = chapterValue as Record<string, unknown>;
    const blocksValue = Array.isArray(chapter.blocks) ? chapter.blocks : [];
    const blocks: DocBlockModel[] = blocksValue.map((blockValue) => {
      const block = blockValue as Record<string, unknown>;
      const kind = blockKindOf(String(block.type ?? "paragraph"));
      const hints = (block.layoutHints ?? {}) as Record<string, unknown>;
      const spanHint = hints.span ?? block.span;
      const span: "column" | "full" =
        spanHint === "full" || (kind === "image" && FULL_WIDTH_IMAGE_LAYOUTS.has(String(block.layout ?? "")))
          ? "full"
          : "column";
      const keepHint = hints.keep;
      const keep: DocBlockModel["keep"] = keepHint === "with-next" || keepHint === "together" ? keepHint : block.keepTogether ? "together" : "auto";
      const floatHint = hints.float;
      const breakHint = hints.breakBefore;
      return {
        id: String(block.id ?? ""),
        kind,
        span,
        keep,
        float: floatHint === "top" || floatHint === "bottom" || floatHint === "next-page" ? floatHint : undefined,
        breakBefore: breakHint === "column" || breakHint === "page" ? breakHint : undefined,
        token: textTokenOf(block, kind),
      };
    });
    const kindValue = String(chapter.kind ?? "chapter");
    const kind = kindValue === "frontMatter" || kindValue === "appendix" ? kindValue : "chapter";
    return { id: String(chapter.id ?? ""), kind, title: String(chapter.title ?? ""), blocks };
  });
  return { sections, source };
}

function documentFromFixtureJson(raw: Record<string, unknown>, source: string): DocumentModel | null {
  const sectionsValue = raw.sections;
  if (!Array.isArray(sectionsValue)) return null;
  const sections: DocSectionModel[] = sectionsValue.map((sectionValue) => {
    const section = sectionValue as Record<string, unknown>;
    const blocksValue = Array.isArray(section.blocks) ? section.blocks : [];
    const blocks: DocBlockModel[] = blocksValue.map((blockValue) => {
      const block = blockValue as Record<string, unknown>;
      const kind = blockKindOf(String(block.kind ?? block.type ?? "paragraph"));
      const hints = (block.hints ?? block.layoutHints ?? {}) as Record<string, unknown>;
      const span: "column" | "full" = hints.span === "full" ? "full" : "column";
      const keep: DocBlockModel["keep"] = hints.keep === "with-next" || hints.keep === "together" ? hints.keep : "auto";
      const float = hints.float;
      const breakBefore = hints.breakBefore;
      const blockRecord = block as Record<string, unknown>;
      return {
        id: String(block.id ?? ""),
        kind,
        span,
        keep,
        float: float === "top" || float === "bottom" || float === "next-page" ? float : undefined,
        breakBefore: breakBefore === "column" || breakBefore === "page" ? breakBefore : undefined,
        token: textTokenOf(blockRecord, kind),
      };
    });
    const kindValue = String(section.kind ?? "chapter");
    const kind = kindValue === "frontMatter" || kindValue === "appendix" ? kindValue : "chapter";
    return { id: String(section.id ?? ""), kind, title: String(section.title ?? ""), blocks };
  });
  return { sections, source };
}

/** Attach visible-text tokens from a WP2 fixture `blocks` map (id -> {text}). */
function attachFixtureBlockTexts(document: DocumentModel, blocks: Record<string, unknown>): void {
  for (const section of document.sections) {
    for (const block of section.blocks) {
      if (block.token) continue;
      const raw = blocks[block.id];
      if (!isRecord(raw)) continue;
      const text = raw.text;
      if (typeof text !== "string") continue;
      const normalized = normalizeText(text);
      if (normalized.length >= 10) block.token = normalized.slice(0, 24);
    }
  }
}

function loadDocument(path: string | undefined): DocumentModel | null {
  if (!path || !existsSync(path)) return null;
  const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  // WP2 fixture wrapper: { fixture, templatePolicy, page, project, blocks, measurements, ... }
  if (isRecord(raw.project)) {
    const fromProject = documentFromProjectJson(raw.project, path);
    if (fromProject) return fromProject;
  }
  return documentFromProjectJson(raw, path) ?? documentFromFixtureJson(raw, path);
}

/**
 * Load the semantic document that produced a plan.
 *
 * Accepted shapes: a LayoutDocument JSON (`sections`), a project JSON
 * (`chapters`), a WP2 fixture wrapper (`document`/`project` + `fixture` id), or
 * an editor `.dndproj` archive. A wrapper whose block hints are not inlined can
 * reference the WP1 fixture module; the module is imported read-only as an
 * input document (the harness still computes every layout metric itself).
 */
async function loadDocumentForTarget(fixturePath: string | undefined, projectPath: string | undefined): Promise<DocumentModel | null> {
  if (fixturePath && existsSync(fixturePath) && fixturePath.endsWith(".json")) {
    const raw = JSON.parse(readFileSync(fixturePath, "utf8")) as Record<string, unknown>;
    if (isRecord(raw.document)) {
      const fromDocument = documentFromFixtureJson(raw.document, fixturePath);
      if (fromDocument) return fromDocument;
    }
    // WP2 M1 fixture shape: { layoutDocument (hints, no text), blocks (id->{text}), blockMarkers }.
    if (isRecord(raw.layoutDocument)) {
      const fromLayout = documentFromFixtureJson(raw.layoutDocument, fixturePath);
      if (fromLayout) {
        if (isRecord(raw.blocks)) attachFixtureBlockTexts(fromLayout, raw.blocks);
        return fromLayout;
      }
    }
    // A WP2 wrapper may only reference the WP1 fixture module; the semantic
    // hints (span/keep) live there, while the projected `project` JSON has no
    // hints. Prefer the referenced fixture document for hint-aware checks.
    if (typeof raw.fixture === "string" && /naturalFlow/i.test(raw.fixture)) {
      try {
        // vite-node resolves this TS fixture module at runtime; plain tsc cannot
        // type a .ts specifier without allowImportingTsExtensions.
        // @ts-expect-error TS5097 is intentional for the runtime-only fixture import.
        const module = (await import("../src/layout/fixtures/naturalFlow.ts")) as unknown as { naturalFlowDocument?: Record<string, unknown> };
        if (module.naturalFlowDocument) return documentFromFixtureJson(module.naturalFlowDocument, `${fixturePath}#naturalFlowDocument`);
      } catch {
        // Fixture module unavailable: fall through to the projected document and
        // report hint-dependent checks with the reduced document.
      }
    }
    if (isRecord(raw.project)) {
      const fromProject = documentFromProjectJson(raw.project, fixturePath);
      if (fromProject) return fromProject;
    }
    const fromFixture = documentFromFixtureJson(raw, fixturePath) ?? documentFromProjectJson(raw, fixturePath);
    if (fromFixture) return fromFixture;
  }
  if (fixturePath) {
    if (fixturePath.endsWith(".dndproj")) return loadDocumentFromDndproj(fixturePath);
    const direct = loadDocument(fixturePath);
    if (direct) return direct;
  }
  if (projectPath) {
    if (projectPath.endsWith(".dndproj")) return loadDocumentFromDndproj(projectPath);
    return loadDocument(projectPath);
  }
  return null;
}

/** Load a project document from an editor `.dndproj` archive (metadata + chapter files). */
async function loadDocumentFromDndproj(path: string): Promise<DocumentModel | null> {
  if (!existsSync(path)) return null;
  const zip = await JSZip.loadAsync(readFileSync(path));
  const metadataFile = zip.file("project.json");
  if (!metadataFile) return null;
  const metadata = JSON.parse(await metadataFile.async("string")) as Record<string, unknown>;
  const chapterFiles = Object.keys(zip.files).filter((name) => name.startsWith("chapters/") && name.endsWith(".json")).sort();
  const chapters: Record<string, unknown>[] = [];
  for (const name of chapterFiles) {
    const file = zip.file(name);
    if (!file) continue;
    chapters.push(JSON.parse(await file.async("string")) as Record<string, unknown>);
  }
  return documentFromProjectJson({ ...metadata, chapters }, path);
}

// ---------------------------------------------------------------------------
// PDF measurement
// ---------------------------------------------------------------------------

interface PdfWordData { text: string; x0: number; y0: number; x1: number; y1: number; }
interface PdfLineData { x0: number; y0: number; x1: number; y1: number; text: string; }
interface PdfImageRect { x0: number; y0: number; x1: number; y1: number; }

interface PdfPageMetrics {
  page: number;
  wordCount: number;
  text: string;
  lines: PdfLineData[];
  words: PdfWordData[];
  imageCount: number;
  imageRects: PdfImageRect[];
  contentBottomPt: number;
  bottomWhitespacePt: number;
  bottomWhitespaceRatio: number;
  nearBlank: boolean;
  blank: boolean;
  pageOverflowWords: number;
  marginOverflowWords: number;
  hangingWords: number;
  fullWidthTextBand: boolean;
  fullWidthImageBand: boolean;
}

interface PdfFontMetrics {
  count: number;
  fonts: { name: string; type: string; embedded: boolean }[];
  type3Count: number;
}

interface PdfMetrics {
  pdfPath: string;
  pageCount: number;
  pageWidthPt: number;
  pageHeightPt: number;
  fileSizeBytes: number;
  geometry: PageGeometryDefaults;
  contentWidthPt: number;
  contentHeightPt: number;
  pages: PdfPageMetrics[];
  /** Whitespace-normalized page text for token locating across line breaks. */
  normalizedPages: string[];
  blankPages: number[];
  nearBlankPages: number[];
  imageCount: number;
  imagePages: number[];
  imageGeometryCollected: boolean;
  fonts: PdfFontMetrics;
  imageOverflowPages: number[];
  pageOverflowPages: number[];
  pageOverflowSamples: { page: number; x0: number; y0: number; x1: number; y1: number }[];
  marginOverflowPages: number[];
  marginOverflowSamples: { page: number; x0: number; y0: number; x1: number; y1: number }[];
  hangingOverflowPages: number[];
  fullWidthBandPages: number[];
  underfilledPages: { page: number; ratio: number }[];
  avgBottomWhitespacePt: number;
  avgBottomWhitespaceRatio: number;
  log?: { path: string; overfullHbox: number; overfullVbox: number; latexErrors: number; undefinedReferences: number };
}

const WORD_RE = /<word xMin="([\d.\-]+)" yMin="([\d.\-]+)" xMax="([\d.\-]+)" yMax="([\d.\-]+)">([\s\S]*?)<\/word>/g;

function decodeXmlEntities(value: string): string {
  return value
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function readPdfInfo(pdfPath: string): { pageCount: number; pageWidthPt: number; pageHeightPt: number; fileSizeBytes: number } {
  const info = execOrThrow("pdfinfo", [pdfPath]);
  const pages = Number(/^Pages:\s+(\d+)/m.exec(info)?.[1] ?? 0);
  const size = /^Page size:\s+([\d.]+)\s+x\s+([\d.]+)/m.exec(info);
  const fileSize = Number(/^File size:\s+(\d+)/m.exec(info)?.[1] ?? 0);
  if (!pageMatchExists(info)) throw new Error(`pdfinfo 输出无法解析：${pdfPath}`);
  return { pageCount: pages, pageWidthPt: Number(size?.[1] ?? 595.28), pageHeightPt: Number(size?.[2] ?? 841.89), fileSizeBytes: fileSize };
}

function pageMatchExists(info: string): boolean {
  return /^Pages:\s+\d+/m.test(info);
}

/** Page furniture: page numbers/roman folios that sit in the top/bottom margin. */
function isPageFurnitureWord(word: PdfWordData, geometry: typeof A4, heightPt: number): boolean {
  if (!/^[0-9ivxlcdm]+$/i.test(word.text.trim())) return false;
  return word.y1 <= geometry.marginTopPt + 2 || word.y0 >= heightPt - geometry.marginBottomPt - 2;
}

/** Font inventory via pdffonts (embedded flags included; Type3 is expected for OTF/CFF subsets). */
function readPdfFonts(pdfPath: string): PdfFontMetrics {
  const result = spawnSync("pdffonts", [pdfPath], { encoding: "utf8" });
  const stdout = result.stdout ?? "";
  const lines = stdout.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const fonts: { name: string; type: string; embedded: boolean }[] = [];
  for (const line of lines) {
    if (/^name\s+type\s+encoding/i.test(line.trim())) continue;
    if (/^-+\s+-+/.test(line.trim())) continue;
    const columns = line.trim().split(/\s{2,}/);
    if (columns.length < 2) continue;
    const name = columns[0] ?? "";
    const type = columns[1] ?? "";
    fonts.push({ name, type, embedded: /\byes\b/i.test(line) });
  }
  return {
    count: fonts.length,
    fonts,
    type3Count: fonts.filter((font) => /type\s*3/i.test(font.type)).length,
  };
}

function readPdfWords(pdfPath: string): { pageWidthPt: number; pageHeightPt: number; pages: { words: PdfWordData[]; lines: PdfLineData[] }[] } {
  const html = execOrThrow("pdftotext", ["-bbox", pdfPath, "-"]);
  const pages: { words: PdfWordData[]; lines: PdfLineData[] }[] = [];
  const pageChunks = html.split("<page ");
  for (let index = 1; index < pageChunks.length; index += 1) {
    const chunk = pageChunks[index];
    const words: PdfWordData[] = [];
    WORD_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = WORD_RE.exec(chunk)) !== null) {
      words.push({
        text: decodeXmlEntities(match[5]),
        x0: Number(match[1]),
        y0: Number(match[2]),
        x1: Number(match[3]),
        y1: Number(match[4]),
      });
    }
    pages.push({ words, lines: groupWordsIntoLines(words) });
  }
  const firstPage = pageChunks[1] ?? "";
  const width = Number(/width="([\d.]+)"/.exec(firstPage)?.[1] ?? 0);
  const height = Number(/height="([\d.]+)"/.exec(firstPage)?.[1] ?? 0);
  return { pageWidthPt: width, pageHeightPt: height, pages };
}

function groupWordsIntoLines(words: PdfWordData[]): PdfLineData[] {
  const sorted = [...words].sort((left, right) => left.y0 - right.y0 || left.x0 - right.x0);
  const lines: PdfLineData[] = [];
  for (const word of sorted) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(word.y0 - line.y0) <= 2.5) {
      line.x0 = Math.min(line.x0, word.x0);
      line.x1 = Math.max(line.x1, word.x1);
      line.y0 = Math.min(line.y0, word.y0);
      line.y1 = Math.max(line.y1, word.y1);
      line.text += word.text;
    } else {
      lines.push({ x0: word.x0, y0: word.y0, x1: word.x1, y1: word.y1, text: word.text });
    }
  }
  return lines;
}

/** Pages that contain at least one embedded image, from pdfimages -list. */
function readPdfImageCounts(pdfPath: string): Map<number, number> {
  const counts = new Map<number, number>();
  const output = execOrThrow("pdfimages", ["-list", pdfPath]);
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+\d+\s+(image|smask)\s+/.exec(line);
    if (!match) continue;
    if (match[2] !== "image") continue;
    const page = Number(match[1]);
    counts.set(page, (counts.get(page) ?? 0) + 1);
  }
  return counts;
}

interface SvgImageParseResult { rects: PdfImageRect[]; }

/** Visible image rectangles from the pdftocairo SVG for one page (clip aware). */
function readSvgImageRects(svgText: string): SvgImageParseResult {
  const imageSizes = new Map<string, { width: number; height: number }>();
  const imageRe = /<image id="(image\d+)" width="(\d+)" height="(\d+)"/g;
  let imageMatch: RegExpExecArray | null;
  while ((imageMatch = imageRe.exec(svgText)) !== null) {
    imageSizes.set(imageMatch[1], { width: Number(imageMatch[2]), height: Number(imageMatch[3]) });
  }
  const clips = new Map<string, PdfImageRect>();
  const clipRe = /<clipPath id="(clip\d+)">([\s\S]*?)<\/clipPath>/g;
  let clipMatch: RegExpExecArray | null;
  while ((clipMatch = clipRe.exec(svgText)) !== null) {
    const numbers = (clipMatch[2].match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    if (numbers.length < 4) continue;
    const xs = numbers.filter((_, index) => index % 2 === 0);
    const ys = numbers.filter((_, index) => index % 2 === 1);
    clips.set(clipMatch[1], { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) });
  }
  const surfaceIndex = svgText.indexOf('<g id="surface1">');
  const body = surfaceIndex >= 0 ? svgText.slice(surfaceIndex) : svgText;
  const rects: PdfImageRect[] = [];
  const stack: (PdfImageRect | null)[] = [];
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    const groupMatch = /<g clip-path="url\(#(clip\d+)\)"/.exec(trimmed);
    if (groupMatch) {
      stack.push(clips.get(groupMatch[1]) ?? null);
      continue;
    }
    if (trimmed === "</g>") {
      if (stack.length > 0) stack.pop();
      continue;
    }
    const useMatch = /<use xlink:href="#(image\d+)"[^>]*transform="matrix\(([^)]*)\)"/.exec(trimmed);
    if (!useMatch) continue;
    const size = imageSizes.get(useMatch[1]);
    if (!size) continue;
    const values = useMatch[2].split(",").map(Number);
    if (values.length < 6 || values.some((value) => !Number.isFinite(value))) continue;
    const [a, , , d, e, f] = values;
    let rect: PdfImageRect = { x0: e, y0: f, x1: e + a * size.width, y1: f + d * size.height };
    for (const clip of stack) {
      if (!clip) continue;
      rect = { x0: Math.max(rect.x0, clip.x0), y0: Math.max(rect.y0, clip.y0), x1: Math.min(rect.x1, clip.x1), y1: Math.min(rect.y1, clip.y1) };
    }
    if (rect.x1 - rect.x0 > 1 && rect.y1 - rect.y0 > 1) rects.push(rect);
  }
  return { rects };
}

function readPdfImageRects(pdfPath: string, pages: number[], tempDir: string): Map<number, PdfImageRect[]> {
  const result = new Map<number, PdfImageRect[]>();
  mkdirSync(tempDir, { recursive: true });
  for (const page of pages) {
    const svgPath = join(tempDir, `page-${String(page).padStart(3, "0")}.svg`);
    const outcome = exec("pdftocairo", ["-svg", "-f", String(page), "-l", String(page), pdfPath, svgPath]);
    if (outcome.status !== 0 || !existsSync(svgPath)) {
      result.set(page, []);
      continue;
    }
    result.set(page, readSvgImageRects(readFileSync(svgPath, "utf8")).rects);
  }
  return result;
}

function readTexLog(logPath: string | undefined): PdfMetrics["log"] {
  if (!logPath || !existsSync(logPath)) return undefined;
  const text = readFileSync(logPath, "utf8");
  const count = (pattern: RegExp): number => (text.match(pattern) ?? []).length;
  return {
    path: logPath,
    overfullHbox: count(/Overfull \\hbox/g),
    overfullVbox: count(/Overfull \\vbox/g),
    latexErrors: count(/^!.*$/gm),
    undefinedReferences: count(/undefined references?/gi),
  };
}

function measurePdf(pdfPath: string, tag: string, logPath?: string, collectImageGeometry = true): PdfMetrics {
  const info = readPdfInfo(pdfPath);
  const geometry = Math.abs(info.pageWidthPt - LETTER.widthPt) < 1 ? { ...LETTER } : { ...A4, widthPt: info.pageWidthPt, heightPt: info.pageHeightPt };
  geometry.widthPt = info.pageWidthPt;
  geometry.heightPt = info.pageHeightPt;
  const contentWidthPt = geometry.widthPt - geometry.marginLeftPt - geometry.marginRightPt;
  const contentHeightPt = geometry.heightPt - geometry.marginTopPt - geometry.marginBottomPt;
  const parsed = readPdfWords(pdfPath);
  const imageCounts = readPdfImageCounts(pdfPath);
  const imagePages = [...imageCounts.keys()].sort((left, right) => left - right);
  const imageRects = collectImageGeometry
    ? readPdfImageRects(pdfPath, imagePages, join(ROOT, "build/layout-verification/.tmp-svg", tag))
    : new Map<number, PdfImageRect[]>();
  const pages: PdfPageMetrics[] = parsed.pages.map((pageData, index) => {
    const page = index + 1;
    const words = pageData.words;
    const lines = pageData.lines;
    const rects = imageRects.get(page) ?? [];
    const imageCount = imageCounts.get(page) ?? 0;
    const contentBottomLimit = geometry.heightPt - geometry.marginBottomPt;
    const contentTops = words.map((word) => word.y1);
    if (imageCount > 0) for (const rect of rects) contentTops.push(rect.y1);
    const contentBottom = contentTops.length > 0 ? Math.max(...contentTops) : geometry.marginTopPt;
    const bottomWhitespacePt = Math.max(0, contentBottomLimit - contentBottom);
    const pageOverflowWords = words.filter((word) => word.x0 < -1 || word.x1 > geometry.widthPt + 1 || word.y0 < -1 || word.y1 > geometry.heightPt + 1).length;
    const marginOverflowWords = words.filter((word) => !isPageFurnitureWord(word, geometry, geometry.heightPt)).filter((word) =>
      word.x0 < geometry.marginLeftPt - THRESHOLDS.marginOverflowTolerancePt ||
      word.x1 > geometry.widthPt - geometry.marginRightPt + THRESHOLDS.marginOverflowTolerancePt ||
      word.y0 < geometry.marginTopPt - THRESHOLDS.marginOverflowTolerancePt ||
      word.y1 > geometry.heightPt - geometry.marginBottomPt + THRESHOLDS.marginOverflowTolerancePt).length;
    const hangingWords = words.filter((word) => {
      const outside = word.x0 < geometry.marginLeftPt - 2 || word.x1 > geometry.widthPt - geometry.marginRightPt + 2 || word.y1 > geometry.heightPt - geometry.marginBottomPt + 2;
      const withinTolerance = word.x0 >= geometry.marginLeftPt - THRESHOLDS.marginOverflowTolerancePt && word.x1 <= geometry.widthPt - geometry.marginRightPt + THRESHOLDS.marginOverflowTolerancePt;
      return outside && withinTolerance;
    }).length;
    const fullWidthTextBand = lines.some((line) => line.x1 - line.x0 >= THRESHOLDS.fullWidthBandRatio * contentWidthPt);
    const fullWidthImageBand = rects.some((rect) => rect.x1 - rect.x0 >= THRESHOLDS.fullWidthBandRatio * contentWidthPt);
    return {
      page,
      wordCount: words.length,
      text: normalizeText(words.map((word) => word.text).join("")),
      lines,
      words,
      imageCount,
      imageRects: rects,
      contentBottomPt: round(contentBottom),
      bottomWhitespacePt: round(bottomWhitespacePt),
      bottomWhitespaceRatio: round(bottomWhitespacePt / Math.max(1, contentHeightPt), 3),
      nearBlank: words.length <= 10 && imageCount === 0,
      blank: words.length === 0 && imageCount === 0,
      pageOverflowWords,
      marginOverflowWords,
      hangingWords,
      fullWidthTextBand,
      fullWidthImageBand,
    };
  });
  const imageOverflowPages = pages.filter((page) => page.imageRects.some((rect) => rect.x0 < -1 || rect.y0 < -1 || rect.x1 > geometry.widthPt + 1 || rect.y1 > geometry.heightPt + 1)).map((page) => page.page);
  const pageOverflowSamples = pages.flatMap((page) => page.words
    .filter((word) => word.x0 < -1 || word.x1 > geometry.widthPt + 1 || word.y0 < -1 || word.y1 > geometry.heightPt + 1)
    .slice(0, 5)
    .map((word) => ({ page: page.page, x0: round(word.x0), y0: round(word.y0), x1: round(word.x1), y1: round(word.y1) })));
  const marginOverflowSamples = pages.flatMap((page) => page.words
    .filter((word) => word.x0 < geometry.marginLeftPt - THRESHOLDS.marginOverflowTolerancePt || word.x1 > geometry.widthPt - geometry.marginRightPt + THRESHOLDS.marginOverflowTolerancePt || word.y0 < geometry.marginTopPt - THRESHOLDS.marginOverflowTolerancePt || word.y1 > geometry.heightPt - geometry.marginBottomPt + THRESHOLDS.marginOverflowTolerancePt)
    .slice(0, 5)
    .map((word) => ({ page: page.page, x0: round(word.x0), y0: round(word.y0), x1: round(word.x1), y1: round(word.y1) })));
  const totalWhitespace = pages.reduce((sum, page) => sum + page.bottomWhitespacePt, 0);
  return {
    pdfPath,
    pageCount: info.pageCount,
    pageWidthPt: geometry.widthPt,
    pageHeightPt: geometry.heightPt,
    fileSizeBytes: info.fileSizeBytes,
    geometry,
    contentWidthPt,
    contentHeightPt,
    pages,
    normalizedPages: pages.map((page) => normalizeText(page.text)),
    blankPages: pages.filter((page) => page.blank).map((page) => page.page),
    nearBlankPages: pages.filter((page) => page.nearBlank && !page.blank).map((page) => page.page),
    imageCount: imagePages.reduce((sum, page) => sum + (imageCounts.get(page) ?? 0), 0),
    imagePages,
    imageGeometryCollected: collectImageGeometry,
    fonts: readPdfFonts(pdfPath),
    imageOverflowPages,
    pageOverflowPages: pages.filter((page) => page.pageOverflowWords > 0).map((page) => page.page),
    pageOverflowSamples,
    marginOverflowPages: pages.filter((page) => page.marginOverflowWords > 0).map((page) => page.page),
    marginOverflowSamples,
    hangingOverflowPages: pages.filter((page) => page.hangingWords > 0).map((page) => page.page),
    fullWidthBandPages: pages.filter((page) => page.fullWidthTextBand || page.fullWidthImageBand).map((page) => page.page),
    underfilledPages: pages.filter((page) => page.bottomWhitespaceRatio > THRESHOLDS.unexplainedWhitespaceRatio && !page.blank).map((page) => ({ page: page.page, ratio: page.bottomWhitespaceRatio })),
    avgBottomWhitespacePt: round(totalWhitespace / Math.max(1, pages.length)),
    avgBottomWhitespaceRatio: round(totalWhitespace / Math.max(1, pages.length) / Math.max(1, contentHeightPt), 3),
    log: readTexLog(logPath),
  };
}

// ---------------------------------------------------------------------------
// Token fallback from generated LaTeX block comments
// ---------------------------------------------------------------------------

/**
 * WP2's LaTeX backend emits `% block:<id>` comments before each rendered block.
 * When the fixture document carries no visible block text (M1 fixture), those
 * comments are the only authoritative block->text mapping. Parsing them gives
 * the verifier a read-only token source without trusting the backend layout.
 */
function parseLatexBlockTokens(texPath: string): Map<string, string[]> {
  const result = new Map<string, string[]>();
  if (!existsSync(texPath)) return result;
  const lines = readFileSync(texPath, "utf8").split(/\r?\n/);
  let current: string | null = null;
  let buffer: string[] = [];
  const flush = (): void => {
    if (!current) return;
    const candidates: string[] = [];
    const cleaned = buffer
      .filter((line) => !line.trim().startsWith("%"))
      .join(" ")
      .replace(/\\[a-zA-Z@]+\*?(\[[^\]]*\])?/g, " ")
      .replace(/[{}]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    for (const piece of cleaned.split(/[\s,;:，。！？、；：""''（）()\[\]]+/)) {
      const run = normalizeText(piece);
      if (run.length >= 10) candidates.push(run.slice(0, 28));
    }
    result.set(current, candidates);
  };
  for (const line of lines) {
    const match = /^% block:(.+)$/.exec(line.trim());
    if (match) {
      flush();
      current = match[1].trim();
      buffer = [];
      continue;
    }
    if (current) buffer.push(line);
  }
  flush();
  return result;
}

/**
 * Attach tokens from the WP1 fixture module exports
 * (`naturalFlowBlockMarkers` / `naturalFlowBlockText`). Markers such as
 * `NF-<blockId>` are intended to be injected into the PDF by WP2; when they are
 * present they are preferred because they are unique by construction.
 */
async function attachTokensFromFixtureModule(document: DocumentModel, fixturePath: string, metrics: PdfMetrics): Promise<number> {
  if (!fixturePath.endsWith(".json")) return 0;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(readFileSync(fixturePath, "utf8")) as Record<string, unknown>;
  } catch {
    return 0;
  }
  if (typeof raw.fixture !== "string" || !/naturalFlow/i.test(raw.fixture)) return 0;
  let module: Record<string, unknown>;
  try {
    // Same runtime-only TS fixture import as in loadDocumentForTarget.
    // @ts-expect-error TS5097 is intentional for the runtime-only fixture import.
    module = (await import("../src/layout/fixtures/naturalFlow.ts")) as unknown as Record<string, unknown>;
  } catch {
    return 0;
  }
  const markers = (module.naturalFlowBlockMarkers ?? {}) as Record<string, string>;
  const texts = (module.naturalFlowBlockText ?? {}) as Record<string, string>;
  let attached = 0;
  for (const section of document.sections) {
    for (const block of section.blocks) {
      if (block.token) continue;
      const candidates: string[] = [];
      const marker = markers[block.id];
      if (typeof marker === "string") candidates.push(marker);
      const blockText = texts[block.id];
      if (typeof blockText === "string") {
        const normalized = normalizeText(blockText);
        if (normalized.length >= 10) candidates.push(normalized.slice(0, 24));
        if (normalized.length > 24) candidates.push(normalized.slice(8, 32));
      }
      for (const candidate of candidates) {
        const pages = tokenPages(metrics, candidate);
        if (pages.length === 1) { block.token = candidate; attached += 1; break; }
      }
    }
  }
  return attached;
}

/** Attach tokens from LaTeX block comments to document blocks that lack one. */
function attachTokensFromLatex(document: DocumentModel, texPath: string, metrics: PdfMetrics): number {
  const blockTexts = parseLatexBlockTokens(texPath);
  let attached = 0;
  for (const section of document.sections) {
    for (const block of section.blocks) {
      if (block.token) continue;
      const candidates = blockTexts.get(block.id) ?? [];
      let chosen: string | null = null;
      for (const candidate of candidates) {
        const pages = tokenPages(metrics, candidate);
        if (pages.length === 1) { chosen = candidate; break; }
      }
      if (!chosen) continue;
      block.token = chosen;
      attached += 1;
    }
  }
  return attached;
}

function countDocumentTokens(document: DocumentModel): number {
  return document.sections.reduce((sum, section) => sum + section.blocks.filter((block) => Boolean(block.token)).length, 0);
}

// ---------------------------------------------------------------------------
// PDF checks
// ---------------------------------------------------------------------------

interface PdfCheckContext {
  metrics: PdfMetrics;
  document: DocumentModel | null;
  label: string;
  /** M5-1 strict mode: content-width (non-bleed) full images must also be page-top. */
  requireImageTop?: boolean;
  /** M6 strict mode: cross-column/full-page images must span the full content width. */
  requireImageFullwidth?: boolean;
  /** M6 strict mode: the body page before a page-top image must not have a large blank. */
  requirePrecedingFill?: boolean;
}

function tokenPages(metrics: PdfMetrics, token: string): number[] {
  const pages: number[] = [];
  const needle = normalizeText(token);
  if (!needle) return pages;
  for (const page of metrics.pages) {
    const haystack = metrics.normalizedPages?.[page.page - 1] ?? normalizeText(page.text);
    if (haystack.includes(needle)) pages.push(page.page);
  }
  return pages;
}

interface PdfDocumentAnalysis {
  finalPages: { page: number; sectionId: string }[];
  finalPageSet: Set<number>;
  sectionStartPages: number[];
  preludePages: number[];
  matchedTokenPages: Set<number>;
  unmatchedWordPages: number[];
  tocPages: number[];
  unexplainedWhitespacePages: number[];
  nearBlankUnexplainedPages: number[];
}

/**
 * Locate chapter-tail pages, chapter-start pages and pages that contain no
 * body-block evidence (prelude/title/TOC/empty-chapter pages). Repeated fixture
 * paragraphs make plain text matching ambiguous, so only tokens that occur on
 * exactly one PDF page are used for section boundaries.
 */
function analyzeDocumentPages(metrics: PdfMetrics, document: DocumentModel): PdfDocumentAnalysis {
  const tokenFrequency = new Map<string, number>();
  for (const section of document.sections) for (const block of section.blocks) if (block.token) tokenFrequency.set(block.token, (tokenFrequency.get(block.token) ?? 0) + 1);
  /**
   * Pages where a token occurs, but only for tokens that identify exactly one
   * block in the document. A token can still span two pages when a table header
   * repeats on its continuation page; both pages belong to the same block.
   */
  const uniqueTokenPages = (token: string | null): number[] => {
    if (!token || (tokenFrequency.get(token) ?? 0) > 1) return [];
    return tokenPages(metrics, token);
  };
  const finalPages: { page: number; sectionId: string }[] = [];
  const sectionStartPages: number[] = [];
  const matchedTokenPages = new Set<number>();
  for (const section of document.sections) {
    const sectionPages = section.blocks.flatMap((block) => uniqueTokenPages(block.token));
    if (sectionPages.length > 0) {
      finalPages.push({ page: Math.max(...sectionPages), sectionId: section.id });
      sectionStartPages.push(Math.min(...sectionPages));
    }
  }
  for (const page of metrics.pages) {
    for (const section of document.sections) {
      for (const block of section.blocks) {
        if (block.token && (tokenFrequency.get(block.token) ?? 0) === 1 && (metrics.normalizedPages?.[page.page - 1] ?? normalizeText(page.text)).includes(normalizeText(block.token))) matchedTokenPages.add(page.page);
      }
    }
  }
  const unmatchedWordPages = metrics.pages.filter((page) => page.wordCount > 0 && !page.blank && !matchedTokenPages.has(page.page)).map((page) => page.page);
  // Contents/TOC pages are structural single-purpose pages (e.g. app preview
  // TOC): their whitespace is intentional, not an unexplained layout gap.
  const tocPages = metrics.pages.filter((page) => /目录|Contents|Table of Contents/i.test(page.text)).map((page) => page.page);
  const finalPageSet = new Set(finalPages.map((entry) => entry.page));
  const firstContentPage = sectionStartPages.length > 0 ? Math.min(...sectionStartPages) : Number.POSITIVE_INFINITY;
  const preludePages = metrics.pages.map((page) => page.page).filter((page) => page < firstContentPage);
  const excluded = new Set<number>([...finalPageSet, ...preludePages, ...unmatchedWordPages, ...tocPages]);
  const unexplainedWhitespacePages = metrics.underfilledPages.filter((entry) => !excluded.has(entry.page)).map((entry) => entry.page);
  const nearBlankUnexplainedPages = metrics.nearBlankPages.filter((page) => !excluded.has(page));
  return { finalPages, finalPageSet, sectionStartPages: [...new Set(sectionStartPages)], preludePages, matchedTokenPages, unmatchedWordPages, tocPages, unexplainedWhitespacePages, nearBlankUnexplainedPages };
}

/** Block id -> first PDF page, for blocks whose text token is unique. */
function blockPageMap(metrics: PdfMetrics, document: DocumentModel): { map: Map<string, number>; duplicates: Set<string>; missing: string[]; matched: number; total: number } {
  const tokenOwners = new Map<string, string[]>();
  for (const section of document.sections) {
    for (const block of section.blocks) {
      if (!block.token) continue;
      const owners = tokenOwners.get(block.token) ?? [];
      owners.push(block.id);
      tokenOwners.set(block.token, owners);
    }
  }
  const map = new Map<string, number>();
  const duplicates = new Set<string>();
  const missing: string[] = [];
  let matched = 0;
  let total = 0;
  for (const section of document.sections) {
    for (const block of section.blocks) {
      if (!block.token) continue;
      total += 1;
      const owners = tokenOwners.get(block.token) ?? [];
      if (owners.length > 1) {
        duplicates.add(block.id);
        continue;
      }
      const pages = tokenPages(metrics, block.token);
      if (pages.length === 0) {
        missing.push(block.id);
        continue;
      }
      map.set(block.id, pages[0]);
      matched += 1;
    }
  }
  return { map, duplicates, missing, matched, total };
}

function pdfChecks(context: PdfCheckContext): CheckResult[] {
  const { metrics, document } = context;
  const checks: CheckResult[] = [];
  const analysis = document ? analyzeDocumentPages(metrics, document) : null;
  checks.push(makeCheck("pdf-pages", "PDF 页数/纸型可读", metrics.pageCount > 0 ? "PASS" : "FAIL", `${metrics.pageCount} 页，${round(metrics.pageWidthPt, 2)}×${round(metrics.pageHeightPt, 2)}pt`, { pageCount: metrics.pageCount, pageWidthPt: metrics.pageWidthPt, pageHeightPt: metrics.pageHeightPt, fileSizeBytes: metrics.fileSizeBytes }));

  // M4 HTML backend: a Chromium print PDF must contain a real text layer and
  // images (not a screenshot-only/degenerate export), and be A4.
  const textPages = metrics.pages.filter((page) => page.wordCount > 0).length;
  const totalWords = metrics.pages.reduce((sum, page) => sum + page.wordCount, 0);
  const wordRange = metrics.pages.length === 0 ? [0, 0] : [Math.min(...metrics.pages.map((page) => page.wordCount)), Math.max(...metrics.pages.map((page) => page.wordCount))];
  checks.push(makeCheck(
    "pdf-content-inventory",
    "PDF 文本层/图片清单（HTML 后端可核验文本与图片）",
    totalWords > 0 ? "PASS" : "FAIL",
    `文本页 ${textPages}/${metrics.pageCount}，words=${totalWords}（每页 ${wordRange[0]}–${wordRange[1]}），图片 ${metrics.imageCount} 张/图片页 ${metrics.imagePages.length}`,
    { textPages, pageCount: metrics.pageCount, totalWords, wordRange, imageCount: metrics.imageCount, imagePages: metrics.imagePages },
  ));
  const a4Width = 595.28;
  const a4Height = 841.89;
  const sizeDeltaPt = Math.max(Math.abs(metrics.pageWidthPt - a4Width), Math.abs(metrics.pageHeightPt - a4Height));
  checks.push(makeCheck(
    "pdf-page-size",
    "页面尺寸为 A4（595.28×841.89pt，±2pt）",
    sizeDeltaPt <= 2 ? "PASS" : "FAIL",
    `${round(metrics.pageWidthPt, 2)}×${round(metrics.pageHeightPt, 2)}pt（最大偏差 ${round(sizeDeltaPt, 2)}pt）`,
    { pageWidthPt: metrics.pageWidthPt, pageHeightPt: metrics.pageHeightPt, a4Width, a4Height, sizeDeltaPt: round(sizeDeltaPt, 2) },
  ));

  // M5-4: font inventory before/after comparison support (Type3 is expected for
  // OTF/CFF subsets and is reported, not failed).
  checks.push(makeCheck(
    "pdf-fonts",
    "PDF 字体清单（HTML/LaTeX 前后对比用）",
    metrics.fonts.count > 0 ? "PASS" : "UNVERIFIED",
    metrics.fonts.count === 0
      ? "pdffonts 未返回字体（无法核对字体；不伪造 PASS）"
      : `${metrics.fonts.count} 个字体，嵌入 ${metrics.fonts.fonts.filter((font) => font.embedded).length}，Type3 ${metrics.fonts.type3Count}（OTF/CFF 子集预期）；字体：${metrics.fonts.fonts.slice(0, 6).map((font) => font.name).join(", ")}`,
    { ...metrics.fonts },
  ));

  // M5-1: wide full-frame images (cover / chapter opening / full-width blocks)
  // must be the page-top content with no text above them; bleed images may touch
  // the paper edge. Inline images are intentionally not constrained.
  if (!metrics.imageGeometryCollected) {
    checks.push(makeCheck("pdf-image-placement", "封面/章首/跨栏图片页顶且图前无文字", "UNVERIFIED", "未采集逐页图片几何（--fast 模式）；无法核对图片置顶/出血", { collected: false }));
  } else {
    const wideImagePages: { page: number; topPt: number; widthPt: number; bleed: boolean; textAbove: boolean; topmost: boolean; firstTextTopPt: number | null }[] = [];
    const imagePlacementViolations: string[] = [];
    const bleedViolations: string[] = [];
    const wideViolations: string[] = [];
    for (const page of metrics.pages) {
      if (page.imageRects.length === 0) continue;
      const bodyWords = page.words.filter((word) => !isPageFurnitureWord(word, metrics.geometry, metrics.pageHeightPt));
      const textTop = bodyWords.length > 0 ? Math.min(...bodyWords.map((word) => word.y0)) : null;
      const textBelowTop = textTop === null ? [] : bodyWords.filter((word) => word.y1 <= (page.imageRects[0]?.y0 ?? 0) - 2);
      for (const rect of page.imageRects) {
        const widthPt = rect.x1 - rect.x0;
        const bleed = widthPt >= metrics.pageWidthPt - 4 || (rect.x0 <= 1 && rect.x1 >= metrics.pageWidthPt - 1);
        const wide = bleed || widthPt >= metrics.contentWidthPt * 0.9;
        if (!wide) continue;
        const imageTop = rect.y0;
        const topmost = textTop === null || imageTop <= textTop + 2;
        const textAbove = textTop !== null && textTop < imageTop - 2;
        const atTop = imageTop <= metrics.geometry.marginTopPt + 6 || bleed;
        wideImagePages.push({ page: page.page, topPt: round(imageTop), widthPt: round(widthPt), bleed, textAbove, topmost, firstTextTopPt: textTop === null ? null : round(textTop) });
        const problems: string[] = [];
        if (textAbove) problems.push(`p${page.page} 宽图前有文字（textTop=${round(textTop ?? 0)} < imageTop=${round(imageTop)}）`);
        if (!atTop) problems.push(`p${page.page} 宽图不在页顶（y0=${round(imageTop)}，marginTop=${metrics.geometry.marginTopPt}）`);
        if (!topmost && textTop !== null) problems.push(`p${page.page} 宽图非页首内容`);
        if (bleed) bleedViolations.push(...problems);
        else wideViolations.push(...problems);
      }
    }
    const strictWide = Boolean(context.requireImageTop);
    imagePlacementViolations.push(...bleedViolations);
    if (strictWide) imagePlacementViolations.push(...wideViolations);
    checks.push(makeCheck(
      "pdf-image-placement",
      strictWide ? "封面/章首/跨栏图片页顶且图前无文字（strict：含版心宽图）" : "封面/章首/出血图片页顶且图前无文字（版心宽图仅记录）",
      wideImagePages.length === 0
        ? "UNVERIFIED"
        : bleedViolations.length === 0 && (!strictWide || wideViolations.length === 0)
          ? "PASS"
          : "FAIL",
      wideImagePages.length === 0
        ? "无宽图/出血图可用作 M5-1 验证（不伪造 PASS）"
        : `${wideImagePages.length} 个宽图/出血图（pages ${[...new Set(wideImagePages.map((entry) => entry.page))].join(",")}；bleed ${wideImagePages.filter((entry) => entry.bleed).length}）；bleed 问题 ${bleedViolations.length}；版心宽图问题 ${wideViolations.length}${strictWide ? "（strict 计入）" : "（仅记录，--require-image-top 可启用 strict）"}：${(bleedViolations.concat(strictWide ? wideViolations : [])).slice(0, 8).join("；") || "无"}`,
      { wideImagePages, bleedViolations: bleedViolations.slice(0, 20), wideViolations: wideViolations.slice(0, 20), strictWide, marginTopPt: metrics.geometry.marginTopPt },
    ));
  }

  // M6-1/M6-2: cross-column images must span the full content width (figure*/stfloats
  // contract) and must not leave a mostly-empty body page before them.
  if (!metrics.imageGeometryCollected) {
    checks.push(makeCheck("pdf-image-fullwidth", "跨栏图满两栏宽（M6 strict）", "UNVERIFIED", "未采集逐页图片几何（--fast）；无法核对满宽", { collected: false }));
    checks.push(makeCheck("pdf-preceding-page-fill", "跨栏图前页正文填充（M6 strict）", "UNVERIFIED", "未采集逐页图片几何（--fast）；无法核对前页填充", { collected: false }));
  } else {
    const wideRatio = 0.75;
    const fullWidthPages: { page: number; widthPt: number; ratio: number; bleed: boolean; full: boolean }[] = [];
    const fullWidthViolations: string[] = [];
    for (const page of metrics.pages) {
      if (page.imageRects.length === 0) continue;
      const topRect = page.imageRects.reduce((best, rect) => (rect.y0 < best.y0 ? rect : best), page.imageRects[0]);
      const widthPt = topRect.x1 - topRect.x0;
      const bleed = widthPt >= metrics.pageWidthPt - 4;
      if (!bleed && widthPt < metrics.contentWidthPt * wideRatio) continue;
      const expectedPt = bleed ? metrics.pageWidthPt - 4 : metrics.contentWidthPt - 6;
      const full = widthPt >= expectedPt;
      fullWidthPages.push({ page: page.page, widthPt: round(widthPt), ratio: round(widthPt / metrics.contentWidthPt), bleed, full });
      if (!full) fullWidthViolations.push(`p${page.page} 跨栏图宽 ${round(widthPt)}pt < 满宽 ${round(expectedPt)}pt（${Math.round((widthPt / metrics.contentWidthPt) * 100)}%）`);
    }
    const strictFullwidth = Boolean(context.requireImageFullwidth);
    checks.push(makeCheck(
      "pdf-image-fullwidth",
      "跨栏图满两栏宽（M6 strict）",
      fullWidthPages.length === 0
        ? "UNVERIFIED"
        : strictFullwidth && fullWidthViolations.length > 0
          ? "FAIL"
          : "PASS",
      fullWidthPages.length === 0
        ? "未定位到跨栏/宽图（不伪造 PASS）"
        : `${fullWidthPages.length} 个宽图（pages ${[...new Set(fullWidthPages.map((entry) => entry.page))].join(",")}；bleed ${fullWidthPages.filter((entry) => entry.bleed).length}）；满宽 ${fullWidthPages.filter((entry) => entry.full).length}/${fullWidthPages.length}；${strictFullwidth ? (fullWidthViolations.length === 0 ? "strict PASS" : `strict FAIL：${fullWidthViolations.slice(0, 8).join("；")}`) : `记录项（--require-image-fullwidth 启用 strict）：${fullWidthViolations.slice(0, 8).join("；") || "无"}`}`,
      { fullWidthPages, violations: fullWidthViolations.slice(0, 20), strictFullwidth, contentWidthPt: metrics.contentWidthPt },
    ));

    const precedingFillPages: { imagePage: number; bodyPage: number; ratio: number; words: number; widthPt: number; explained: boolean }[] = [];
    const precedingFillViolations: string[] = [];
    const sectionFinalPageNumbers = new Set((analysis?.finalPages ?? []).map((entry) => entry.page));
    const tocPageNumbers = new Set<number>([...(analysis?.tocPages ?? []), ...metrics.pages.filter((page) => /目录|Contents|Table of Contents/i.test(page.text)).map((page) => page.page)]);
    for (const entry of fullWidthPages) {
      const bodyPage = entry.page - 1;
      if (bodyPage < 1) continue;
      const page = metrics.pages[bodyPage - 1];
      if (!page) continue;
      const explained = sectionFinalPageNumbers.has(bodyPage) || tocPageNumbers.has(bodyPage) || page.wordCount === 0;
      precedingFillPages.push({ imagePage: entry.page, bodyPage, ratio: round(page.bottomWhitespaceRatio), words: page.wordCount, widthPt: entry.widthPt, explained });
      if (!explained && page.bottomWhitespaceRatio > 0.4) {
        precedingFillViolations.push(`p${bodyPage}（跨栏图 p${entry.page} 前页）页底未用 ${Math.round(page.bottomWhitespaceRatio * 100)}%，正文 ${page.wordCount} words`);
      }
    }
    const strictPreceding = Boolean(context.requirePrecedingFill);
    checks.push(makeCheck(
      "pdf-preceding-page-fill",
      "跨栏图前页正文填充（M6 strict）",
      precedingFillPages.length === 0
        ? "UNVERIFIED"
        : strictPreceding && precedingFillViolations.length > 0
          ? "FAIL"
          : "PASS",
      precedingFillPages.length === 0
        ? "未定位到“跨栏图前一页”（不伪造 PASS）"
        : `${precedingFillPages.length} 个跨栏图前页；>40% 且非章节末/TOC：${precedingFillViolations.length === 0 ? "无" : precedingFillViolations.slice(0, 8).join("；")}${strictPreceding ? "（strict）" : "（记录项，--require-preceding-fill 启用 strict）"}`,
      { precedingFillPages, violations: precedingFillViolations.slice(0, 20), strictPreceding, threshold: 0.4 },
    ));
  }

  // M5-2: statBlock-adjacent whitespace (before/after comparison support).
  if (document) {
    const statBlockTokens: string[] = [];
    for (const section of document.sections) for (const block of section.blocks) if (block.kind === "statBlock" && block.token) statBlockTokens.push(block.token);
    const statBlockPages: { page: number; ratio: number; nearBlank: boolean }[] = [];
    for (const page of metrics.pages) {
      if (page.wordCount === 0) continue;
      const normalized = metrics.normalizedPages?.[page.page - 1] ?? "";
      const hasStat = statBlockTokens.some((token) => normalized.includes(normalizeText(token)));
      if (!hasStat) continue;
      statBlockPages.push({ page: page.page, ratio: page.bottomWhitespaceRatio, nearBlank: page.nearBlank });
    }
    const sectionFinal = new Set((analysis?.finalPages ?? []).map((entry) => entry.page));
    const statBlockUnderfilled = statBlockPages.filter((entry) => entry.ratio > THRESHOLDS.unexplainedWhitespaceRatio && !sectionFinal.has(entry.page));
    const avgStatWhitespace = statBlockPages.length > 0 ? round(statBlockPages.reduce((sum, entry) => sum + entry.ratio, 0) / statBlockPages.length) : null;
    checks.push(makeCheck(
      "pdf-statblock-whitespace",
      "资料块附近无不可解释大空白（M5-2 before/after）",
      statBlockPages.length === 0 ? "UNVERIFIED" : statBlockUnderfilled.length === 0 ? "PASS" : "FAIL",
      statBlockPages.length === 0
        ? "未定位到 statBlock 文本页（不伪造 PASS）"
        : `statBlock 页 ${statBlockPages.length}（${statBlockPages.map((entry) => entry.page).join(",")}）；平均页底未用 ${avgStatWhitespace}；>40% 且非章节末页：${statBlockUnderfilled.map((entry) => `p${entry.page}(${Math.round(entry.ratio * 100)}%)`).join(", ") || "无"}`,
      { statBlockPages, underfilled: statBlockUnderfilled, avgRatio: avgStatWhitespace, threshold: THRESHOLDS.unexplainedWhitespaceRatio },
    ));
  } else {
    checks.push(makeCheck("pdf-statblock-whitespace", "资料块附近无不可解释大空白（M5-2 before/after）", "UNVERIFIED", "未提供 document/fixture JSON，无法定位 statBlock 页", {}));
  }

  checks.push(makeCheck(
    "pdf-blank-pages",
    "无全空白页（无文本且无图片）",
    metrics.blankPages.length <= THRESHOLDS.blankPagesMax ? "PASS" : "FAIL",
    metrics.blankPages.length === 0 ? "无空白页" : `空白页 ${metrics.blankPages.join(", ")}`,
    { blankPages: metrics.blankPages, threshold: THRESHOLDS.blankPagesMax },
  ));

  const explainPages = (pages: number[]): string => {
    if (!analysis) return pages.join(", ");
    const finals = pages.filter((page) => analysis.finalPageSet.has(page));
    const prelude = pages.filter((page) => analysis.preludePages.includes(page));
    const unmatched = pages.filter((page) => analysis.unmatchedWordPages.includes(page));
    const parts: string[] = [];
    if (finals.length > 0) parts.push(`章节末页 ${finals.join(",")}`);
    if (prelude.length > 0) parts.push(`前置页 ${prelude.join(",")}`);
    if (unmatched.length > 0) parts.push(`无正文 block 页 ${unmatched.join(",")}`);
    return parts.join("；") || "无";
  };

  if (analysis) {
    checks.push(makeCheck(
      "pdf-near-blank-pages",
      "无近空白页（≤10 词且无图片，章节末/前置/空章节页除外）",
      analysis.nearBlankUnexplainedPages.length <= THRESHOLDS.nearBlankPagesMax ? "PASS" : "FAIL",
      analysis.nearBlankUnexplainedPages.length === 0
        ? (metrics.nearBlankPages.length === 0 ? "无近空白页" : `近空白页均为可解释页面（${explainPages(metrics.nearBlankPages)}）`)
        : `不可解释近空白页 ${analysis.nearBlankUnexplainedPages.join(", ")}`,
      { nearBlankPages: metrics.nearBlankPages, unexplained: analysis.nearBlankUnexplainedPages, explained: explainPages(metrics.nearBlankPages), threshold: THRESHOLDS.nearBlankPagesMax },
    ));
  } else {
    checks.push(makeCheck("pdf-near-blank-pages", "无近空白页（≤10 词且无图片）", "UNVERIFIED", `未提供文档 JSON，无法区分章节末页；近空白页：${metrics.nearBlankPages.join(", ") || "无"}`, { nearBlankPages: metrics.nearBlankPages }));
  }

  const pageOverflowTotal = metrics.pages.reduce((sum, page) => sum + page.pageOverflowWords, 0);
  checks.push(makeCheck(
    "pdf-page-overflow",
    "无文字越出纸张",
    metrics.pageOverflowPages.length === 0 && pageOverflowTotal === 0 ? "PASS" : "FAIL",
    pageOverflowTotal === 0 ? "无越出纸张的文字" : `越出纸张的单词 ${pageOverflowTotal} 个，页 ${metrics.pageOverflowPages.join(", ")}`,
    { pages: metrics.pageOverflowPages, words: pageOverflowTotal, samples: metrics.pageOverflowSamples },
  ));

  const marginOverflowTotal = metrics.pages.reduce((sum, page) => sum + page.marginOverflowWords, 0);
  checks.push(makeCheck(
    "pdf-margin-overflow",
    `无文字越过可打印边距超过 ${THRESHOLDS.marginOverflowTolerancePt}pt`,
    marginOverflowTotal === 0 ? "PASS" : "FAIL",
    marginOverflowTotal === 0
      ? (metrics.hangingOverflowPages.length > 0 ? `容差内悬挂 ${metrics.hangingOverflowPages.length} 页（CJK 标点，忽略）` : "无边距溢出")
      : `越过边距 ${marginOverflowTotal} 个单词，页 ${metrics.marginOverflowPages.join(", ")}`,
    { pages: metrics.marginOverflowPages, words: marginOverflowTotal, samples: metrics.marginOverflowSamples, hangingPages: metrics.hangingOverflowPages, tolerancePt: THRESHOLDS.marginOverflowTolerancePt },
  ));

  checks.push(makeCheck(
    "pdf-image-overflow",
    "无图片越出纸张",
    !metrics.imageGeometryCollected ? "UNVERIFIED" : metrics.imageOverflowPages.length === 0 ? "PASS" : "FAIL",
    !metrics.imageGeometryCollected
      ? "未采集逐页图片几何（无 PagePlan 的基线快速模式）；图片数量仍由 pdfimages 记录"
      : metrics.imageOverflowPages.length === 0 ? "无越界图片" : `越界图片页 ${metrics.imageOverflowPages.join(", ")}`,
    { pages: metrics.imageOverflowPages, collected: metrics.imageGeometryCollected },
  ));

  if (metrics.log) {
    const overfull = metrics.log.overfullHbox + metrics.log.overfullVbox;
    const failed = overfull > THRESHOLDS.overfullMax || metrics.log.latexErrors > THRESHOLDS.latexErrorsMax;
    checks.push(makeCheck(
      "pdf-log",
      "LaTeX 0 Overfull / 0 error",
      failed ? "FAIL" : "PASS",
      `Overfull hbox ${metrics.log.overfullHbox}，vbox ${metrics.log.overfullVbox}，error ${metrics.log.latexErrors}，undefined refs ${metrics.log.undefinedReferences}`,
      { ...metrics.log, overfullMax: THRESHOLDS.overfullMax, errorsMax: THRESHOLDS.latexErrorsMax },
    ));
  } else {
    checks.push(makeCheck("pdf-log", "LaTeX 0 Overfull / 0 error", "UNVERIFIED", "未提供编译日志（--log）"));
  }

  if (analysis) {
    checks.push(makeCheck(
      "pdf-unexplained-whitespace",
      `非章节末页无未解释空白（页底未用 > ${Math.round(THRESHOLDS.unexplainedWhitespaceRatio * 100)}%，排除前置/章节末/无 block 页）`,
      analysis.unexplainedWhitespacePages.length <= THRESHOLDS.unexplainedWhitespaceMax ? "PASS" : "FAIL",
      analysis.unexplainedWhitespacePages.length === 0
        ? `平均页底未用 ${metrics.avgBottomWhitespacePt}pt（${Math.round(metrics.avgBottomWhitespaceRatio * 100)}%）；章节末页 ${[...analysis.finalPageSet].sort((a, b) => a - b).join(", ")}`
        : `未解释空白页 ${analysis.unexplainedWhitespacePages.join(", ")}`,
      {
        underfilledPages: metrics.underfilledPages,
        sectionFinalPages: analysis.finalPages,
        preludePages: analysis.preludePages,
        unmatchedWordPages: analysis.unmatchedWordPages,
        tocPages: analysis.tocPages,
        unexplainedPages: analysis.unexplainedWhitespacePages,
        avgBottomWhitespacePt: metrics.avgBottomWhitespacePt,
        avgBottomWhitespaceRatio: metrics.avgBottomWhitespaceRatio,
        threshold: THRESHOLDS.unexplainedWhitespaceMax,
      },
    ));
  } else {
    checks.push(makeCheck(
      "pdf-unexplained-whitespace",
      "非章节末页无未解释空白",
      "UNVERIFIED",
      `未提供项目/文档 JSON；页底未用 > ${Math.round(THRESHOLDS.unexplainedWhitespaceRatio * 100)}% 的页：${metrics.underfilledPages.map((entry) => entry.page).join(", ") || "无"}（无法区分章节末页）`,
      { underfilledPages: metrics.underfilledPages },
    ));
  }

  checks.push(makeCheck(
    "pdf-fullwidth-bands",
    "全宽文本/图片带（用于 Plan↔PDF 对照）",
    "PASS",
    `全宽带页 ${metrics.fullWidthBandPages.length} 页：${metrics.fullWidthBandPages.join(", ") || "无"}`,
    { pages: metrics.fullWidthBandPages },
  ));

  if (analysis) {
    checks.push(makeCheck(
      "pdf-document-mapping",
      "正文 block 文本可在 PDF 中定位（用于空白率与一致性）",
      analysis.unmatchedWordPages.length === 0 || analysis.matchedTokenPages.size > 0 ? "PASS" : "FAIL",
      `已定位 token 的页 ${analysis.matchedTokenPages.size}；章节起始页 ${analysis.sectionStartPages.join(", ")}；无正文 block 的页 ${analysis.unmatchedWordPages.join(", ") || "无"}`,
      { matchedTokenPages: [...analysis.matchedTokenPages].sort((a, b) => a - b), sectionStartPages: analysis.sectionStartPages, unmatchedWordPages: analysis.unmatchedWordPages, preludePages: analysis.preludePages },
    ));
  }

  return checks;
}

// ---------------------------------------------------------------------------
// PagePlan model + checks
// ---------------------------------------------------------------------------

interface PlanFrameModel {
  id: string;
  page: number;
  column: number;
  kind: "column" | "full";
  xPt: number;
  yPt: number;
  widthPt: number;
  heightPt: number;
}

interface PlanPlacementModel {
  blockId: string;
  kind: string;
  sectionId: string;
  page: number;
  frame: number;
  frameId: string;
  order: number;
  startYPt: number;
  endYPt: number;
  split: boolean;
}

interface PlanDiagnosticModel {
  code: string;
  severity: string;
  message: string;
  blockId?: string;
  sectionId?: string;
  page?: number;
  details?: Record<string, number | string | boolean>;
}

interface PlanStatsModel {
  pageCount: number;
  columnCount: number;
  contentWidthPt: number;
  contentHeightPt: number;
  usedHeightPt: number;
  unusedHeightPt: number;
  fullWidthPlacements: number;
  forcedPageBreaks: number;
  movedFullWidthBlocks: number;
}

interface PagePlanModel {
  pages: PlanFrameModel[][];
  placements: PlanPlacementModel[];
  diagnostics: PlanDiagnosticModel[];
  stats: PlanStatsModel;
}

interface PlanBundle {
  plan: PagePlanModel;
  template: TemplateModel | null;
  document: DocumentModel | null;
  source: string;
  /** Measurement mode recorded by the WP2 fixture (`latex`/`mock`/`html`). */
  measurementMode?: string;
  /** PDF pages that intentionally precede planned page 1 (title/TOC synthetic). */
  pdfPageOffset?: number;
  /** M3-1 density plan: converted StatBlocks and officially skipped ones. */
  density?: { convertedBlockIds: string[]; skipped: { blockId: string; reason?: string }[] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Attach M3-1 density metadata (converted/skipped StatBlocks) to a bundle. */
function attachDensityPlan(bundle: PlanBundle, densityPlanPath: string | undefined): void {
  if (!densityPlanPath || !existsSync(densityPlanPath)) return;
  try {
    const raw = JSON.parse(readFileSync(densityPlanPath, "utf8")) as Record<string, unknown>;
    const converted = Array.isArray(raw.convertedBlockIds) ? (raw.convertedBlockIds as unknown[]).map(String) : [];
    const skippedRaw = Array.isArray(raw.skipped) ? (raw.skipped as unknown[]) : [];
    const skipped = skippedRaw.map((entry) => {
      const record = isRecord(entry) ? entry : {};
      return { blockId: String(record.blockId ?? ""), reason: typeof record.reason === "string" ? record.reason : undefined };
    }).filter((entry) => entry.blockId.length > 0);
    bundle.density = { convertedBlockIds: converted, skipped };
  } catch {
    // Optional metadata only; the statBlock check will report measured state.
  }
}

function readPlanBundle(planPath: string, templatePath?: string, fixturePath?: string): PlanBundle {
  const raw = JSON.parse(readFileSync(planPath, "utf8")) as Record<string, unknown>;
  const wrapped = isRecord(raw.plan) ? (raw.plan as Record<string, unknown>) : raw;
  const plan = wrapped as unknown as PagePlanModel;
  const template = loadTemplate(templatePath) ?? (isRecord(raw.template) ? { geometry: geometryFromTemplate(raw.template) as PageGeometryDefaults, policies: policiesFromTemplate(raw.template), source: planPath } : null);
  const document = loadDocument(fixturePath) ?? (isRecord(raw.document) ? documentFromFixtureJson(raw.document, planPath) : null);
  if (!Array.isArray(plan.pages) || !Array.isArray(plan.placements)) throw new Error(`PagePlan 结构无效：${planPath}`);
  if (template && !template.geometry) throw new Error(`template 缺少 page.widthPt/heightPt：${planPath}`);
  let measurementMode: string | undefined;
  let pdfPageOffset: number | undefined;
  try {
    if (fixturePath && existsSync(fixturePath) && fixturePath.endsWith(".json")) {
      const fixtureRaw = JSON.parse(readFileSync(fixturePath, "utf8")) as Record<string, unknown>;
      if (typeof fixtureRaw.measurementMode === "string") measurementMode = fixtureRaw.measurementMode;
      if (isRecord(fixtureRaw.pageMapping)) {
        const titlePages = fixtureRaw.pageMapping.titlePages;
        const explicitOffset = fixtureRaw.pageMapping.pdfPageOffset;
        if (typeof titlePages === "number" && Number.isFinite(titlePages) && titlePages >= 0) pdfPageOffset = titlePages;
        if (typeof explicitOffset === "number" && Number.isFinite(explicitOffset) && explicitOffset >= 0) pdfPageOffset = explicitOffset;
      }
    }
  } catch {
    // Optional metadata only.
  }
  return { plan, template: template && isRecord(template.geometry as unknown) ? template : null, document, source: planPath, measurementMode, pdfPageOffset };
}

type CoordinateMode = "frame-relative" | "absolute-page";

interface PlanContext {
  plan: PagePlanModel;
  template: TemplateModel | null;
  document: DocumentModel | null;
  coordinateMode: CoordinateMode;
  geometry: PageGeometryDefaults;
  contentWidthPt: number;
  contentHeightPt: number;
  policies: LayoutPoliciesModel;
  placementByBlockId: Map<string, PlanPlacementModel>;
  placementsByPage: Map<number, PlanPlacementModel[]>;
  orderedPlacements: PlanPlacementModel[];
  docBlocks: Map<string, DocBlockModel>;
  docSectionOrder: Map<string, number>;
  assumedTemplate: boolean;
}

function buildPlanContext(input: PlanBundle): PlanContext {
  const geometry = input.template?.geometry ?? { ...A4 };
  const policies = input.template?.policies ?? { ...DEFAULT_POLICIES };
  const placementByBlockId = new Map<string, PlanPlacementModel>();
  const placementsByPage = new Map<number, PlanPlacementModel[]>();
  for (const placement of input.plan.placements) {
    placementByBlockId.set(placement.blockId, placement);
    const list = placementsByPage.get(placement.page) ?? [];
    list.push(placement);
    placementsByPage.set(placement.page, list);
  }
  const allFrameYs = input.plan.pages.flatMap((frames) => frames.map((frame) => frame.yPt));
  const firstFrameY = allFrameYs.length > 0 ? Math.min(...allFrameYs) : geometry.marginTopPt;
  const starts = input.plan.placements.map((placement) => placement.startYPt);
  const coordinateMode: CoordinateMode = starts.length > 0 && Math.min(...starts) >= firstFrameY - THRESHOLDS.placementTolerancePt && Math.min(...starts) > THRESHOLDS.placementTolerancePt
    ? "absolute-page"
    : "frame-relative";
  const docBlocks = new Map<string, DocBlockModel>();
  const docSectionOrder = new Map<string, number>();
  if (input.document) {
    input.document.sections.forEach((section, index) => {
      docSectionOrder.set(section.id, index);
      for (const block of section.blocks) docBlocks.set(block.id, block);
    });
  }
  return {
    plan: input.plan,
    template: input.template,
    document: input.document,
    coordinateMode,
    geometry,
    contentWidthPt: geometry.widthPt - geometry.marginLeftPt - geometry.marginRightPt,
    contentHeightPt: geometry.heightPt - geometry.marginTopPt - geometry.marginBottomPt,
    policies,
    placementByBlockId,
    placementsByPage,
    orderedPlacements: [...input.plan.placements].sort((left, right) => left.order - right.order),
    docBlocks,
    docSectionOrder,
    assumedTemplate: !input.template,
  };
}

function frameOfPlacement(context: PlanContext, placement: PlanPlacementModel): PlanFrameModel | undefined {
  const frames = context.plan.pages[placement.page - 1];
  if (!frames) return undefined;
  return frames[placement.frame] ?? frames.find((frame) => frame.id === placement.frameId);
}

/** Placement height start/end in frame-relative coordinates. */
function placementRelative(context: PlanContext, placement: PlanPlacementModel): { startY: number; endY: number; frame: PlanFrameModel | undefined } {
  const frame = frameOfPlacement(context, placement);
  if (!frame) return { startY: placement.startYPt, endY: placement.endYPt, frame };
  if (context.coordinateMode === "absolute-page") {
    return { startY: placement.startYPt - frame.yPt, endY: placement.endYPt - frame.yPt, frame };
  }
  return { startY: placement.startYPt, endY: placement.endYPt, frame };
}

function planSchemaChecks(plan: PagePlanModel): CheckResult[] {
  const issues: string[] = [];
  if (!Array.isArray(plan.pages)) issues.push("pages 不是数组");
  if (!Array.isArray(plan.placements)) issues.push("placements 不是数组");
  if (!Array.isArray(plan.diagnostics)) issues.push("diagnostics 不是数组");
  if (!isRecord(plan.stats as unknown)) issues.push("stats 缺失");
  if (Array.isArray(plan.pages)) {
    plan.pages.forEach((frames, pageIndex) => {
      if (!Array.isArray(frames)) { issues.push(`pages[${pageIndex}] 不是数组`); return; }
      frames.forEach((frame, frameIndex) => {
        const missing = ["id", "page", "column", "kind", "xPt", "yPt", "widthPt", "heightPt"].filter((key) => !(key in frame));
        if (missing.length > 0) issues.push(`frame ${pageIndex}/${frameIndex} 缺少 ${missing.join(",")}`);
        if (frame.page !== pageIndex + 1) issues.push(`frame ${frame.id} page=${frame.page} 与数组索引 ${pageIndex + 1} 不一致`);
        if (frame.kind !== "column" && frame.kind !== "full") issues.push(`frame ${frame.id} kind=${String(frame.kind)} 无效`);
      });
    });
  }
  if (Array.isArray(plan.placements)) {
    plan.placements.forEach((placement, index) => {
      const missing = ["blockId", "kind", "sectionId", "page", "frame", "frameId", "order", "startYPt", "endYPt"].filter((key) => !(key in placement));
      if (missing.length > 0) issues.push(`placement[${index}] 缺少 ${missing.join(",")}`);
      if (typeof placement.order !== "number") issues.push(`placement[${index}] order 不是数字`);
    });
  }
  return [makeCheck("plan-schema", "PagePlan 契约字段校验", issues.length === 0 ? "PASS" : "FAIL", issues.length === 0 ? "字段/页号/frame 索引有效" : issues.slice(0, 8).join("；"), { issues: issues.slice(0, 20) })];
}

function planChecks(input: PlanBundle, options: { targetPages?: number }): CheckResult[] {
  const context = buildPlanContext(input);
  const { plan } = context;
  const checks: CheckResult[] = [...planSchemaChecks(plan)];
  // types.ts (post-fix) documents startYPt/endYPt as page-absolute coordinates
  // in the same system as frame.yPt. A plan that mixes both conventions is not
  // interpretable; a frame-relative plan is reported as a contract mismatch.
  const absoluteStarts = plan.placements.filter((placement) => placement.startYPt >= context.geometry.marginTopPt - THRESHOLDS.placementTolerancePt).length;
  const relativeStarts = plan.placements.length - absoluteStarts;
  const mixedCoordinates = absoluteStarts > 0 && relativeStarts > 0;
  checks.push(makeCheck(
    "plan-coordinates",
    "BlockPlacement 坐标约定（types.ts: 页面绝对坐标，与 frame.yPt 同系）",
    mixedCoordinates ? "FAIL" : context.coordinateMode === "absolute-page" ? "PASS" : "FAIL",
    mixedCoordinates
      ? `坐标约定混用：${absoluteStarts} 个绝对坐标 / ${relativeStarts} 个 frame 相对坐标`
      : context.coordinateMode === "absolute-page"
        ? "placements 使用页面绝对坐标（与 types.ts 注释一致）"
        : "placements 使用 frame 相对坐标；types.ts 已声明页面绝对坐标，需 WP1/契约统一",
    { coordinateMode: context.coordinateMode, absoluteStarts, relativeStarts },
  ));

  // frames/placement basics
  const frameMap = new Map<string, PlanFrameModel>();
  const framesByPage = new Map<number, PlanFrameModel[]>();
  for (const frames of plan.pages) {
    for (const frame of frames) {
      frameMap.set(frame.id, frame);
      const list = framesByPage.get(frame.page) ?? [];
      list.push(frame);
      framesByPage.set(frame.page, list);
    }
  }

  const pagePlacements = context.placementsByPage;
  const blankPages = plan.pages.map((frames, index) => ({ page: index + 1, frames: frames.length, placements: (pagePlacements.get(index + 1) ?? []).length })).filter((entry) => entry.placements === 0).map((entry) => entry.page);
  checks.push(makeCheck("plan-blank-pages", "PagePlan 无空白页（页上无 block）", blankPages.length <= THRESHOLDS.blankPagesMax ? "PASS" : "FAIL", blankPages.length === 0 ? `共 ${plan.pages.length} 页，均有 block` : `空白页 ${blankPages.join(", ")}`, { blankPages, pageCount: plan.pages.length }));

  // block coverage against the document (pageBreak blocks are consumed as breaks)
  if (context.document) {
    const expectedBlocks = [...context.docBlocks.values()].filter((block) => block.kind !== "pageBreak");
    const missing = expectedBlocks.filter((block) => !context.placementByBlockId.has(block.id)).map((block) => block.id);
    const duplicates = plan.placements.map((placement) => placement.blockId).filter((id, index, all) => all.indexOf(id) !== index);
    const extra = [...context.placementByBlockId.keys()].filter((id) => !context.docBlocks.has(id));
    checks.push(makeCheck(
      "plan-block-coverage",
      "文档 block 全部放置且只放一次（pageBreak 除外）",
      missing.length === 0 && duplicates.length === 0 && extra.length === 0 ? "PASS" : "FAIL",
      missing.length + duplicates.length + extra.length === 0
        ? `${expectedBlocks.length} 个可放置 block 全部覆盖`
        : `缺失 ${missing.length}（${missing.slice(0, 6).join(",")}）；重复 ${duplicates.length}；多余 ${extra.length}`,
      { expected: expectedBlocks.length, placed: plan.placements.length, missing: missing.slice(0, 20), duplicates: [...new Set(duplicates)].slice(0, 20), extra: extra.slice(0, 20) },
    ));
  } else {
    checks.push(makeCheck("plan-block-coverage", "文档 block 全部放置且只放一次", "UNVERIFIED", "未提供 fixture/document JSON，无法核对 block 覆盖"));
  }

  // order: consecutive integers, 0- or 1-based (the Lead contract draft says
  // order is 0-based while src/layout/types.ts documents 1-based; accept both
  // and report the observed base until the contract is unified).
  const orders = plan.placements.map((placement) => placement.order).sort((left, right) => left - right);
  const orderBase = orders.length > 0 && orders[0] === 0 ? 0 : 1;
  const orderSequenceValid = orders.length === plan.placements.length && orders.every((order, index) => order === orderBase + index);
  const ordered = context.orderedPlacements;
  let documentOrderIssues: string[] = [];
  let columnOrderValid = true;
  let fullWidthOrderValid = true;
  let fullWidthDeferrals = 0;
  if (context.document) {
    // Full-width blocks may be deferred/floated by policy (diagnostics
    // full-width-deferred / full-width-floated), so strict document order is not
    // expected for them. Column blocks must keep their relative document order;
    // a full-width block may move later, but never before the column block that
    // precedes it in the document.
    const docIndex = new Map<string, number>();
    [...context.docBlocks.values()].forEach((block, index) => docIndex.set(block.id, index));
    const planIndex = new Map<string, number>();
    ordered.forEach((placement, index) => planIndex.set(placement.blockId, index));
    const fullWidthBlockIds = new Set([...context.docBlocks.values()].filter((block) => block.span === "full").map((block) => block.id));
    const deferredIds = new Set(plan.diagnostics.filter((diagnostic) => diagnostic.code === "full-width-deferred" || diagnostic.code === "full-width-floated").map((diagnostic) => diagnostic.blockId).filter((id): id is string => Boolean(id)));
    fullWidthDeferrals = deferredIds.size;
    let previousColumnIndex = -1;
    for (const placement of ordered) {
      const index = docIndex.get(placement.blockId);
      if (index === undefined) continue;
      if (fullWidthBlockIds.has(placement.blockId)) {
        // A deferred full-width block must not jump before the last column block.
        if (index < previousColumnIndex && !deferredIds.has(placement.blockId)) fullWidthOrderValid = false;
        continue;
      }
      if (index <= previousColumnIndex) columnOrderValid = false;
      previousColumnIndex = index;
    }
    // Plan reading positions can differ from document positions because deferred
    // full-width blocks move later and the following column blocks are
    // backfilled earlier. Column relative order is what must hold, not absolute
    // plan positions; report the shift counts for transparency.
    const moved = ordered.map((placement, planPosition) => ({ id: placement.blockId, documentPosition: docIndex.get(placement.blockId) ?? -1, planPosition })).filter((entry) => entry.documentPosition !== entry.planPosition);
    const movedColumns = moved.filter((entry) => !fullWidthBlockIds.has(entry.id)).length;
    documentOrderIssues = columnOrderValid ? [] : ordered.map((placement) => placement.blockId);
    (plan.stats as unknown as Record<string, unknown>).__movedColumns = movedColumns;
  }
  const orderOk = orderSequenceValid && columnOrderValid && fullWidthOrderValid;
  checks.push(makeCheck(
    "plan-order",
    "order 连续；column block 文档顺序保持；full block 只允许延后/浮动",
    orderOk ? "PASS" : "FAIL",
    orderOk
      ? `order 从 ${orderBase} 连续；column 顺序保持；${fullWidthDeferrals} 个全宽块按诊断延后/浮动`
      : `order 序列有效=${orderSequenceValid}；column 顺序=${columnOrderValid}；full 顺序=${fullWidthOrderValid}；column 移动 ${documentOrderIssues.length} 个`,
    { orderSequenceValid, orderBase, columnOrderValid, fullWidthOrderValid, fullWidthDeferrals, columnBlocksMovedByBackfill: (plan.stats as unknown as Record<string, unknown>).__movedColumns ?? null },
  ));

  // frames inside the content area, full-width width, column grid, no overlap
  const geometryIssues: string[] = [];
  const overlapIssues: string[] = [];
  const gridIssues: string[] = [];
  const margin = context.geometry;
  const contentLeft = margin.marginLeftPt;
  const contentTop = margin.marginTopPt;
  const contentRight = margin.widthPt - margin.marginRightPt;
  const contentBottom = margin.heightPt - margin.marginBottomPt;
  const columns = context.geometry.columns;
  const gutter = context.geometry.gutterPt;
  const contentWidth = contentRight - contentLeft;
  const columnWidth = (contentWidth - gutter * (columns - 1)) / columns;
  const tolerance = THRESHOLDS.frameTolerancePt;
  for (const frames of plan.pages) {
    const sortedFrames = [...frames];
    for (let index = 0; index < sortedFrames.length; index += 1) {
      const frame = sortedFrames[index];
      if (frame.xPt < contentLeft - tolerance || frame.yPt < contentTop - tolerance || frame.xPt + frame.widthPt > contentRight + tolerance || frame.yPt + frame.heightPt > contentBottom + tolerance) {
        geometryIssues.push(`${frame.id} 越出内容区`);
      }
      if (frame.kind === "full") {
        if (Math.abs(frame.widthPt - contentWidth) > tolerance) geometryIssues.push(`${frame.id} 全宽 frame 宽度 ${round(frame.widthPt)}≠${round(contentWidth)}`);
        if (Math.abs(frame.xPt - contentLeft) > tolerance) geometryIssues.push(`${frame.id} 全宽 frame 起点 x=${round(frame.xPt)}≠${round(contentLeft)}`);
      } else {
        const expectedX = contentLeft + frame.column * (columnWidth + gutter);
        if (Math.abs(frame.widthPt - columnWidth) > tolerance) gridIssues.push(`${frame.id} 列宽 ${round(frame.widthPt)}≠${round(columnWidth)}`);
        if (Math.abs(frame.xPt - expectedX) > tolerance) gridIssues.push(`${frame.id} x=${round(frame.xPt)}≠${round(expectedX)}`);
      }
      for (let other = index + 1; other < sortedFrames.length; other += 1) {
        const candidate = sortedFrames[other];
        const overlapX = Math.min(frame.xPt + frame.widthPt, candidate.xPt + candidate.widthPt) - Math.max(frame.xPt, candidate.xPt);
        const overlapY = Math.min(frame.yPt + frame.heightPt, candidate.yPt + candidate.heightPt) - Math.max(frame.yPt, candidate.yPt);
        if (overlapX > tolerance && overlapY > tolerance) overlapIssues.push(`${frame.id} 与 ${candidate.id} 重叠`);
      }
    }
  }
  checks.push(makeCheck("plan-frame-bounds", "frame 均在页面内容区内", geometryIssues.length === 0 ? "PASS" : "FAIL", geometryIssues.length === 0 ? "全部 frame 在内容区内" : geometryIssues.slice(0, 8).join("；"), { issues: geometryIssues.slice(0, 20), assumedTemplate: context.assumedTemplate }));
  checks.push(makeCheck("plan-frame-overlap", "同页 frame 互不重叠", overlapIssues.length === 0 ? "PASS" : "FAIL", overlapIssues.length === 0 ? "无重叠 frame" : overlapIssues.slice(0, 8).join("；"), { issues: overlapIssues.slice(0, 20) }));
  if (context.template) {
    checks.push(makeCheck("plan-frame-grid", "列 frame 宽度/x 位置符合模板栅格", gridIssues.length === 0 ? "PASS" : "FAIL", gridIssues.length === 0 ? `列宽 ${round(columnWidth)}pt，gutter ${gutter}pt` : gridIssues.slice(0, 8).join("；"), { issues: gridIssues.slice(0, 20), columnWidthPt: round(columnWidth), gutterPt: gutter, columns }));
  } else {
    checks.push(makeCheck("plan-frame-grid", "列 frame 宽度/x 位置符合模板栅格", "UNVERIFIED", "未提供 template.json；仅做相对校验"));
  }

  // placements inside their frames and non-overlapping vertically
  const flowIssues: string[] = [];
  for (const placement of plan.placements) {
    const frame = frameMap.get(placement.frameId);
    if (!frame) { flowIssues.push(`${placement.blockId} 的 frameId 不存在`); continue; }
    if (placement.page < 1 || placement.page > plan.pages.length) flowIssues.push(`${placement.blockId} page 越界`);
    const relative = placementRelative(context, placement);
    if (relative.startY < -THRESHOLDS.placementTolerancePt) flowIssues.push(`${placement.blockId} 起点在 frame 顶之上`);
    if (relative.endY < relative.startY) flowIssues.push(`${placement.blockId} end<start`);
    if (relative.endY - relative.startY > relative.frame!.heightPt + THRESHOLDS.placementTolerancePt) flowIssues.push(`${placement.blockId} 高度 ${round(relative.endY - relative.startY)} 超出 frame ${round(relative.frame!.heightPt)}`);
    if (relative.endY > relative.frame!.heightPt + THRESHOLDS.placementTolerancePt) flowIssues.push(`${placement.blockId} 越过 frame 底 ${round(relative.endY - relative.frame!.heightPt)}pt`);
    if (context.coordinateMode === "absolute-page") {
      const pageHeight = context.geometry.heightPt;
      const pageWidth = context.geometry.widthPt;
      const frame = relative.frame!;
      if (placement.startYPt < context.geometry.marginTopPt - THRESHOLDS.placementTolerancePt) flowIssues.push(`${placement.blockId} 绝对 y<上边距`);
      if (placement.endYPt > pageHeight - context.geometry.marginBottomPt + THRESHOLDS.placementTolerancePt) flowIssues.push(`${placement.blockId} 绝对 y 越过下边距`);
      if (placement.startYPt < frame.yPt - THRESHOLDS.placementTolerancePt) flowIssues.push(`${placement.blockId} 绝对 y 在 frame 上方`);
      void pageWidth;
    }
  }
  for (const [page, placements] of pagePlacements) {
    const byFrame = new Map<number, PlanPlacementModel[]>();
    for (const placement of placements) {
      const list = byFrame.get(placement.frame) ?? [];
      list.push(placement);
      byFrame.set(placement.frame, list);
    }
    for (const [frameIndex, list] of byFrame) {
      const sorted = [...list].sort((left, right) => placementRelative(context, left).startY - placementRelative(context, right).startY);
      for (let index = 1; index < sorted.length; index += 1) {
        const previous = placementRelative(context, sorted[index - 1]);
        const current = placementRelative(context, sorted[index]);
        if (current.startY < previous.endY - THRESHOLDS.placementTolerancePt) {
          flowIssues.push(`page ${page} frame ${frameIndex}: ${sorted[index - 1].blockId} 与 ${sorted[index].blockId} 垂直重叠`);
        }
      }
    }
  }
  checks.push(makeCheck("plan-flow", "block 均在所属 frame 内且垂直不重叠", flowIssues.length === 0 ? "PASS" : "FAIL", flowIssues.length === 0 ? "放置全部落在 frame 内" : flowIssues.slice(0, 8).join("；"), { issues: flowIssues.slice(0, 20) }));

  // full-width placement policy
  const fullWidthIssues: string[] = [];
  const fullFrames = plan.pages.flatMap((frames, index) => frames.filter((frame) => frame.kind === "full").map((frame) => ({ ...frame, page: index + 1 })));
  for (const frame of fullFrames) {
    // Only strict placement policies pin a full-width frame to the page top;
    // the "auto"/inline policy deliberately allows mid-page band frames.
    const strictFullWidthPolicy = context.policies.fullWidthPlacement === "next-page-top" || context.policies.fullWidthPlacement === "current-page-top";
    if (strictFullWidthPolicy && Math.abs(frame.yPt - contentTop) > tolerance) fullWidthIssues.push(`${frame.id} 全宽 frame 未在页顶（y=${round(frame.yPt)}，policy=${context.policies.fullWidthPlacement}）`);
  }
  const fullPlacementViolations: string[] = [];
  const columnInFullFrame: string[] = [];
  if (context.document) {
    for (const placement of plan.placements) {
      const block = context.docBlocks.get(placement.blockId);
      const frame = frameMap.get(placement.frameId);
      if (!block || !frame) continue;
      if (block.span === "full" && frame.kind !== "full") fullPlacementViolations.push(`${placement.blockId}（full）落在 ${frame.kind} frame`);
      if (block.span === "column" && frame.kind === "full") columnInFullFrame.push(placement.blockId);
    }
  }
  checks.push(makeCheck(
    "plan-fullwidth-frames",
    "full-span block 全部落在 full frame 且位于页顶",
    fullPlacementViolations.length === 0 && fullWidthIssues.length === 0 ? "PASS" : "FAIL",
    fullPlacementViolations.length + fullWidthIssues.length === 0
      ? `${plan.placements.filter((placement) => frameMap.get(placement.frameId)?.kind === "full").length} 个全宽放置；full frame ${fullFrames.length} 个`
      : [...fullPlacementViolations, ...fullWidthIssues].slice(0, 8).join("；"),
    { violations: [...fullPlacementViolations, ...fullWidthIssues].slice(0, 20), fullPlacements: plan.placements.filter((placement) => frameMap.get(placement.frameId)?.kind === "full").length, columnBlocksInFullFrames: columnInFullFrame.slice(0, 20) },
  ));

  // M3-4: full-width StatBlocks are auto-columnized by the density policy. A
  // remaining full-frame statBlock placement means the density pass regressed.
  const fullFrameStatBlocks = plan.placements
    .filter((placement) => context.docBlocks.get(placement.blockId)?.kind === "statBlock" && frameMap.get(placement.frameId)?.kind === "full")
    .map((placement) => ({ blockId: placement.blockId, page: placement.page, frameId: placement.frameId }));
  const densitySkipped = new Map((input.density?.skipped ?? []).map((entry) => [entry.blockId, entry.reason ?? "skipped"]));
  const unexpectedFullStatBlocks = fullFrameStatBlocks.filter((entry) => !densitySkipped.has(entry.blockId));
  const allowedFullStatBlocks = fullFrameStatBlocks.filter((entry) => densitySkipped.has(entry.blockId));
  checks.push(makeCheck(
    "plan-statblock-columnized",
    "全宽 StatBlock 已按自动密度策略 column 化（M3，允许 density 官方跳过项）",
    !context.document
      ? "UNVERIFIED"
      : unexpectedFullStatBlocks.length <= THRESHOLDS.statBlockFullPlacementsMax
        ? "PASS"
        : "FAIL",
    !context.document
      ? "未提供 document/fixture JSON，无法识别 statBlock 类型（不伪造结论）"
      : unexpectedFullStatBlocks.length === 0
        ? `无意外 full-frame StatBlock（density converted ${input.density?.convertedBlockIds.length ?? 0} 个${allowedFullStatBlocks.length > 0 ? `；官方跳过 ${allowedFullStatBlocks.map((entry) => `${entry.blockId}(${densitySkipped.get(entry.blockId)})`).join(", ")}` : ""}）`
        : `仍有 ${unexpectedFullStatBlocks.length} 个未被 density 跳过的 full-frame StatBlock：${unexpectedFullStatBlocks.slice(0, 12).map((entry) => `${entry.blockId}@p${entry.page}`).join(", ")}`,
    { fullFrameStatBlocks, allowedFullStatBlocks, unexpectedFullStatBlocks, densityConverted: input.density?.convertedBlockIds.length ?? null, threshold: THRESHOLDS.statBlockFullPlacementsMax },
  ));

  // M6-4: one visual stat block must correspond to exactly one StatBlock and one
  // plan placement (no split continuation blocks / duplicate placements).
  if (context.document) {
    const statBlockIds = context.document.sections.flatMap((section) => section.blocks.filter((block) => block.kind === "statBlock").map((block) => block.id));
    const duplicateStatBlockIds = statBlockIds.filter((blockId, index) => statBlockIds.indexOf(blockId) !== index);
    const placementCounts = new Map<string, number>();
    for (const placement of plan.placements) placementCounts.set(placement.blockId, (placementCounts.get(placement.blockId) ?? 0) + 1);
    const missingPlacements = statBlockIds.filter((blockId) => (placementCounts.get(blockId) ?? 0) === 0);
    const duplicatePlacements = statBlockIds.filter((blockId) => (placementCounts.get(blockId) ?? 0) > 1);
    checks.push(makeCheck(
      "plan-statblock-single",
      "资料块单块（每个视觉 statBlock 一个 block/placement）",
      statBlockIds.length === 0
        ? "UNVERIFIED"
        : duplicateStatBlockIds.length === 0 && missingPlacements.length === 0 && duplicatePlacements.length === 0
          ? "PASS"
          : "FAIL",
      statBlockIds.length === 0
        ? "document 中无 statBlock（不伪造 PASS）"
        : `${statBlockIds.length} 个 statBlock；重复 block ${duplicateStatBlockIds.length}；缺 placement ${missingPlacements.length}${missingPlacements.length > 0 ? `（${missingPlacements.slice(0, 6).join(",")}）` : ""}；多 placement ${duplicatePlacements.length}`,
      { statBlockCount: statBlockIds.length, duplicateStatBlockIds: duplicateStatBlockIds.slice(0, 20), missingPlacements: missingPlacements.slice(0, 20), duplicatePlacements: duplicatePlacements.slice(0, 20) },
    ));
  } else {
    checks.push(makeCheck("plan-statblock-single", "资料块单块（每个视觉 statBlock 一个 block/placement）", "UNVERIFIED", "未提供 document/fixture JSON，无法核对 statBlock 单块", {}));
  }

  // A deferred full-width block that owns its whole page is only a defect when
  // the page stays mostly empty: a near-full full-page stat block is legitimate.
  // Report every band-only page, FAIL only for wasteful ones (< usage threshold).
  const fullBandOnlyPages = plan.pages.map((frames, index) => {
    const placements = pagePlacements.get(index + 1) ?? [];
    if (placements.length === 0) return null;
    const fullPlacements = placements.filter((placement) => frameMap.get(placement.frameId)?.kind === "full");
    const columnPlacements = placements.filter((placement) => frameMap.get(placement.frameId)?.kind === "column");
    if (fullPlacements.length === 0 || columnPlacements.length > 0) return null;
    const usedHeight = fullPlacements.reduce((sum, placement) => sum + (placement.endYPt - placement.startYPt), 0);
    const usageRatio = round(usedHeight / Math.max(1, context.contentHeightPt), 3);
    return {
      page: index + 1,
      fullBlocks: fullPlacements.map((placement) => placement.blockId),
      usedHeightPt: round(usedHeight),
      usageRatio,
      wasteful: usageRatio < THRESHOLDS.fullBandOnlyMinUsageRatio,
    };
  }).filter((entry): entry is { page: number; fullBlocks: string[]; usedHeightPt: number; usageRatio: number; wasteful: boolean } => entry !== null);
  const wastefulBandOnlyPages = fullBandOnlyPages.filter((entry) => entry.wasteful);
  checks.push(makeCheck(
    "plan-fullband-only-pages",
    `无“全宽 block 独占整页且占页 <${Math.round(THRESHOLDS.fullBandOnlyMinUsageRatio * 100)}%”的空白页（deferred full band）`,
    wastefulBandOnlyPages.length <= THRESHOLDS.fullBandOnlyPagesMax ? "PASS" : "FAIL",
    fullBandOnlyPages.length === 0
      ? "无仅由 full band 占用的页"
      : `${fullBandOnlyPages.length} 页仅含 full band，其中 ${wastefulBandOnlyPages.length} 页占页 <${Math.round(THRESHOLDS.fullBandOnlyMinUsageRatio * 100)}%：` +
        fullBandOnlyPages.map((entry) => `p${entry.page}(${entry.fullBlocks.join("+")} 占页 ${Math.round(entry.usageRatio * 100)}%${entry.wasteful ? "，浪费" : "，接近整页，接受"})`).join("；"),
    { pages: fullBandOnlyPages, wastefulPages: wastefulBandOnlyPages.map((entry) => entry.page), threshold: THRESHOLDS.fullBandOnlyPagesMax, minUsageRatio: THRESHOLDS.fullBandOnlyMinUsageRatio },
  ));

  // keep-with-next / together
  const keepIssues: string[] = [];
  const keepSameColumnMisses: string[] = [];
  const blockKindOfPlacement = (placement: PlanPlacementModel): string => placement.kind || context.docBlocks.get(placement.blockId)?.kind || "paragraph";
  for (let index = 0; index < ordered.length; index += 1) {
    const placement = ordered[index];
    const block = context.docBlocks.get(placement.blockId);
    const kind = blockKindOfPlacement(placement);
    const keepRule = block?.keep ?? "auto";
    const headingKeep = kind === "heading" && context.policies.keepHeadingWithNext;
    if (!headingKeep && keepRule === "auto") continue;
    const next = ordered[index + 1];
    if (!next) continue;
    const samePage = next.page === placement.page;
    const sameFrame = next.page === placement.page && next.frameId === placement.frameId;
    if (!samePage) keepIssues.push(`${placement.blockId} 与下一块 ${next.blockId} 分处第 ${placement.page}/${next.page} 页`);
    else if (!sameFrame && block?.keep === "with-next") keepSameColumnMisses.push(`${placement.blockId}->${next.blockId} 同页不同栏`);
    if (block?.keep === "together" && placement.split) keepIssues.push(`${placement.blockId} 标记 together 但被拆分`);
  }
  checks.push(makeCheck(
    "plan-keep",
    "heading/keep-with-next 同页，together 不拆分",
    !context.document ? "UNVERIFIED" : keepIssues.length <= THRESHOLDS.keepViolationsMax ? "PASS" : "FAIL",
    !context.document
      ? "未提供 document/fixture JSON，缺少 keep hints，无法核对 keep 规则（不伪造结论）"
      : keepIssues.length === 0
        ? `keep 规则满足${keepSameColumnMisses.length > 0 ? `（${keepSameColumnMisses.length} 处同页不同栏，仅记录）` : ""}`
        : keepIssues.slice(0, 8).join("；"),
    { violations: keepIssues.slice(0, 20), samePageDifferentColumn: keepSameColumnMisses.slice(0, 20) },
  ));

  // chapter starts on a new page + sections contiguous in order
  const sectionIssues: string[] = [];
  const sectionOrderIssues: string[] = [];
  const consumedPageBreaks: { blockId: string; keepBlockId: string; keepPage: number; beforeKeepPage: number; nextPage: number }[] = [];
  if (context.document) {
    const placementSectionIndex = (placement: PlanPlacementModel): number => context.docSectionOrder.get(placement.sectionId) ?? -1;
    const sectionsInPlanOrder = [...new Set(ordered.map((placement) => placement.sectionId))].filter((id) => context.docSectionOrder.has(id));
    let previousLastPage = 0;
    let contiguous = true;
    for (const sectionId of sectionsInPlanOrder) {
      const sectionPlacements = ordered.filter((placement) => placement.sectionId === sectionId);
      if (sectionPlacements.length === 0) continue;
      const firstPage = Math.min(...sectionPlacements.map((placement) => placement.page));
      const lastPage = Math.max(...sectionPlacements.map((placement) => placement.page));
      const section = context.document.sections.find((candidate) => candidate.id === sectionId);
      if (context.policies.chapterStartsNewPage && section?.kind !== "frontMatter" && previousLastPage > 0 && firstPage <= previousLastPage) {
        sectionIssues.push(`${sectionId} 起始页 ${firstPage} ≤ 上一节末页 ${previousLastPage}`);
      }
      // contiguous order: section placements must be a contiguous run in reading order
      const indices = ordered.map((placement, index) => ({ placement, index })).filter((entry) => entry.placement.sectionId === sectionId).map((entry) => entry.index);
      if (indices.length > 1 && indices[indices.length - 1] - indices[0] !== indices.length - 1) contiguous = false;
      previousLastPage = Math.max(previousLastPage, lastPage);
    }
    if (!contiguous) sectionOrderIssues.push("同一 section 的放置顺序不连续");
    // explicit pageBreak blocks must start a new page
    const explicitBreakIssues: string[] = [];
    for (const section of context.document.sections) {
      section.blocks.forEach((block, blockIndex) => {
        if (block.kind !== "pageBreak") return;
        let previous: PlanPlacementModel | undefined;
        for (let cursor = blockIndex - 1; cursor >= 0; cursor -= 1) {
          const candidate = section.blocks[cursor];
          const placement = context.placementByBlockId.get(candidate.id);
          if (placement) { previous = placement; break; }
        }
        let next: PlanPlacementModel | undefined;
        for (let cursor = blockIndex + 1; cursor < section.blocks.length; cursor += 1) {
          const candidate = section.blocks[cursor];
          const placement = context.placementByBlockId.get(candidate.id);
          if (placement) { next = placement; break; }
        }
        if (previous && next && next.page <= previous.page) {
          // M4-7 decision A: a keep-with-next block can consume the pageBreak
          // (the pageBreak becomes break-before-heading). The break is still an
          // effective boundary when the keep block moved to the next page and
          // the block after the pageBreak shares that keep block's page.
          const consumedDiagnostic = plan.diagnostics.find((diagnostic) =>
            diagnostic.code === "explicit-page-break"
            && isRecord(diagnostic.details)
            && String((diagnostic.details as Record<string, unknown>).consumedPageBreakId ?? "") === block.id);
          if (consumedDiagnostic && isRecord(consumedDiagnostic.details)) {
            const details = consumedDiagnostic.details as Record<string, unknown>;
            const keepBlockId = String(details.keepBlockId ?? "");
            const keepPlacement = context.placementByBlockId.get(keepBlockId);
            const keepIndex = section.blocks.findIndex((candidate) => candidate.id === keepBlockId);
            let beforeKeep: PlanPlacementModel | undefined;
            for (let cursor = keepIndex - 1; cursor >= 0; cursor -= 1) {
              const placement = context.placementByBlockId.get(section.blocks[cursor].id);
              if (placement) { beforeKeep = placement; break; }
            }
            const validConsumedBoundary = Boolean(keepPlacement && beforeKeep && keepPlacement.page > beforeKeep.page && next.page === keepPlacement.page);
            if (validConsumedBoundary) {
              consumedPageBreaks.push({ blockId: block.id, keepBlockId, keepPage: keepPlacement!.page, beforeKeepPage: beforeKeep!.page, nextPage: next.page });
              return;
            }
            explicitBreakIssues.push(`${block.id}: keep 消费分页但有效边界无效（keep=${keepBlockId || "?"} keepPage=${keepPlacement?.page ?? "?"} before=${beforeKeep?.page ?? "?"} next=${next.page}）`);
            return;
          }
          explicitBreakIssues.push(`${block.id}: 分页后仍在第 ${next.page} 页`);
        }
      });
    }
    sectionIssues.push(...explicitBreakIssues);
  }
  checks.push(makeCheck(
    "plan-chapter-start",
    "chapter 起始新页且显式分页生效",
    !context.document ? "UNVERIFIED" : sectionIssues.length <= THRESHOLDS.chapterStartViolationsMax ? "PASS" : "FAIL",
    !context.document
      ? "未提供 document/fixture JSON，无法核对 chapter-start 与显式 pageBreak（不伪造结论）"
      : sectionIssues.length === 0
        ? "章节起始页与显式分页均正确"
        : sectionIssues.slice(0, 8).join("；"),
    { violations: sectionIssues.slice(0, 20), sectionOrderIssues, consumedPageBreaks },
  ));

  // stats consistency (recomputed independently)
  const usedHeight = plan.placements.reduce((sum, placement) => sum + (placement.endYPt - placement.startYPt), 0);
  const fullWidthPlacements = plan.placements.filter((placement) => frameMap.get(placement.frameId)?.kind === "full").length;
  const expectedForcedBreaks = plan.diagnostics.filter((diagnostic) => diagnostic.code === "explicit-page-break").length;
  const expectedMovedFullWidth = plan.diagnostics.filter((diagnostic) => diagnostic.code === "full-width-moved").length;
  const unusedCandidates = {
    "pages*columns*contentHeight-used": plan.pages.length * context.geometry.columns * (context.geometry.heightPt - context.geometry.marginTopPt - context.geometry.marginBottomPt) - usedHeight,
    "sumFrames-used": plan.pages.reduce((sum, frames) => sum + frames.reduce((frameSum, frame) => frameSum + frame.heightPt, 0), 0) - usedHeight,
    "pages*contentArea-used": plan.pages.length * context.contentWidthPt * context.contentHeightPt - usedHeight,
  };
  const candidateEntries = Object.entries(unusedCandidates);
  const matchedUnused = candidateEntries.find(([, value]) => Math.abs(value - plan.stats.unusedHeightPt) <= THRESHOLDS.planStatsTolerancePt);
  const statsIssues: string[] = [];
  const compare = (name: string, actual: number, expected: number, tolerance = THRESHOLDS.planStatsTolerancePt): void => {
    if (Math.abs(actual - expected) > tolerance) statsIssues.push(`${name} ${round(actual)}≠${round(expected)}`);
  };
  compare("stats.pageCount", plan.stats.pageCount, plan.pages.length, 0);
  compare("stats.columnCount", plan.stats.columnCount, context.geometry.columns, 0);
  compare("stats.contentWidthPt", plan.stats.contentWidthPt, context.contentWidthPt);
  compare("stats.contentHeightPt", plan.stats.contentHeightPt, context.contentHeightPt);
  compare("stats.usedHeightPt", plan.stats.usedHeightPt, usedHeight);
  compare("stats.fullWidthPlacements", plan.stats.fullWidthPlacements, fullWidthPlacements, 0);
  // forcedPageBreaks: the contract does not pin the definition; accept the
  // explicit break count, chapter-start count, or their sum and report which.
  const chapterStartCount = plan.diagnostics.filter((diagnostic) => diagnostic.code === "chapter-start").length;
  const forcedBreakCandidates: [string, number][] = [["explicit", expectedForcedBreaks], ["chapter-start", chapterStartCount], ["explicit+chapter-start", expectedForcedBreaks + chapterStartCount]];
  const matchedForced = forcedBreakCandidates.find(([, value]) => value === plan.stats.forcedPageBreaks);
  if (!matchedForced) statsIssues.push(`stats.forcedPageBreaks=${plan.stats.forcedPageBreaks} 不匹配 ${forcedBreakCandidates.map(([name, value]) => `${name}=${value}`).join(" / ")}`);
  compare("stats.movedFullWidthBlocks", plan.stats.movedFullWidthBlocks, expectedMovedFullWidth, 0);
  // unusedHeight candidates: page capacity minus used height, frame capacity
  // minus used height, and (bug suspicion) capacity minus full-band heights.
  const fullFrameHeights = plan.pages.flatMap((frames) => frames.filter((frame) => frame.kind === "full").map((frame) => frame.heightPt)).reduce((sum, value) => sum + value, 0);
  const capacity = plan.pages.length * context.geometry.columns * (context.geometry.heightPt - context.geometry.marginTopPt - context.geometry.marginBottomPt);
  const capacityMinusFullBand = capacity - fullFrameHeights;
  const capacityMinusUsedAndFullBand = capacity - usedHeight - fullFrameHeights;
  const unusedCandidatesExtended: [string, number][] = [
    ...candidateEntries.map(([name, value]): [string, number] => [name, value]),
    ["capacity-fullBandHeights(未扣 used)", capacityMinusFullBand],
    ["capacity-used-fullBandHeights(全宽高度双扣)", capacityMinusUsedAndFullBand],
  ];
  const matchedUnusedExtended = unusedCandidatesExtended.find(([, value]) => Math.abs(value - plan.stats.unusedHeightPt) <= THRESHOLDS.planStatsTolerancePt);
  if (!matchedUnusedExtended) statsIssues.push(`stats.unusedHeightPt=${round(plan.stats.unusedHeightPt)} 不匹配任何重算定义（${unusedCandidatesExtended.map(([name, value]) => `${name}=${round(value)}`).join("；")}）`);
  else if (matchedUnusedExtended[0] === "capacity-used-fullBandHeights(全宽高度双扣)") statsIssues.push(`stats.unusedHeightPt 等于「容量-已用-全宽带高度」(=${round(capacityMinusUsedAndFullBand)})：全宽 block 高度已计入 usedHeightPt，又被减一次；与 stats 注释「page area minus block heights」不符（应为 ${round(capacity - usedHeight)}）`);
  else if (matchedUnusedExtended[0] === "capacity-fullBandHeights(未扣 used)") statsIssues.push(`stats.unusedHeightPt 等于「总容量-全宽带高度」(=${round(capacityMinusFullBand)})，没有扣除已放置 block 高度；与 stats 注释「page area minus block heights」不符`);
  checks.push(makeCheck(
    "plan-stats",
    "PagePlan.stats 可由 placements/frames 独立复算",
    statsIssues.length === 0 ? "PASS" : "FAIL",
    statsIssues.length === 0 ? `usedHeight=${round(usedHeight)}pt，unused=${round(plan.stats.unusedHeightPt)}pt（定义：${matchedUnused?.[0]}）` : statsIssues.slice(0, 8).join("；"),
    { usedHeightPt: round(usedHeight), unusedCandidates: Object.fromEntries(unusedCandidatesExtended.map(([name, value]) => [name, round(value)])), forcedBreakDefinition: matchedForced?.[0] ?? "unmatched", unusedDefinition: matchedUnusedExtended?.[0] ?? "unmatched", stats: plan.stats, assumedTemplate: context.assumedTemplate },
  ));

  // diagnostics
  const codes = new Map<string, number>();
  for (const diagnostic of plan.diagnostics) codes.set(diagnostic.code, (codes.get(diagnostic.code) ?? 0) + 1);
  const errorDiagnostics = plan.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
  const blockingCodes = ["block-overflow", "measurement-missing", "keep-unsatisfied", "page-break-ignored"];
  const blocking = plan.diagnostics.filter((diagnostic) => blockingCodes.includes(diagnostic.code));
  const fullWidthUnused = plan.diagnostics.filter((diagnostic) => diagnostic.code === "full-width-unused-space");
  const diagnosticIssues = [...errorDiagnostics, ...blocking];
  checks.push(makeCheck(
    "plan-diagnostics",
    "无 error/block-overflow/keep-unsatisfied 诊断",
    diagnosticIssues.length === 0 ? "PASS" : "FAIL",
    diagnosticIssues.length === 0 ? `diagnostics ${plan.diagnostics.length} 条：${[...codes.entries()].map(([code, count]) => `${code}×${count}`).join(", ") || "无"}` : diagnosticIssues.slice(0, 8).map((diagnostic) => `${diagnostic.code}${diagnostic.blockId ? `@${diagnostic.blockId}` : ""}`).join("；"),
    { codes: Object.fromEntries([...codes.entries()].sort()), errors: errorDiagnostics.length, blocking: diagnosticIssues.slice(0, 20) },
  ));
  checks.push(makeCheck(
    "plan-fullwidth-unused-space",
    "全宽块未用高度诊断（full-width-unused-space）在阈值内",
    fullWidthUnused.length <= THRESHOLDS.fullWidthUnusedDiagnosticsMax ? "PASS" : "FAIL",
    fullWidthUnused.length === 0 ? "无 full-width-unused-space 诊断" : `${fullWidthUnused.length} 条：${fullWidthUnused.slice(0, 6).map((diagnostic) => `page ${diagnostic.page ?? "?"}${diagnostic.details ? JSON.stringify(diagnostic.details) : ""}`).join("；")}`,
    { count: fullWidthUnused.length, diagnostics: fullWidthUnused.slice(0, 20), threshold: THRESHOLDS.fullWidthUnusedDiagnosticsMax },
  ));

  // optional page target
  if (options.targetPages !== undefined) {
    checks.push(makeCheck("plan-target-pages", `页数 ≤ 目标 ${options.targetPages}`, plan.pages.length <= options.targetPages ? "PASS" : "FAIL", `实际 ${plan.pages.length} 页，目标 ≤${options.targetPages}`, { pageCount: plan.pages.length, targetPages: options.targetPages }));
  } else {
    checks.push(makeCheck("plan-target-pages", "页数目标", "UNVERIFIED", `未指定 --target-pages；当前 ${plan.pages.length} 页`, { pageCount: plan.pages.length }));
  }

  return checks;
}

// ---------------------------------------------------------------------------
// Raster full-width band probe
// ---------------------------------------------------------------------------

/**
 * Raster fallback for full-width detection: text-line spans miss full-width
 * tables/panels whose visible shading spans the content width but whose words do
 * not. The helper renders only the requested pages, so the cost is bounded by
 * the number of Plan full-width pages.
 */
function rasterFullWidthBands(pdfPath: string, pages: number[], geometry: PageGeometryDefaults, contentWidthPt: number): Map<number, { maxBandSpanPt: number; fullBand: boolean; error?: string }> {
  const result = new Map<number, { maxBandSpanPt: number; fullBand: boolean; error?: string }>();
  if (pages.length === 0) return result;
  const helperPath = join(currentOutDir, "tools/raster_bands.py");
  if (!existsSync(helperPath)) return result;
  const outcome = exec("python", [helperPath, pdfPath, join(currentOutDir, ".tmp-raster"), pages.join(","), String(geometry.marginLeftPt), String(contentWidthPt), "100"]);
  if (outcome.status !== 0) return result;
  try {
    const parsed = JSON.parse(outcome.stdout.trim()) as { page: number; maxBandSpanPt?: number; fullBand?: boolean; error?: string }[];
    for (const entry of parsed) result.set(entry.page, { maxBandSpanPt: entry.maxBandSpanPt ?? 0, fullBand: Boolean(entry.fullBand), error: entry.error });
  } catch {
    // Raster probe is an optional cross-check; text/image spans remain the
    // primary signal and the report says so via metrics.
  }
  return result;
}

// ---------------------------------------------------------------------------
// Comparison with a legacy baseline report (M2 page/whitespace regression)
// ---------------------------------------------------------------------------

interface BaselineReportShape {
  label?: string;
  pdf?: { pageCount?: number; avgBottomWhitespacePt?: number };
  checks?: { id?: string; metrics?: Record<string, unknown> }[];
}

/**
 * Compare the current target with an earlier verification report (for example
 * the legacy 59-page natural structured report). The check reports page delta,
 * average bottom-whitespace delta and unexplained-whitespace-page delta; FAIL
 * only when the new plan is worse on page count or unexplained whitespace,
 * UNVERIFIED when either side lacks the metric.
 */
function baselineComparisonCheck(metrics: PdfMetrics, baselinePath: string, currentChecks: CheckResult[]): CheckResult {
  const raw = JSON.parse(readFileSync(baselinePath, "utf8")) as BaselineReportShape;
  const baselinePages = raw.pdf?.pageCount;
  const baselineWhitespace = raw.pdf?.avgBottomWhitespacePt;
  const baselineUnexplainedCheck = raw.checks?.find((check) => check.id === "pdf-unexplained-whitespace");
  const baselineUnexplained = Array.isArray(baselineUnexplainedCheck?.metrics?.unexplainedPages)
    ? (baselineUnexplainedCheck?.metrics?.unexplainedPages as unknown[]).length
    : undefined;
  const currentUnexplainedCheck = currentChecks.find((check) => check.id === "pdf-unexplained-whitespace");
  const currentUnexplained = currentUnexplainedCheck?.verdict === "UNVERIFIED"
    ? undefined
    : Array.isArray(currentUnexplainedCheck?.metrics?.unexplainedPages)
      ? (currentUnexplainedCheck?.metrics?.unexplainedPages as unknown[]).length
      : undefined;
  if (baselinePages === undefined || baselineWhitespace === undefined) {
    return makeCheck("baseline-comparison", "与 legacy 基线比较（页数/页底未用/未解释空白）", "UNVERIFIED", `基线报告缺少页数/空白指标：${baselinePath}`, { baselinePath });
  }
  const pageDelta = metrics.pageCount - baselinePages;
  const whitespaceDelta = metrics.avgBottomWhitespacePt - baselineWhitespace;
  const unexplainedDelta = currentUnexplained === undefined || baselineUnexplained === undefined ? undefined : currentUnexplained - baselineUnexplained;
  const worse = pageDelta > 0 || (unexplainedDelta !== undefined && unexplainedDelta > 0);
  const verdict: Verdict = worse ? "FAIL" : unexplainedDelta === undefined ? "UNVERIFIED" : "PASS";
  return makeCheck(
    "baseline-comparison",
    "与 legacy 基线比较（页数/页底未用/未解释空白）",
    verdict,
    `baseline=${raw.label ?? baselinePath}：${baselinePages} 页 → 当前 ${metrics.pageCount} 页（${pageDelta >= 0 ? "+" : ""}${pageDelta}）；` +
      `平均页底未用 ${baselineWhitespace}pt → ${metrics.avgBottomWhitespacePt}pt（${whitespaceDelta >= 0 ? "+" : ""}${round(whitespaceDelta, 2)}）；` +
      `未解释空白页 ${baselineUnexplained ?? "?"} → ${currentUnexplained ?? "?"}`,
    { baselinePath, baselineLabel: raw.label ?? null, baselinePages, currentPages: metrics.pageCount, pageDelta, baselineWhitespacePt: baselineWhitespace, currentWhitespacePt: metrics.avgBottomWhitespacePt, whitespaceDeltaPt: round(whitespaceDelta, 2), baselineUnexplainedPages: baselineUnexplained ?? null, currentUnexplainedPages: currentUnexplained ?? null, unexplainedDelta },
  );
}

// ---------------------------------------------------------------------------
// Comparison with the WP1 fixture target plan
// ---------------------------------------------------------------------------

/**
 * Compare the backend plan with the WP1 fixture target plan (for example
 * `build/layout-natural-flow-plan.json`). A difference is not automatically a
 * defect: a WP2 plan can be composed from a real LaTeX measurement pass while
 * the WP1 dump uses mock measurements, which legitimately changes page count.
 * The check lets the acceptance report distinguish "plan/PDF self-consistent"
 * from "matches the fixture planning target".
 */
function comparePlanChecks(planBundle: PlanBundle, targetBundle: PlanBundle, targetPath: string): CheckResult[] {
  const plan = planBundle.plan;
  const target = targetBundle.plan;
  const planPages = new Map(plan.placements.map((placement) => [placement.blockId, placement.page]));
  const targetPages = new Map(target.placements.map((placement) => [placement.blockId, placement.page]));
  const blockDiffs: { blockId: string; planPage: number | null; targetPage: number | null }[] = [];
  for (const blockId of new Set([...planPages.keys(), ...targetPages.keys()])) {
    const left = planPages.get(blockId) ?? null;
    const right = targetPages.get(blockId) ?? null;
    if (left !== right) blockDiffs.push({ blockId, planPage: left, targetPage: right });
  }
  const diagnosticsOf = (value: PagePlanModel): Record<string, number> => {
    const codes: Record<string, number> = {};
    for (const diagnostic of value.diagnostics) codes[diagnostic.code] = (codes[diagnostic.code] ?? 0) + 1;
    return codes;
  };
  const planDiagnostics = diagnosticsOf(plan);
  const targetDiagnostics = diagnosticsOf(target);
  const diagnosticsDiff = [...new Set([...Object.keys(planDiagnostics), ...Object.keys(targetDiagnostics)])]
    .filter((code) => (planDiagnostics[code] ?? 0) !== (targetDiagnostics[code] ?? 0))
    .map((code) => `${code}: ${planDiagnostics[code] ?? 0} vs ${targetDiagnostics[code] ?? 0}`);
  const pageDelta = plan.pages.length - target.pages.length;
  const aligned = pageDelta === 0 && blockDiffs.length === 0;
  const measurementHint = planBundle.measurementMode
    ? `本计划 measurementMode=${planBundle.measurementMode}（目标 dump 通常为 mock）`
    : "未记录 measurementMode";
  return [makeCheck(
    "target-plan-alignment",
    "与目标计划（WP1 fixture dump）的页数/block 页码一致",
    aligned ? "PASS" : "FAIL",
    aligned
      ? `与目标计划一致：${plan.pages.length} 页 / ${plan.placements.length} placements`
      : `目标计划 ${target.pages.length} 页 / 本计划 ${plan.pages.length} 页（差 ${pageDelta}）；block 页码不同 ${blockDiffs.length} 个；diagnostics 差异：${diagnosticsDiff.join("；") || "无"}；${measurementHint}`,
    {
      targetPath,
      planPageCount: plan.pages.length,
      targetPageCount: target.pages.length,
      pageDelta,
      blockPageDiffs: blockDiffs.slice(0, 40),
      blockPageDiffCount: blockDiffs.length,
      planDiagnostics,
      targetDiagnostics,
      planUsedHeightPt: plan.stats.usedHeightPt,
      targetUsedHeightPt: target.stats.usedHeightPt,
      measurementMode: planBundle.measurementMode ?? null,
    },
  )];
}

// ---------------------------------------------------------------------------
// Plan <-> PDF consistency
// ---------------------------------------------------------------------------

function consistencyChecks(planBundle: PlanBundle, metrics: PdfMetrics, planResults: CheckResult[]): CheckResult[] {
  const context = buildPlanContext(planBundle);
  const plan = context.plan;
  const checks: CheckResult[] = [];

  // Exact band geometry is intentionally soft: WP2 renders inline full bands with
  // balanced multicols above them, so the PDF band top may sit higher than the
  // plan frame y. Hard criteria are page count, block->page, full-frame
  // ownership, keep, chapter starts and zero overfull/blank.
  const fullPlacementCount = plan.placements.filter((placement) => plan.pages[placement.page - 1]?.[placement.frame]?.kind === "full").length;
  checks.push(makeCheck(
    "consistency-exact-geometry",
    "Plan↔PDF 精确几何（band y / frame 像素对齐）",
    "UNVERIFIED",
    fullPlacementCount === 0
      ? "无全宽 placement；无需比对 band y"
      : `本轮不承诺像素级几何：WP2 inline band 上方使用平衡 multicols，PDF band y 可能高于 plan startYPt；硬判据为页数/block 页码/full-frame 归属/keep/chapter/0 Overfull。M2 固定高度分栏宏后再校验 y（阈值待定）。`,
    { fullPlacements: fullPlacementCount, compared: false, rationale: "inline-band-multicols-balance", m2Action: "fixed-height column macros then |pdfBandTop - frame.yPt| <= tolerance" },
  ));

  const pageOffset = planBundle.pdfPageOffset ?? 0;
  const expectedPdfPages = plan.pages.length + pageOffset;
  checks.push(makeCheck(
    "consistency-page-count",
    "PagePlan 页数 = PDF 页数（含 fixture 声明的 plan 外前置页）",
    Math.abs(expectedPdfPages - metrics.pageCount) <= THRESHOLDS.pageDeltaMax ? "PASS" : "FAIL",
    `Plan ${plan.pages.length} 页${pageOffset > 0 ? ` + 前置页 ${pageOffset}` : ""} / PDF ${metrics.pageCount} 页`,
    { planPageCount: plan.pages.length, pdfPageOffset: pageOffset, expectedPdfPages, pdfPageCount: metrics.pageCount, fixturePageMapping: planBundle.pdfPageOffset !== undefined },
  ));

  if (context.document) {
    const mapping = blockPageMap(metrics, context.document);
    const mismatches: { blockId: string; planPage: number; expectedPdfPage: number; pdfPage: number }[] = [];
    let compared = 0;
    let matched = 0;
    for (const placement of plan.placements) {
      const pdfPage = mapping.map.get(placement.blockId);
      if (pdfPage === undefined) continue;
      compared += 1;
      const expectedPdfPage = placement.page + pageOffset;
      if (pdfPage === expectedPdfPage) matched += 1;
      else mismatches.push({ blockId: placement.blockId, planPage: placement.page, expectedPdfPage, pdfPage });
    }
    const rate = compared === 0 ? 0 : matched / compared;
    checks.push(makeCheck(
      "consistency-block-pages",
      `Plan block 页码与 PDF 文本定位一致（≥${Math.round(THRESHOLDS.blockPageMatchRateMin * 100)}%）`,
      compared > 0 && rate >= THRESHOLDS.blockPageMatchRateMin && mismatches.length === 0 ? "PASS" : compared === 0 ? "UNVERIFIED" : "FAIL",
      compared === 0
        ? "无可定位文本 block（或 PDF 无文本层）"
        : `${matched}/${compared}（${Math.round(rate * 100)}%）一致；无法定位 ${mapping.missing.length}，重复文本 token ${mapping.duplicates.size}；不一致 ${mismatches.length}`,
      { compared, matched, rate: round(rate, 4), mismatches: mismatches.slice(0, 20), missing: mapping.missing.slice(0, 20), duplicateTokens: mapping.duplicates.size },
    ));

    // full-width pages: plan full frames vs PDF full-width bands (offset-aware)
    const planFullPages = plan.pages.map((frames, index) => frames.some((frame) => frame.kind === "full") ? index + 1 : null).filter((page): page is number => page !== null);
    const pdfFullPages = planFullPages.map((page) => page + pageOffset);
    const columnWidth = (metrics.contentWidthPt - 21) / 2;
    const rasterBands = rasterFullWidthBands(metrics.pdfPath, pdfFullPages, metrics.geometry, metrics.contentWidthPt);
    const pageSpans = planFullPages.map((page) => {
      const pdfPage = page + pageOffset;
      const pageData = metrics.pages[pdfPage - 1];
      const textSpan = pageData ? Math.max(0, ...pageData.lines.map((line) => line.x1 - line.x0)) : 0;
      const imageSpan = pageData ? Math.max(0, ...pageData.imageRects.map((rect) => rect.x1 - rect.x0)) : 0;
      const raster = rasterBands.get(pdfPage);
      const maxSpan = Math.max(textSpan, imageSpan, raster?.maxBandSpanPt ?? 0);
      const fullBandDetected = Boolean(raster?.fullBand) || maxSpan >= THRESHOLDS.fullWidthBandRatio * metrics.contentWidthPt;
      return {
        page,
        pdfPage,
        maxSpanPt: round(maxSpan),
        textOrImageSpanPt: round(Math.max(textSpan, imageSpan)),
        rasterSpanPt: raster?.maxBandSpanPt ?? null,
        fullBandDetected,
        columnWidthOnly: !fullBandDetected && maxSpan <= columnWidth + 10,
      };
    });
    const missingBand = pageSpans.filter((entry) => !entry.fullBandDetected).map((entry) => entry.page);
    const found = planFullPages.filter((page) => !missingBand.includes(page));
    const extraBand = metrics.fullWidthBandPages.filter((page) => !pdfFullPages.includes(page));
    const recall = planFullPages.length === 0 ? 1 : found.length / planFullPages.length;
    const columnWidthPages = pageSpans.filter((entry) => entry.columnWidthOnly).map((entry) => entry.page);
    checks.push(makeCheck(
      "consistency-fullwidth",
      "全宽 block 的页在 PDF 中有全宽带（文本/图片跨度或栅格墨迹带）",
      missingBand.length === 0 ? "PASS" : "FAIL",
      planFullPages.length === 0
        ? "PagePlan 无全宽页"
        : `全宽页 ${planFullPages.length}；PDF 检出 ${found.length}/${planFullPages.length}（recall ${Math.round(recall * 100)}%）` +
          (missingBand.length > 0 ? `；缺失页 ${missingBand.join(",")}（跨度 ${pageSpans.filter((entry) => missingBand.includes(entry.page)).map((entry) => `${entry.page}:${entry.maxSpanPt}pt`).join(", ")}）` : "") +
          (columnWidthPages.length > 0 ? `；疑似按列宽渲染 ${columnWidthPages.join(",")}` : ""),
      { planFullPages, pdfPageOffset: pageOffset, pdfFullWidthPages: metrics.fullWidthBandPages, missingBand, extraBand, recall: round(recall, 3), pageSpans, columnWidthOnlyPages: columnWidthPages, columnWidthPt: round(columnWidth) },
    ));
  } else {
    checks.push(makeCheck("consistency-block-pages", "Plan block 页码与 PDF 文本定位一致", "UNVERIFIED", "未提供 fixture/document JSON"));
    checks.push(makeCheck("consistency-fullwidth", "全宽 block 的页在 PDF 中有全宽带", "UNVERIFIED", "未提供 fixture/document JSON"));
  }

  // Diagnostics split reporting: plan checks failures vs PDF checks failures are
  // already separate; consistency only re-checks counts above.
  checks.push(makeCheck(
    "consistency-summary",
    "Plan/PDF 校验结论汇总",
    overallVerdict([...planResults, ...checks.filter((check) => check.id.startsWith("consistency-"))]) === "FAIL" ? "FAIL" : "PASS",
    `Plan ${planResults.filter((check) => check.verdict === "FAIL").length} FAIL / PDF+一致性 ${checks.filter((check) => check.verdict === "FAIL").length} FAIL`,
  ));
  return checks;
}

// ---------------------------------------------------------------------------
// Preview <-> Plan consistency
// ---------------------------------------------------------------------------

function previewChecks(planBundle: PlanBundle, previewPlanPath: string | undefined): CheckResult[] {
  if (!previewPlanPath || !existsSync(previewPlanPath)) {
    return [makeCheck("preview-consistency", "预览 PagePlan 与后端 PagePlan 分页一致", "UNVERIFIED", "未找到预览侧 PagePlan 导出（WP4 接入前不伪造）")];
  }
  try {
    const previewRaw = JSON.parse(readFileSync(previewPlanPath, "utf8")) as Record<string, unknown>;
    const meta = isRecord(previewRaw.meta) ? (previewRaw.meta as Record<string, unknown>) : null;
    const metaUnverified = Boolean(meta && String(meta.status ?? "").toUpperCase() === "UNVERIFIED");
    const chapterScope = meta ? meta.documentScope === "chapter-preview" && typeof meta.sectionId === "string" : false;
    if (metaUnverified && !chapterScope) {
      const source = String(meta?.source ?? "unknown");
      return [makeCheck(
        "preview-consistency",
        "预览 PagePlan 与后端 PagePlan 分页一致",
        "UNVERIFIED",
        `预览导出自身标注 UNVERIFIED（source=${source}）；不伪造比对结论`,
        { previewPlanPath, meta },
      )];
    }
    const previewWrapped = isRecord(previewRaw.plan) ? (previewRaw.plan as Record<string, unknown>) : previewRaw;
    const previewPlan = previewWrapped as unknown as PagePlanModel;
    if (!Array.isArray(previewPlan.pages) || !Array.isArray(previewPlan.placements)) {
      return [makeCheck("preview-consistency", "预览 PagePlan 与后端 PagePlan 分页一致", "FAIL", "预览 plan 结构无效")];
    }
    const checks: CheckResult[] = [];
    if (metaUnverified) {
      checks.push(makeCheck(
        "preview-meta-status",
        "预览 PagePlan 自身状态标注",
        "UNVERIFIED",
        `预览导出自身标注 UNVERIFIED（source=${String(meta?.source ?? "unknown")}, documentScope=${String(meta?.documentScope ?? "document")}）；结构比对仍执行，最终结论保持 UNVERIFIED`,
        { previewPlanPath, meta },
      ));
    }
    if (chapterScope) {
      // App content preview consumes a chapter slice of the project plan: pages
      // are renumbered to 1..n and placements must match the project-plan
      // section order/page delta. Compare against the backend plan's slice.
      const sectionId = String(meta?.sectionId ?? "");
      const projectSection = planBundle.plan.placements.filter((placement) => placement.sectionId === sectionId).sort((left, right) => left.order - right.order);
      const slicePlacements = [...previewPlan.placements].sort((left, right) => left.order - right.order);
      if (projectSection.length === 0) {
        checks.push(makeCheck("preview-consistency", "预览章节切片与后端计划一致", "UNVERIFIED", `后端 plan 中找不到 section ${sectionId}`, { previewPlanPath, sectionId }));
      } else {
        const pageBase = Math.min(...projectSection.map((placement) => placement.page));
        const mismatches: string[] = [];
        if (slicePlacements.length !== projectSection.length) mismatches.push(`placement 数 ${slicePlacements.length} != ${projectSection.length}`);
        const limit = Math.min(slicePlacements.length, projectSection.length);
        for (let index = 0; index < limit; index += 1) {
          const expected = projectSection[index];
          const actual = slicePlacements[index];
          if (actual.blockId !== expected.blockId) mismatches.push(`#${index} blockId ${actual.blockId} != ${expected.blockId}`);
          const expectedPage = expected.page - pageBase + 1;
          if (actual.page !== expectedPage) mismatches.push(`${actual.blockId} page ${actual.page} != ${expectedPage}`);
          const expectedFrameKind = planBundle.plan.pages[expected.page - 1]?.[expected.frame]?.kind;
          const actualFrameKind = previewPlan.pages[actual.page - 1]?.[actual.frame]?.kind;
          if (expectedFrameKind !== actualFrameKind) mismatches.push(`${actual.blockId} frame ${actualFrameKind} != ${expectedFrameKind}`);
          if (Math.abs(actual.startYPt - expected.startYPt) > THRESHOLDS.placementTolerancePt || Math.abs(actual.endYPt - expected.endYPt) > THRESHOLDS.placementTolerancePt) {
            mismatches.push(`${actual.blockId} 坐标 [${round(actual.startYPt)}-${round(actual.endYPt)}] != [${round(expected.startYPt)}-${round(expected.endYPt)}]`);
          }
        }
        const expectedPageCount = Math.max(...projectSection.map((placement) => placement.page)) - pageBase + 1;
        if (previewPlan.pages.length !== expectedPageCount) mismatches.push(`page 数 ${previewPlan.pages.length} != ${expectedPageCount}`);
        checks.push(makeCheck(
          "preview-consistency",
          "预览章节切片与后端计划一致（block 顺序/页码重编号/frame 类别）",
          mismatches.length === 0 ? "PASS" : "FAIL",
          mismatches.length === 0
            ? `section ${sectionId}：${slicePlacements.length} placements、${previewPlan.pages.length} 页，顺序/页号/frame 与项目 plan 切片一致（页号按章节重编号）`
            : `section ${sectionId} 切片差异 ${mismatches.length}：${mismatches.slice(0, 8).join("；")}`,
          { previewPlanPath, sectionId, projectPlacements: projectSection.length, slicePlacements: slicePlacements.length, previewPageCount: previewPlan.pages.length, expectedPageCount, mismatches: mismatches.slice(0, 20) },
        ));
        // Slice stats must be rescoped to the slice: a one-page slice cannot
        // inherit project-level forcedPageBreaks when its diagnostics are empty.
        const sliceStats = previewPlan.stats;
        const statsProblems: string[] = [];
        if (sliceStats.pageCount !== previewPlan.pages.length) statsProblems.push(`stats.pageCount=${sliceStats.pageCount} != pages=${previewPlan.pages.length}`);
        if (sliceStats.usedHeightPt <= 0) statsProblems.push("stats.usedHeightPt 非正");
        const sliceBreakCount = previewPlan.diagnostics.filter((diagnostic) => diagnostic.code === "explicit-page-break" || diagnostic.code === "chapter-start").length;
        if (sliceStats.forcedPageBreaks !== sliceBreakCount) statsProblems.push(`stats.forcedPageBreaks=${sliceStats.forcedPageBreaks} 但切片 diagnostics 计数=${sliceBreakCount}（sliced stats 未重算）`);
        checks.push(makeCheck(
          "preview-chapter-slice-stats",
          "预览章节切片的 stats 与切片 scope 一致",
          statsProblems.length === 0 ? "PASS" : "FAIL",
          statsProblems.length === 0 ? `pageCount=${sliceStats.pageCount}, used=${sliceStats.usedHeightPt}, forcedPageBreaks=${sliceStats.forcedPageBreaks}` : statsProblems.join("；"),
          { previewPlanPath, sliceStats, diagnostics: previewPlan.diagnostics.length },
        ));
      }
      return checks;
    }
    // A plan exported for a different document cannot be compared; report the
    // mismatch explicitly instead of comparing unrelated block ids.
    const backendBlocks = new Set(planBundle.plan.placements.map((placement) => placement.blockId));
    const previewBlocks = new Set(previewPlan.placements.map((placement) => placement.blockId));
    const sharedBlocks = [...backendBlocks].filter((id) => previewBlocks.has(id)).length;
    if (backendBlocks.size > 0 && sharedBlocks === 0) {
      checks.push(makeCheck(
        "preview-consistency",
        "预览 PagePlan 与后端 PagePlan 分页一致",
        "UNVERIFIED",
        `预览 plan 与后端 plan 不是同一文档（共享 block 0/${backendBlocks.size}），无法比对`,
        { previewPlanPath, backendBlockCount: backendBlocks.size, previewBlockCount: previewBlocks.size, sharedBlocks },
      ));
      return checks;
    }
    const mainMap = new Map(planBundle.plan.placements.map((placement) => [placement.blockId, placement.page]));
    const previewMap = new Map(previewPlan.placements.map((placement) => [placement.blockId, placement.page]));
    const differences: string[] = [];
    for (const [blockId, page] of mainMap) {
      if (previewMap.get(blockId) !== page) differences.push(`${blockId}: ${page}→${previewMap.get(blockId) ?? "missing"}`);
    }
    const pageCountOk = previewPlan.pages.length === planBundle.plan.pages.length;
    checks.push(makeCheck(
      "preview-consistency",
      "预览 PagePlan 与后端 PagePlan 分页一致",
      pageCountOk && differences.length === 0 ? "PASS" : "FAIL",
      `预览 ${previewPlan.pages.length} 页 / 后端 ${planBundle.plan.pages.length} 页；block 页码差异 ${differences.length}`,
      { previewPageCount: previewPlan.pages.length, backendPageCount: planBundle.plan.pages.length, differences: differences.slice(0, 20), previewPlanPath },
    ));
    return checks;
  } catch (error) {
    return [makeCheck("preview-consistency", "预览 PagePlan 与后端 PagePlan 分页一致", "FAIL", `预览 plan 读取失败：${error instanceof Error ? error.message : String(error)}`)];
  }
}

// ---------------------------------------------------------------------------
// Self-test: synthetic plans with known defects
// ---------------------------------------------------------------------------

function defaultTemplateJson(): Record<string, unknown> {
  return {
    page: {
      widthPt: 595.28,
      heightPt: 841.89,
      marginPt: { topPt: 54, rightPt: 54, bottomPt: 54, leftPt: 54 },
      columns: 2,
      gutterPt: 21,
    },
    policies: { fullWidthPlacement: "next-page-top", chapterStartsNewPage: true, keepHeadingWithNext: true },
  };
}

function makeFrame(page: number, column: number, kind: "column" | "full"): PlanFrameModel {
  const contentLeft = 54;
  const contentTop = 54;
  const contentWidth = 487.28;
  const contentHeight = 733.89;
  const columnWidth = (contentWidth - 21) / 2;
  if (kind === "full") {
    return { id: `${page}/full-${column}`, page, column: -1, kind, xPt: contentLeft, yPt: contentTop, widthPt: contentWidth, heightPt: contentHeight };
  }
  return { id: `${page}/column-${column}`, page, column, kind, xPt: contentLeft + column * (columnWidth + 21), yPt: contentTop, widthPt: columnWidth, heightPt: contentHeight };
}

function makePlacement(blockId: string, kind: string, sectionId: string, page: number, frame: number, frameId: string, order: number, startY: number, endY: number): PlanPlacementModel {
  return { blockId, kind, sectionId, page, frame, frameId, order, startYPt: startY, endYPt: endY, split: false };
}

function makeStats(plan: PagePlanModel): PlanStatsModel {
  const used = plan.placements.reduce((sum, placement) => sum + (placement.endYPt - placement.startYPt), 0);
  return {
    pageCount: plan.pages.length,
    columnCount: 2,
    contentWidthPt: 487.28,
    contentHeightPt: 733.89,
    usedHeightPt: used,
    unusedHeightPt: plan.pages.length * 2 * 733.89 - used,
    fullWidthPlacements: plan.placements.filter((placement) => plan.pages[placement.page - 1][placement.frame]?.kind === "full").length,
    forcedPageBreaks: plan.diagnostics.filter((diagnostic) => diagnostic.code === "explicit-page-break").length,
    movedFullWidthBlocks: plan.diagnostics.filter((diagnostic) => diagnostic.code === "full-width-moved").length,
  };
}

function validPlanFixture(): PagePlanModel {
  const frames1 = [makeFrame(1, 0, "column"), makeFrame(1, 1, "column")];
  const frames2 = [makeFrame(2, 0, "column"), makeFrame(2, 1, "column")];
  const placements: PlanPlacementModel[] = [
    makePlacement("h1", "heading", "s1", 1, 0, frames1[0].id, 1, 0, 20),
    makePlacement("p1", "paragraph", "s1", 1, 0, frames1[0].id, 2, 20, 120),
    makePlacement("p2", "paragraph", "s1", 1, 1, frames1[1].id, 3, 0, 100),
    makePlacement("h2", "heading", "s1", 1, 1, frames1[1].id, 4, 100, 120),
    makePlacement("p3", "paragraph", "s1", 1, 1, frames1[1].id, 5, 120, 220),
    makePlacement("p4", "paragraph", "s1", 2, 0, frames2[0].id, 6, 0, 100),
  ];
  const plan: PagePlanModel = { pages: [frames1, frames2], placements, diagnostics: [], stats: { pageCount: 0, columnCount: 0, contentWidthPt: 0, contentHeightPt: 0, usedHeightPt: 0, unusedHeightPt: 0, fullWidthPlacements: 0, forcedPageBreaks: 0, movedFullWidthBlocks: 0 } };
  plan.stats = makeStats(plan);
  return plan;
}

function validDocumentFixture(extraBlock?: DocBlockModel, omitBlock?: string): DocumentModel {
  const blocks: DocBlockModel[] = [
    { id: "h1", kind: "heading", span: "column", keep: "auto", token: null },
    { id: "p1", kind: "paragraph", span: "column", keep: "auto", token: "测试段落一" },
    { id: "p2", kind: "paragraph", span: "column", keep: "auto", token: "测试段落二" },
    { id: "h2", kind: "heading", span: "column", keep: "auto", token: null },
    { id: "p3", kind: "paragraph", span: "column", keep: "auto", token: "测试段落三" },
    { id: "p4", kind: "paragraph", span: "column", keep: "auto", token: "测试段落四" },
  ];
  if (extraBlock) blocks.push(extraBlock);
  const filtered = omitBlock ? blocks.filter((block) => block.id !== omitBlock) : blocks;
  return { sections: [{ id: "s1", kind: "chapter", title: "自检章节", blocks: filtered }], source: "self-test" };
}

/** Convert a synthetic plan from frame-relative to page-absolute coordinates. */
function absolutizePlan(plan: PagePlanModel): PagePlanModel {
  for (const placement of plan.placements) {
    const frame = plan.pages[placement.page - 1]?.[placement.frame];
    if (!frame) continue;
    placement.startYPt += frame.yPt;
    placement.endYPt += frame.yPt;
  }
  return plan;
}

function selfTest(): { checks: CheckResult[]; exitCode: number } {
  const checks: CheckResult[] = [];
  const cases: { id: string; label: string; plan: PagePlanModel; document: DocumentModel; expectFail: string[] }[] = [];
  const validPlan = validPlanFixture();
  cases.push({ id: "valid-plan", label: "合法计划通过", plan: validPlan, document: validDocumentFixture(), expectFail: [] });

  const blankPlan = validPlanFixture();
  blankPlan.pages.push([makeFrame(3, 0, "column"), makeFrame(3, 1, "column")]);
  blankPlan.stats = makeStats(blankPlan);
  cases.push({ id: "blank-page", label: "空白页被检出", plan: blankPlan, document: validDocumentFixture(), expectFail: ["plan-blank-pages"] });

  const fullWidthPlan = validPlanFixture();
  const fullBlock: DocBlockModel = { id: "full1", kind: "table", span: "full", keep: "auto", token: "全宽表格" };
  const columnFrameOnSecondPage = fullWidthPlan.pages[1][1];
  fullWidthPlan.placements.push(makePlacement("full1", "table", "s1", 2, 1, columnFrameOnSecondPage.id, 7, 0, 60));
  fullWidthPlan.stats = makeStats(fullWidthPlan);
  cases.push({ id: "fullwidth-in-column", label: "全宽 block 落列 frame 被检出", plan: fullWidthPlan, document: validDocumentFixture(fullBlock), expectFail: ["plan-fullwidth-frames"] });

  const keepPlan = validPlanFixture();
  keepPlan.placements.find((placement) => placement.blockId === "p1")!.page = 2;
  keepPlan.placements.find((placement) => placement.blockId === "p1")!.frame = 0;
  keepPlan.placements.find((placement) => placement.blockId === "p1")!.frameId = keepPlan.pages[1][0].id;
  keepPlan.placements.find((placement) => placement.blockId === "p1")!.startYPt = 100;
  keepPlan.placements.find((placement) => placement.blockId === "p1")!.endYPt = 200;
  keepPlan.placements.find((placement) => placement.blockId === "p4")!.page = 1;
  keepPlan.placements.find((placement) => placement.blockId === "p4")!.frame = 1;
  keepPlan.placements.find((placement) => placement.blockId === "p4")!.frameId = keepPlan.pages[0][1].id;
  keepPlan.placements.find((placement) => placement.blockId === "p4")!.startYPt = 220;
  keepPlan.placements.find((placement) => placement.blockId === "p4")!.endYPt = 320;
  keepPlan.stats = makeStats(keepPlan);
  cases.push({ id: "keep-split", label: "heading keep 拆页被检出", plan: keepPlan, document: validDocumentFixture(), expectFail: ["plan-keep"] });

  const overflowPlan = validPlanFixture();
  const last = overflowPlan.placements[overflowPlan.placements.length - 1];
  last.endYPt = last.startYPt + 740;
  overflowPlan.stats = makeStats(overflowPlan);
  cases.push({ id: "block-overflow", label: "block 超出 frame 被检出", plan: overflowPlan, document: validDocumentFixture(), expectFail: ["plan-flow"] });

  const statsPlan = validPlanFixture();
  statsPlan.stats.usedHeightPt += 50;
  cases.push({ id: "stats-mismatch", label: "stats 不一致被检出", plan: statsPlan, document: validDocumentFixture(), expectFail: ["plan-stats"] });

  const overlapPlan = validPlanFixture();
  const overFrame = makeFrame(1, 1, "column");
  overFrame.xPt = 250;
  overlapPlan.pages[0][1] = overFrame;
  for (const placement of overlapPlan.placements) if (placement.frameId === "1/column-1") placement.frameId = overFrame.id;
  overlapPlan.stats = makeStats(overlapPlan);
  cases.push({ id: "frame-overlap", label: "frame 重叠被检出", plan: overlapPlan, document: validDocumentFixture(), expectFail: ["plan-frame-overlap", "plan-frame-grid"] });

  const coveragePlan = validPlanFixture();
  cases.push({ id: "coverage-missing", label: "未放置 block 被检出", plan: coveragePlan, document: validDocumentFixture({ id: "extra", kind: "paragraph", span: "column", keep: "auto", token: "额外段落" }), expectFail: ["plan-block-coverage"] });

  const orderPlan = validPlanFixture();
  orderPlan.placements[0].order = 2;
  orderPlan.placements[1].order = 1;
  cases.push({ id: "order-mismatch", label: "顺序错乱被检出", plan: orderPlan, document: validDocumentFixture(), expectFail: ["plan-order"] });

  let harnessFailures = 0;
  for (const testCase of cases) {
    const plan = absolutizePlan(testCase.plan);
    const bundle: PlanBundle = { plan, template: { geometry: { ...A4 }, policies: { ...DEFAULT_POLICIES }, source: "self-test" }, document: testCase.document, source: "self-test" };
    const caseChecks = planChecks(bundle, {});
    const failedIds = caseChecks.filter((check) => check.verdict === "FAIL").map((check) => check.id);
    const missed = testCase.expectFail.filter((id) => !failedIds.includes(id));
    const unexpected = failedIds.filter((id) => !testCase.expectFail.includes(id));
    const ok = missed.length === 0 && unexpected.length === 0;
    if (!ok) harnessFailures += 1;
    checks.push(makeCheck(
      `self-${testCase.id}`,
      testCase.label,
      ok ? "PASS" : "FAIL",
      ok ? `预期失败项命中（${testCase.expectFail.join(", ") || "无"}）` : `未命中预期 ${missed.join(",") || "无"}；意外失败 ${unexpected.join(",") || "无"}`,
      { expectedFail: testCase.expectFail, failed: failedIds },
    ));
  }
  return { checks, exitCode: harnessFailures === 0 ? 0 : 1 };
}

// ---------------------------------------------------------------------------
// Baseline specs
// ---------------------------------------------------------------------------

interface BaselineSpec {
  label: string;
  pdf: string;
  plan?: string;
  template?: string;
  fixture?: string;
  project?: string;
  log?: string;
  previewPlan?: string;
  comparePlan?: string;
  note: string;
  privateLocal: boolean;
  optional?: boolean;
}

function firstExisting(paths: string[]): string | undefined {
  return paths.find((path) => existsSync(path));
}

function m1Spec(): BaselineSpec | null {
  const pdf = firstExisting([join(M1_DIR, "main.pdf")]);
  const plan = firstExisting([join(M1_DIR, "page-plan.json"), join(M1_DIR, "plan.json"), join(M1_DIR, "pageplan.json")]);
  if (!pdf || !plan) return null;
  return {
    label: "m1-fixture",
    pdf,
    plan,
    template: firstExisting([join(M1_DIR, "template.json")]),
    fixture: firstExisting([join(M1_DIR, "fixture.json"), join(M1_DIR, "document.json")]),
    log: firstExisting([join(M1_DIR, "main.log"), join(M1_DIR, "compile.log")]),
    previewPlan: firstExisting([PREVIEW_PLAN]),
    note: "M1 自然语义 fixture（WP1 Composer + WP2 LaTeX 后端）",
    privateLocal: false,
  };
}

function baselineSpecs(includeVariants: boolean): BaselineSpec[] {
  const specs: BaselineSpec[] = [];
  const m1 = m1Spec();
  if (m1) specs.push(m1);
  const structuredBase = "build/private-reference/structured";
  const natural: BaselineSpec = {
    label: "natural-structured-baseline-59p",
    pdf: join(ROOT, structuredBase, "compiled/main.pdf"),
    project: join(ROOT, structuredBase, "reference-structured-project.json"),
    log: join(ROOT, structuredBase, "compiled/main.log"),
    note: "自然结构化项目基线（本机私有参考复刻，59 页；内容不进入仓库）",
    privateLocal: true,
  };
  if (existsSync(natural.pdf)) specs.push(natural);
  const publicSample: BaselineSpec = {
    label: "public-comprehensive-sample",
    pdf: join(ROOT, "docs/samples/comprehensive-storm-isle.pdf"),
    project: join(ROOT, "samples/comprehensive-boundary-test.dndproj"),
    log: firstExisting([join(ROOT, "build/comprehensive-test-project/main.log")]),
    note: "仓库内置原创综合样例（committed PDF + .dndproj，可公开复现；日志为当前构建）",
    privateLocal: false,
  };
  if (existsSync(publicSample.pdf)) specs.push(publicSample);
  if (includeVariants) {
    const variants = [
      { label: "structured-variant-all-column", pdf: `${structuredBase}/all-column-out/main.pdf`, project: `${structuredBase}/all-column.json`, log: `${structuredBase}/all-column-out/main.log`, note: "实验变体：全宽块转列宽（52 页但 Overfull）" },
      { label: "structured-variant-images-column", pdf: `${structuredBase}/images-column-out/main.pdf`, project: `${structuredBase}/images-column.json`, log: `${structuredBase}/images-column-out/main.log`, note: "实验变体：图片转列宽（57 页）" },
      { label: "structured-variant-no-breaks", pdf: `${structuredBase}/no-breaks-out/main.pdf`, project: `${structuredBase}/no-breaks.json`, log: `${structuredBase}/no-breaks-out/main.log`, note: "实验变体：移除 pageBreak（59 页）" },
    ];
    for (const variant of variants) {
      if (!existsSync(join(ROOT, variant.pdf))) continue;
      specs.push({ label: variant.label, pdf: join(ROOT, variant.pdf), project: existsSync(join(ROOT, variant.project)) ? join(ROOT, variant.project) : undefined, log: existsSync(join(ROOT, variant.log)) ? join(ROOT, variant.log) : undefined, note: variant.note, privateLocal: true, optional: true });
    }
  }
  return specs;
}

// ---------------------------------------------------------------------------
// Report building
// ---------------------------------------------------------------------------

interface Report {
  label: string;
  generatedAt: string;
  note: string;
  privateLocal: boolean;
  inputs: Record<string, string | undefined>;
  checks: CheckResult[];
  overall: Verdict;
  notes: string[];
  pdf?: { pageCount: number; pageWidthPt: number; pageHeightPt: number; blankPages: number[]; nearBlankPages: number[]; avgBottomWhitespacePt: number; avgBottomWhitespaceRatio: number; underfilledPages: { page: number; ratio: number }[]; fullWidthBandPages: number[]; imagePages: number[]; pageOverflowPages: number[]; marginOverflowPages: number[]; log?: PdfMetrics["log"] };
  plan?: { pageCount: number; placementCount: number; fullWidthPlacements: number; movedFullWidthBlocks: number; fullWidthUnusedSpace: number; diagnostics: Record<string, number>; stats: PlanStatsModel };
  preview: boolean;
}

function buildReport(label: string, note: string, privateLocal: boolean, inputs: Record<string, string | undefined>): Report {
  return { label, generatedAt: new Date().toISOString(), note, privateLocal, inputs, checks: [], overall: "UNVERIFIED", notes: [], preview: false };
}

async function runPlanOnly(spec: BaselineSpec, options: Options): Promise<Report> {
  const report = buildReport(spec.label, spec.note, spec.privateLocal, { plan: spec.plan, template: spec.template, fixture: spec.fixture, project: spec.project, previewPlan: options.previewPlan ?? spec.previewPlan });
  if (!spec.plan || !existsSync(spec.plan)) throw new Error(`--plan-only 需要 --plan：${spec.plan ?? "(missing)"}`);
  const document = await loadDocumentForTarget(spec.fixture, spec.project);
  const bundle = readPlanBundle(spec.plan, spec.template, spec.fixture ?? spec.project);
  bundle.document = document ?? bundle.document;
  attachDensityPlan(bundle, options.densityPlan);
  const checks = planChecks(bundle, { targetPages: options.targetPages });
  const preview = previewChecks(bundle, options.previewPlan ?? spec.previewPlan);
  checks.push(...preview);
  report.plan = summarizePlan(bundle);
  report.preview = preview.some((check) => check.verdict !== "UNVERIFIED");
  report.checks = checks;
  report.overall = overallVerdict(checks);
  return report;
}

function summarizePdf(metrics: PdfMetrics): Report["pdf"] {
  return {
    pageCount: metrics.pageCount,
    pageWidthPt: metrics.pageWidthPt,
    pageHeightPt: metrics.pageHeightPt,
    blankPages: metrics.blankPages,
    nearBlankPages: metrics.nearBlankPages,
    avgBottomWhitespacePt: metrics.avgBottomWhitespacePt,
    avgBottomWhitespaceRatio: metrics.avgBottomWhitespaceRatio,
    underfilledPages: metrics.underfilledPages,
    fullWidthBandPages: metrics.fullWidthBandPages,
    imagePages: metrics.imagePages,
    pageOverflowPages: metrics.pageOverflowPages,
    marginOverflowPages: metrics.marginOverflowPages,
    log: metrics.log,
  };
}

function summarizePlan(bundle: PlanBundle): Report["plan"] {
  const plan = bundle.plan;
  const diagnosticCodes: Record<string, number> = {};
  for (const diagnostic of plan.diagnostics) diagnosticCodes[diagnostic.code] = (diagnosticCodes[diagnostic.code] ?? 0) + 1;
  const fullWidthPlacements = plan.placements.filter((placement) => plan.pages[placement.page - 1]?.[placement.frame]?.kind === "full").length;
  return {
    pageCount: plan.pages.length,
    placementCount: plan.placements.length,
    fullWidthPlacements,
    movedFullWidthBlocks: diagnosticCodes["full-width-moved"] ?? 0,
    fullWidthUnusedSpace: diagnosticCodes["full-width-unused-space"] ?? 0,
    diagnostics: diagnosticCodes,
    stats: plan.stats,
  };
}

/**
 * Copy the verified input artifacts into the report directory so evidence stays
 * reproducible when build/ is regenerated concurrently. Private local baselines
 * are skipped (their PDFs/JSON must not be duplicated outside their local dirs).
 */
/** True when the artifact lives under a private local reference directory. */
function isPrivatePath(path: string | undefined): boolean {
  return Boolean(path && /(^|[\/])(private|private-reference)([\/]|$)/i.test(path));
}

function snapshotInputs(spec: BaselineSpec, outDir: string): string[] {
  if (spec.privateLocal) return [];
  const inputsDir = join(outDir, spec.label, "inputs");
  const copied: string[] = [];
  const sourceFiles: [string | undefined, string][] = [
    [spec.pdf, "main.pdf"],
    [spec.plan, "page-plan.json"],
    [spec.template, "template.json"],
    [spec.fixture, "fixture.json"],
    [spec.log, "main.log"],
    [spec.previewPlan, "preview-page-plan.json"],
  ];
  for (const [source, name] of sourceFiles) {
    if (!source || !existsSync(source)) continue;
    try {
      mkdirSync(inputsDir, { recursive: true });
      cpSync(source, join(inputsDir, name));
      copied.push(join(inputsDir, name));
    } catch {
      // Snapshotting is best-effort evidence retention; the report records the
      // original input paths regardless.
    }
  }
  return copied;
}

async function runTarget(spec: BaselineSpec, options: Options): Promise<Report> {
  const report = buildReport(spec.label, spec.note, spec.privateLocal, {
    pdf: spec.pdf,
    plan: spec.plan,
    template: spec.template,
    fixture: spec.fixture,
    project: spec.project,
    log: spec.log,
    previewPlan: options.previewPlan ?? spec.previewPlan,
  });
  const document = await loadDocumentForTarget(spec.fixture, spec.project);
  const hasPlan = Boolean(spec.plan && existsSync(spec.plan));
  // Exact visible image rectangles require a pdftocairo SVG per image page; a
  // large image-heavy baseline takes minutes with it. --fast trades image
  // overflow / image-bottom whitespace accuracy for a seconds-long run.
  const pdfMetrics = measurePdf(spec.pdf, spec.label, spec.log, hasPlan || !options.fast);
  report.pdf = summarizePdf(pdfMetrics);
  let tokenSource: "document" | "fixture-module" | "latex-comments" | "none" = "none";
  if (document) {
    if (countDocumentTokens(document) > 0) tokenSource = "document";
    else {
      const fixtureAttached = await attachTokensFromFixtureModule(document, spec.fixture ?? "", pdfMetrics);
      if (fixtureAttached > 0) tokenSource = "fixture-module";
      else {
        const attached = attachTokensFromLatex(document, join(dirname(spec.pdf), "main.tex"), pdfMetrics);
        if (attached > 0) tokenSource = "latex-comments";
      }
    }
    const sourceNote = tokenSource === "fixture-module"
      ? "（使用 WP1 fixture 的 naturalFlowBlockMarkers/naturalFlowBlockText，需 PDF 中出现对应 token）"
      : tokenSource === "latex-comments"
        ? "（解析生成的 main.tex % block:<id> 注释，仅用于独立定位块页码）"
        : "";
    report.notes.push(`block 文本 token 来源：${tokenSource}${sourceNote}`);
  }
  const checks: CheckResult[] = [...pdfChecks({ metrics: pdfMetrics, document, label: spec.label, requireImageTop: options.requireImageTop, requireImageFullwidth: options.requireImageFullwidth, requirePrecedingFill: options.requirePrecedingFill })];

  if (spec.plan && existsSync(spec.plan)) {
    const bundle = readPlanBundle(spec.plan, spec.template, spec.fixture ?? spec.project);
    bundle.document = document ?? bundle.document;
    attachDensityPlan(bundle, options.densityPlan);
    const planResults = planChecks(bundle, { targetPages: options.targetPages });
    checks.push(...planResults);
    report.plan = summarizePlan(bundle);
    if (options.comparePlan && existsSync(options.comparePlan)) {
      try {
        const targetBundle = readPlanBundle(options.comparePlan, spec.template, spec.fixture ?? spec.project);
        checks.push(...comparePlanChecks(bundle, targetBundle, options.comparePlan));
      } catch (error) {
        checks.push(makeCheck("target-plan-alignment", "与目标计划（WP1 fixture dump）对齐", "FAIL", `目标计划读取失败：${error instanceof Error ? error.message : String(error)}`));
      }
    }
    if (options.compareBaseline) {
      const baselinePaths = options.compareBaseline.split(",").map((value) => value.trim()).filter(Boolean);
      for (const baselinePath of baselinePaths) {
        const baselineLabel = basename(basename(dirname(baselinePath))) || basename(baselinePath);
        const checkId = baselinePaths.length === 1 ? "baseline-comparison" : `baseline-comparison-${baselineLabel.replace(/[^a-zA-Z0-9-]/g, "-").toLowerCase()}`;
        if (existsSync(baselinePath)) {
          try {
            const check = baselineComparisonCheck(pdfMetrics, baselinePath, [...checks, ...planResults]);
            checks.push(checkId === "baseline-comparison" ? check : { ...check, id: checkId });
          } catch (error) {
            checks.push(makeCheck(checkId, "与基线报告比较", "FAIL", `基线报告读取失败：${error instanceof Error ? error.message : String(error)}`));
          }
        } else {
          checks.push(makeCheck(checkId, "与基线报告比较", "UNVERIFIED", `基线报告不存在：${baselinePath}`));
        }
      }
    }
    checks.push(...consistencyChecks(bundle, pdfMetrics, planResults));
    const preview = previewChecks(bundle, options.previewPlan ?? spec.previewPlan);
    checks.push(...preview);
    report.preview = preview.some((check) => check.verdict !== "UNVERIFIED");
  } else {
    checks.push(makeCheck("plan-availability", "PagePlan 产物可用", "UNVERIFIED", "未找到 PagePlan JSON（M1 产物未落盘；PDF 指标仍然有效）"));
    checks.push(makeCheck("consistency-page-count", "PagePlan 页数 = PDF 页数", "UNVERIFIED", "无 PagePlan"));
    checks.push(makeCheck("consistency-block-pages", "Plan block 页码与 PDF 文本定位一致", "UNVERIFIED", "无 PagePlan"));
    checks.push(makeCheck("preview-consistency", "预览 PagePlan 与后端 PagePlan 分页一致", "UNVERIFIED", "无 PagePlan"));
  }
  report.checks = checks;
  report.overall = overallVerdict(checks);
  const snapshots = snapshotInputs(spec, currentOutDir);
  if (snapshots.length > 0) report.notes.push(`输入快照：${snapshots.map((path) => basename(path)).join(", ")}`);
  return report;
}

// ---------------------------------------------------------------------------
// Reporting / CLI
// ---------------------------------------------------------------------------

interface Options {
  plan?: string;
  pdf?: string;
  fixture?: string;
  project?: string;
  template?: string;
  log?: string;
  previewPlan?: string;
  label?: string;
  out: string;
  baseline: boolean;
  allBaselines: boolean;
  selfTest: boolean;
  planOnly: boolean;
  fast: boolean;
  summarizeOnly: boolean;
  targetPages?: number;
  comparePlan?: string;
  compareBaseline?: string;
  densityPlan?: string;
  requireImageTop: boolean;
  requireImageFullwidth: boolean;
  requirePrecedingFill: boolean;
  soft: boolean;
  quiet: boolean;
}

function parseArgs(argv: string[]): Options {
  const read = (name: string): string | undefined => {
    const prefixed = argv.find((argument) => argument.startsWith(`--${name}=`));
    if (prefixed) return prefixed.slice(name.length + 3);
    const index = argv.indexOf(`--${name}`);
    if (index >= 0 && index + 1 < argv.length && !argv[index + 1].startsWith("--")) return argv[index + 1];
    return undefined;
  };
  const targetValue = read("target-pages");
  const targetPages = targetValue === undefined ? undefined : Number(targetValue);
  return {
    plan: read("plan"),
    pdf: read("pdf"),
    fixture: read("fixture"),
    project: read("project"),
    template: read("template"),
    log: read("log"),
    previewPlan: read("preview-plan"),
    label: read("label"),
    out: read("out") ?? DEFAULT_OUT,
    baseline: argv.includes("--baseline"),
    allBaselines: argv.includes("--all-baselines"),
    selfTest: argv.includes("--self-test"),
    planOnly: argv.includes("--plan-only"),
    fast: argv.includes("--fast"),
    summarizeOnly: argv.includes("--summarize-only"),
    targetPages: Number.isFinite(targetPages) ? targetPages : undefined,
    comparePlan: read("compare-plan"),
    compareBaseline: read("compare-baseline"),
    densityPlan: read("density-plan"),
    requireImageTop: argv.includes("--require-image-top"),
    requireImageFullwidth: argv.includes("--require-image-fullwidth"),
    requirePrecedingFill: argv.includes("--require-preceding-fill"),
    soft: argv.includes("--soft"),
    quiet: argv.includes("--quiet"),
  };
}

function writeReports(reports: Report[], outDir: string): void {
  mkdirSync(outDir, { recursive: true });
  for (const report of reports) {
    const dir = join(outDir, report.label);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "report.json"), JSON.stringify(report, null, 2), "utf8");
  }
  const summary = { generatedAt: new Date().toISOString(), reports };
  writeFileSync(join(outDir, "summary.json"), JSON.stringify(summary, null, 2), "utf8");
  writeFileSync(join(outDir, "summary.md"), summaryMarkdown(reports), "utf8");
}

function summaryMarkdown(reports: Report[]): string {
  const lines: string[] = [];
  lines.push("# 排版引擎独立验证摘要");
  lines.push("");
  lines.push(`生成时间：${new Date().toISOString()}`);
  lines.push("");
  lines.push("| 目标 | 结论 | 页数 | 空白页 | 近空白页 | Overfull/error | 页底未用>40%页 | 全宽带页 | Plan |");
  lines.push("|---|---|---|---|---|---|---|---|---|");
  for (const report of reports) {
    const pdf = report.pdf;
    const log = pdf?.log;
    const plan = report.plan;
    lines.push(`| ${report.label} | ${report.overall} | ${pdf?.pageCount ?? "?"} | ${pdf?.blankPages.length ?? "?"} | ${pdf?.nearBlankPages.length ?? "?"} | ${log ? `${log.overfullHbox + log.overfullVbox}/${log.latexErrors}` : "未测"} | ${pdf?.underfilledPages.length ?? "?"} | ${pdf?.fullWidthBandPages.length ?? "?"} | ${plan ? `${plan.pageCount}页/${plan.placementCount}块` : "未提供"} |`);
  }
  lines.push("");
  lines.push("详细 check 与证据：同目录 `<label>/report.json`；说明与阈值见 `docs/LAYOUT-VERIFICATION.md`。");
  lines.push("");
  return lines.join("\n");
}

function printReport(report: Report, quiet: boolean): void {
  console.log(`\n== ${report.label}（${report.overall}）==`);
  if (report.note) console.log(`   ${report.note}`);
  if (report.pdf) {
    const pdf = report.pdf;
    console.log(`   PDF：${pdf.pageCount} 页 ${round(pdf.pageWidthPt, 2)}×${round(pdf.pageHeightPt, 2)}pt；空白页 ${pdf.blankPages.length}；近空白页 ${pdf.nearBlankPages.length}；平均页底未用 ${pdf.avgBottomWhitespacePt}pt（${Math.round(pdf.avgBottomWhitespaceRatio * 100)}%）；全宽带页 ${pdf.fullWidthBandPages.length}；图片页 ${pdf.imagePages.length}`);
  }
  if (report.plan) {
    const plan = report.plan;
    console.log(`   Plan：${plan.pageCount} 页 / ${plan.placementCount} 块；全宽放置 ${plan.fullWidthPlacements}；moved ${plan.movedFullWidthBlocks}；unused-space 诊断 ${plan.fullWidthUnusedSpace}；诊断 ${Object.entries(plan.diagnostics).map(([code, count]) => `${code}×${count}`).join(", ") || "无"}`);
  }
  if (!quiet) {
    for (const check of report.checks) {
      if (check.verdict === "PASS") continue;
      console.log(`   ${check.verdict.padEnd(10)} ${check.id}: ${check.summary}`);
    }
  }
}

function selfTestReport(checks: CheckResult[]): Report {
  const report = buildReport("self-test", "验证脚本自身能检出合成反例", false, {});
  report.checks = checks;
  report.overall = overallVerdict(checks);
  return report;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  currentOutDir = options.out;
  mkdirSync(options.out, { recursive: true });
  const toolsDir = join(options.out, "tools");
  mkdirSync(toolsDir, { recursive: true });
  writeFileSync(join(toolsDir, "raster_bands.py"), RASTER_SOURCE, "utf8");

  if (options.summarizeOnly) {
    const reports: Report[] = [];
    for (const entry of readdirSync(options.out, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const reportPath = join(options.out, entry.name, "report.json");
      if (!existsSync(reportPath)) continue;
      try {
        reports.push(JSON.parse(readFileSync(reportPath, "utf8")) as Report);
      } catch {
        // Ignore unreadable stale reports.
      }
    }
    if (reports.length === 0) throw new Error(`--summarize-only：${options.out} 下没有可读的 report.json`);
    writeReports(reports, options.out);
    console.log(`summary 已从 ${reports.length} 份 report.json 重新生成：${options.out}`);
    return;
  }
  const reports: Report[] = [];
  let exitCode = 0;

  if (options.selfTest) {
    const result = selfTest();
    const report = selfTestReport(result.checks);
    reports.push(report);
    printReport(report, options.quiet);
    exitCode = Math.max(exitCode, result.exitCode);
  }

  if (options.plan || options.pdf) {
    if (!options.pdf && !options.planOnly) throw new Error("--pdf 必填（与 --plan 一起使用时用于 Plan↔PDF 一致性；仅校验 plan 用 --plan-only）");
    const label = options.label ?? (options.plan ? basename(dirname(options.plan)) : basename(options.pdf ?? "plan", ".pdf"));
    const spec: BaselineSpec = {
      label,
      pdf: options.pdf ? resolve(ROOT, options.pdf) : "",
      plan: options.plan ? resolve(ROOT, options.plan) : undefined,
      template: options.template ? resolve(ROOT, options.template) : undefined,
      fixture: options.fixture ? resolve(ROOT, options.fixture) : undefined,
      project: options.project ? resolve(ROOT, options.project) : undefined,
      log: options.log ? resolve(ROOT, options.log) : undefined,
      previewPlan: options.previewPlan ? resolve(ROOT, options.previewPlan) : undefined,
      comparePlan: options.comparePlan ? resolve(ROOT, options.comparePlan) : undefined,
      note: "显式指定的 Plan/PDF 目标",
      privateLocal: isPrivatePath(options.pdf) || isPrivatePath(options.fixture) || isPrivatePath(options.project),
    };
    const report = options.planOnly ? await runPlanOnly({ ...spec, previewPlan: options.previewPlan }, options) : await runTarget({ ...spec, previewPlan: options.previewPlan }, options);
    reports.push(report);
    printReport(report, options.quiet);
  }

  if (options.baseline || (!options.selfTest && !options.plan && !options.pdf)) {
    const specs = baselineSpecs(options.allBaselines);
    if (specs.length === 0) {
      console.log("未找到任何基线 PDF；请先编译 M1 fixture / 综合样例，或用 --pdf/--plan 指定目标。");
    }
    for (const spec of specs) {
      const report = await runTarget(spec, options);
      reports.push(report);
      printReport(report, options.quiet);
    }
  }

  // Temp render artifacts are only used to derive image geometry/raster bands.
  for (const tempDir of [join(options.out, ".tmp-svg"), join(options.out, ".tmp-raster")]) {
    rmSync(tempDir, { recursive: true, force: true });
  }

  if (reports.length > 0) {
    writeReports(reports, options.out);
    console.log(`\n报告写入：${options.out}`);
    const failing = reports.filter((report) => report.overall === "FAIL");
    if (failing.length > 0) console.log(`FAIL：${failing.map((report) => report.label).join(", ")}`);
    if (!options.soft && failing.length > 0) exitCode = 1;
  } else if (!options.selfTest) {
    console.log("没有可验证的目标。");
    exitCode = 1;
  }
  process.exitCode = exitCode;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});
