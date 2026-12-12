/**
 * Measurement adapters for the page-aware layout engine.
 *
 * The composer needs natural block heights before it can turn a semantic
 * document into a `PagePlan`. This module provides two adapters:
 *
 * - `mockMeasureProject`: a deterministic, theme-aware estimate (default for M1).
 *   Paragraph/text blocks are estimated from character counts and the theme's
 *   baseline grid; components use the theme's measured padding/spacing; images
 *   use the real pixel size of the embedded asset when it can be decoded.
 * - `measureProjectWithLatex`: a TeX measurement pass. It emits one `\vbox` per
 *   block at the column and full widths, compiles the document with the real
 *   theme, and reads back `height` records. The pass is synchronous and takes an
 *   injected IO/compile adapter so this module stays free of Node imports (the
 *   renderer is also bundled for the browser).
 *
 * Both adapters return the WP1 `MeasurementMap` keyed by block id, in points.
 *
 * The module also owns the small hook registry the LaTeX backend uses to borrow
 * the renderer's document head / front matter / block / chapter emitters. Keeping
 * the registry here (instead of importing the renderer) lets `src/renderer.ts`
 * import the backend without a circular import.
 */
import { chapterKind, imageSpansColumns, imageWidthFactor, resolveImageLayout } from "../model";
import type { Block, Chapter, Project } from "../model";
import type {
  BlockMeasurement,
  LayoutBlockKind,
  LayoutDocument,
  LayoutTemplate,
  MeasurementMap,
} from "./types";

/** Emit helpers the LaTeX backend and the TeX measurement pass borrow from the renderer. */
export interface LayoutEmitHooks {
  /** Preamble lines through `\begin{document}\DNDBodySetup` (no `\end{document}`). */
  documentHead(project: Project, options: LayoutEmitOptions): string[];
  /**
   * Title page content (cover or title block) emitted before the first planned
   * page. No page break: a front-matter section can share the first page with it.
   */
  title(project: Project, options: LayoutEmitOptions): string[];
  /** Content stream for one planned block (no page/column flow decisions). */
  block(block: Block, project: Project, options: LayoutEmitOptions, context: BlockEmitContext): string;
  /** Chapter heading plus optional chapter opening image (normally starts a new page). */
  chapter(chapter: Chapter, project: Project, options: LayoutEmitOptions): string[];
  /**
   * Chapter heading band content without the page break (`\DNDChapter` minus the
   * leading `\clearpage`), used by the fixed-height backend and measurement pass.
   */
  chapterHeadingBand(chapter: Chapter, project: Project, options: LayoutEmitOptions): string;
  /** Chapter opening image band content (empty string when the chapter has none). */
  chapterOpeningImageBand(chapter: Chapter, project: Project, options: LayoutEmitOptions): string;
}

/** Options shared by the renderer emit hooks. */
export interface LayoutEmitOptions {
  includeComments?: boolean;
}

/** Per-block context the backend knows from the plan. */
export interface BlockEmitContext {
  /** Width the block is placed at. */
  span: "column" | "full";
  /**
   * Fixed-height frame rendering: emit raw block content without flow helpers
   * (`\DNDKeepIfFits`, `
eedspace`, `samepage`, longtable) that assume page flow.
   */
  fixed?: boolean;
}

let hooks: LayoutEmitHooks | undefined;

/**
 * Register the renderer's LaTeX emitters. Called once by `src/renderer.ts` when
 * the module is evaluated; the LaTeX backend throws a clear error if it is used
 * without the renderer.
 *
 * @param value Emit hooks owned by the renderer.
 */
export function registerLayoutEmitHooks(value: LayoutEmitHooks): void {
  hooks = value;
}

/**
 * Get the registered emit hooks.
 *
 * @returns The hooks registered by the renderer.
 * @throws Error when the renderer has not been imported.
 */
export function layoutEmitHooks(): LayoutEmitHooks {
  if (!hooks) {
    throw new Error("LaTeX layout hooks are not registered; import src/renderer.ts before using the LaTeX backend");
  }
  return hooks;
}

/** True when the renderer has registered its LaTeX emitters. */
export function hasLayoutEmitHooks(): boolean {
  return Boolean(hooks);
}

/* -------------------------------------------------------------------------- */
/* Theme metrics used by the mock adapter                                      */
/* -------------------------------------------------------------------------- */

/** Body copy: font size and baseline grid measured from the reference PDF. */
const BODY_SIZE_PT = 8.5;
const BODY_LINE_PT = 18;
/** One CJK glyph is roughly one em; Latin prose is about half. */
const CJK_WIDTH_EM = 0.95;
const LATIN_WIDTH_EM = 0.52;
/** Paragraph indent does not change wrapped-line counts in practice. */
const PARAGRAPH_SAFETY = 1.05;

/** Theme spacing (pt) used by the storm-isle reference theme and mirrored by official-5e. */
const THEME = {
  headingBefore: [0, 26.7, 20.4, 16.5, 15.2],
  headingAfter: [2, 11, 13, 16.4, 10],
  headingHeight: [24, 24, 20, 15.6, 11.7],
  headingBeforeAdjusted: true,
  calloutPadding: 12,
  calloutTitle: 15.6,
  calloutLine: 15.6,
  calloutGap: 8,
  tableCaption: 15,
  tableRow: 18,
  tableGap: 18,
  statTitle: 17,
  statLine: 18,
  statSection: 20,
  statActionGap: 6,
  listLine: 18,
  listGap: 6,
  divider: 18,
  imageBorder: 8,
} as const;

/** Height of a full-width list/table gap etc. measured at full width. */
const COLUMN_SAFETY = 0.98;

/** Decode the pixel size of a data-URL image without DOM APIs. */
export function imageDataUrlSize(dataUrl: string): { width: number; height: number } | undefined {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return undefined;
  const header = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  let bytes: Uint8Array;
  try {
    if (header.includes("base64")) {
      const binary = atob(payload);
      bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(payload));
    }
  } catch {
    return undefined;
  }
  // PNG: IHDR width/height are big-endian at offsets 16 and 20.
  if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  // JPEG: scan for the first SOF marker (0xC0..0xCF except C4/C8/CC).
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1];
      const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: (bytes[offset + 7] << 8) | bytes[offset + 8], height: (bytes[offset + 5] << 8) | bytes[offset + 6] };
      }
      offset += 2 + length;
    }
  }
  return undefined;
}

/** Column and full text widths from a template. */
export function textWidths(template: LayoutTemplate): { columnPt: number; fullPt: number } {
  const { widthPt, marginPt, columns, gutterPt } = template.page;
  const fullPt = widthPt - marginPt.leftPt - marginPt.rightPt;
  const columnPt = (fullPt - gutterPt * (columns - 1)) / columns;
  return { columnPt, fullPt };
}

/** Count line-equivalents of mixed CJK/Latin text at a given width. */
export function estimateLineCount(text: string, widthPt: number): number {
  const unitsPerLine = Math.max(1, widthPt / (BODY_SIZE_PT * CJK_WIDTH_EM));
  let units = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const cjk = (code >= 0x2e80 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xff00 && code <= 0xffef);
    units += cjk ? 1 : LATIN_WIDTH_EM / CJK_WIDTH_EM;
  }
  return Math.max(1, Math.ceil((units * PARAGRAPH_SAFETY) / unitsPerLine));
}

function headingLevel(block: Block): number | undefined {
  return block.type === "heading" ? block.level : undefined;
}

/** Blocks the composer may place at full width. */
export function blockSpan(block: Block, project: Project): "column" | "full" {
  if (block.type === "callout" || block.type === "table" || block.type === "statBlock") return block.span;
  if (block.type === "image") return imageSpansColumns(block.layout) ? "full" : "column";
  if (block.type === "heading") return "column";
  return "column";
}

/** Whether a block can be measured / placed at both widths. */
export function supportsFullWidth(block: Block): boolean {
  return block.type === "callout" || block.type === "table" || block.type === "statBlock" || block.type === "image";
}

/** Whole-block vertical footprint estimate (content + theme leading before/after). */
function estimateBlockHeight(block: Block, project: Project, widthPt: number, template: LayoutTemplate): number {
  switch (block.type) {
    case "paragraph": {
      const text = block.text;
      return estimateLineCount(text, widthPt) * BODY_LINE_PT;
    }
    case "heading": {
      const level = Math.min(4, Math.max(0, block.level));
      const text = `${block.text}${block.english ?? ""}`;
      const lines = estimateLineCount(text, widthPt);
      return lines * THEME.headingHeight[level] + THEME.headingBefore[level] + THEME.headingAfter[level];
    }
    case "list": {
      const lines = block.items.reduce((sum, item) => sum + estimateLineCount(item, widthPt), 0);
      return lines * THEME.listLine + block.items.length * 2 + THEME.listGap;
    }
    case "callout": {
      const title = block.title ? THEME.calloutTitle : 0;
      const lines = estimateLineCount(block.text, widthPt);
      return title + lines * THEME.calloutLine + THEME.calloutPadding + THEME.calloutGap;
    }
    case "table": {
      const caption = block.caption?.trim() ? THEME.tableCaption : 0;
      const header = THEME.tableRow;
      const rows = block.rows.length;
      return caption + header + rows * THEME.tableRow + THEME.tableGap;
    }
    case "statBlock": {
      const headerLines = 1 + (block.english ? 0 : 0) + (block.creatureType ? 1 : 0) + (block.lines.length * 1) + (block.abilities?.length ? 1 : 0);
      const actionLines = block.actions.reduce((sum, action) => sum + estimateLineCount(`${action.name}${action.text}`, widthPt - 6), 0);
      const sections = new Set(block.actions.map((action) => action.kind ?? "action")).size;
      return THEME.statTitle + headerLines * THEME.statLine + actionLines * BODY_LINE_PT + block.actions.length * THEME.statActionGap + sections * THEME.statSection + THEME.calloutPadding;
    }
    case "image": {
      const asset = project.assets.find((candidate) => candidate.id === block.assetId);
      const settings = resolveImageLayout(block);
      const maxHeightMm = settings.maxHeight;
      const size = asset ? imageDataUrlSize(asset.dataUrl) : undefined;
      const factor = imageWidthFactor(block);
      const targetWidth = widthPt * factor;
      const aspectHeight = size && size.width > 0 ? targetWidth * (size.height / size.width) : targetWidth * 0.6;
      const capPt = block.caption ? 14 : 0;
      const maxPt = maxHeightMm > 0 ? maxHeightMm * 72 / 25.4 : Number.POSITIVE_INFINITY;
      return Math.min(aspectHeight, maxPt) + THEME.imageBorder + capPt;
    }
    case "divider":
      return THEME.divider;
    case "pageBreak":
      return 0;
    case "toc":
      return 0;
    default:
      return BODY_LINE_PT;
  }
}

/**
 * Backend-neutral description of a synthetic block the project adapter injects
 * into the layout document (chapter heading / opening image / title). The
 * composer needs a height for these ids even though the renderer emits their
 * content through the chapter/title hooks rather than through `block`.
 */
export interface SyntheticLayoutBlockLike {
  id: string;
  sectionId: string;
  kind: LayoutBlockKind;
  reason: "chapter-heading" | "opening-image" | "front-matter-heading";
  assetId?: string;
  fallbackHeightPt?: number;
}

/** Synthetic block ids contain `::` so the backend can skip their content. */
export function isSyntheticBlockId(blockId: string): boolean {
  return blockId.includes("::");
}

/** Rough height of the title page content (title/subtitle/author/version). */
export function estimateTitleHeightPt(project: Project): number {
  let height = 28 + 18 + 8;
  if (project.author?.trim()) height += 3 + 12;
  if (project.version?.trim()) height += 10;
  return height;
}

/** Per-block inter-block glue the single-block `\vbox` measurement misses. */
export const GAP_BY_KIND_PT: Readonly<Record<LayoutBlockKind, number>> = {
  paragraph: 5,
  heading: 2,
  callout: 3,
  table: 4,
  image: 6,
  statBlock: 2,
  list: 5,
  divider: 3,
  pageBreak: 0,
  toc: 0,
};

/** Inter-block glue estimate for one block kind, in points. */
export function blockGapPt(kind: LayoutBlockKind): number {
  return GAP_BY_KIND_PT[kind] ?? 2;
}

/**
 * Extra inter-block glue when blocks are stacked directly inside a fixed-height
 * frame: the page interline glue is larger than the flow-area gap estimate.
 */
export const FIXED_STACK_EXTRA_PT = 3.2;

/** Add the missing inter-block glue to a measurement. */
function addBlockGap(measurement: BlockMeasurement, kind: LayoutBlockKind, fixed = false): void {
  const gap = blockGapPt(kind) + (fixed ? FIXED_STACK_EXTRA_PT : 0);
  if (gap <= 0) return;
  if (measurement.columnHeightPt !== undefined) measurement.columnHeightPt = Math.round((measurement.columnHeightPt + gap) * 100) / 100;
  if (measurement.fullHeightPt !== undefined) measurement.fullHeightPt = Math.round((measurement.fullHeightPt + gap) * 100) / 100;
}

/** Columns a TOC has at the current heading-entry setting. */
function estimateTocHeightPt(project: Project, document: LayoutDocument | undefined): number {
  const entries = document
    ? document.sections.filter((section) => section.kind !== "frontMatter").length
    : project.chapters.filter((chapter) => chapterKind(chapter) !== "frontMatter").length;
  return Math.min(360, Math.max(80, 40 + entries * 24));
}

/** Estimate a synthetic block height when the adapter did not provide one. */
function estimateSyntheticHeightPt(synthetic: SyntheticLayoutBlockLike, project: Project, template: LayoutTemplate): number {
  if (synthetic.fallbackHeightPt !== undefined) return synthetic.fallbackHeightPt;
  if (synthetic.reason === "chapter-heading") {
    // Chapter title (20pt) + English line + the theme's chapter-head spacing.
    return 76;
  }
  if (synthetic.reason === "front-matter-heading") return estimateTitleHeightPt(project);
  const asset = project.assets.find((candidate) => candidate.id === synthetic.assetId);
  const size = asset ? imageDataUrlSize(asset.dataUrl) : undefined;
  const maxHeightMm = 96;
  const aspect = size && size.width > 0 ? size.height / size.width : 0.6;
  const height = textWidths(template).fullPt * aspect;
  return Math.min(height, maxHeightMm * 72 / 25.4);
}

/** Build the synthetic measurement entry for one adapter-injected block. */
function syntheticMeasurement(synthetic: SyntheticLayoutBlockLike, project: Project, template: LayoutTemplate): BlockMeasurement {
  const height = Math.round(estimateSyntheticHeightPt(synthetic, project, template) * 100) / 100;
  return { blockId: synthetic.id, columnHeightPt: height, fullHeightPt: height, keepWithNextPt: synthetic.reason === "chapter-heading" ? BODY_LINE_PT : undefined };
}

/**
 * Deterministic theme-aware measurement estimate.
 *
 * Handles the blocks of the given document (or the project's own chapters),
 * adapter-injected synthetic blocks, the structural table of contents and the
 * title page reservation so the composer can plan front matter and chapters.
 *
 * @param project Project providing block content and image assets.
 * @param template Page template providing column/full widths.
 * @param options `document` selects which blocks are measured, `synthetic` adds
 *   adapter-injected block heights, `columnOnly` skips full-width measurements.
 * @returns Measurements keyed by block id.
 */
export function mockMeasureProject(
  project: Project,
  template: LayoutTemplate,
  options: { document?: LayoutDocument; columnOnly?: boolean; synthetic?: readonly SyntheticLayoutBlockLike[]; blockContext?: "flow" | "fixed" } = {},
): MeasurementMap {
  const blockContext = options.blockContext ?? "flow";
  const { columnPt, fullPt } = textWidths(template);
  const measurements: Record<string, BlockMeasurement> = {};
  const syntheticById = new Map((options.synthetic ?? []).map((entry) => [entry.id, entry]));
  const projectBlockById = new Map<string, Block>();
  for (const chapter of project.chapters) for (const block of chapter.blocks) projectBlockById.set(block.id, block);
  const sections = options.document
    ? options.document.sections.map((section) => ({ section, chapter: project.chapters.find((chapter) => chapter.id === section.id) }))
    : project.chapters.map((chapter) => ({ section: undefined, chapter }));
  for (const { section, chapter } of sections) {
    if (!chapter) continue;
    const entries = section
      ? section.blocks
      : chapter.blocks.map((block) => ({ id: block.id, kind: block.type as LayoutBlockKind }));
    for (const entry of entries) {
      const synthetic = syntheticById.get(entry.id);
      if (synthetic) {
        measurements[entry.id] = syntheticMeasurement(synthetic, project, template);
        continue;
      }
      const block = projectBlockById.get(entry.id);
      if (!block) continue;
      if (block.type === "toc") {
        const height = estimateTocHeightPt(project, options.document);
        measurements[block.id] = { blockId: block.id, columnHeightPt: height, fullHeightPt: height };
        continue;
      }
      const measurement: BlockMeasurement = {
        blockId: block.id,
        columnHeightPt: Math.round(estimateBlockHeight(block, project, columnPt, template) * COLUMN_SAFETY * 100) / 100,
      };
      if (!options.columnOnly && supportsFullWidth(block)) {
        measurement.fullHeightPt = Math.round(estimateBlockHeight(block, project, fullPt, template) * COLUMN_SAFETY * 100) / 100;
      }
      if (block.type === "heading") measurement.keepWithNextPt = BODY_LINE_PT;
      addBlockGap(measurement, block.type, (options.blockContext ?? "flow") === "fixed");
      measurements[block.id] = measurement;
    }
  }
  reserveTitleHeight(project, options.document, measurements, estimateTitleHeightPt(project));
  return measurements;
}

/** Add the unplanned title-page height to the first front-matter block. */
function reserveTitleHeight(project: Project, document: LayoutDocument | undefined, measurements: Record<string, BlockMeasurement>, titleHeightPt: number): void {
  const frontMatter = project.chapters.find((chapter) => chapterKind(chapter) === "frontMatter");
  if (!frontMatter) return;
  const section = document?.sections.find((candidate) => candidate.id === frontMatter.id);
  const firstBlockId = section?.blocks.find((block) => block.kind !== "toc")?.id
    ?? frontMatter.blocks.find((block) => block.type !== "toc")?.id;
  if (!firstBlockId) return;
  // The title prelude height is always reserved on the first front-matter block.
  // When the adapter inserts the synthetic `::front-matter-heading` band (the
  // measurement-cache generator default), that band is the first front-matter
  // block, so the reserve lands on the band itself: the frozen M2/M3/M4 reference
  // caches use 84.22 + 84.22 = 168.44pt for the title band.
  const measurement = measurements[firstBlockId];
  if (!measurement) return;
  if (measurement.columnHeightPt !== undefined) measurement.columnHeightPt = Math.round((measurement.columnHeightPt + titleHeightPt) * 100) / 100;
  if (measurement.fullHeightPt !== undefined) measurement.fullHeightPt = Math.round((measurement.fullHeightPt + titleHeightPt) * 100) / 100;
}


/* -------------------------------------------------------------------------- */
/* LaTeX measurement pass                                                      */
/* -------------------------------------------------------------------------- */

/** IO/compile adapter for the TeX measurement pass (implemented by Node callers). */
export interface LatexMeasurementIo {
  mkdir(path: string): void;
  writeFile(path: string, content: string): void;
  readFile(path: string): string | undefined;
  compile(texFile: string, dir: string): { ok: boolean; log?: string };
}

/** Options for the TeX measurement pass. */
export interface LatexMeasurementOptions {
  /** Scratch directory for the measurement document. */
  dir: string;
  io: LatexMeasurementIo;
  includeComments?: boolean;
  /** Document whose blocks are measured (defaults to all project chapters). */
  document?: LayoutDocument;
  /** Adapter-injected synthetic blocks that also need measurements. */
  synthetic?: readonly SyntheticLayoutBlockLike[];
  /**
   * Block emitter style: `flow` keeps the legacy flow helpers, `fixed` measures
   * the raw content used inside fixed-height frames.
   */
  blockContext?: "flow" | "fixed";
}

/** Id used to measure the unplanned title-page reservation. */
const TITLE_MEASUREMENT_ID = "__title__";

/** One block/synthetic id measured by the TeX pass. */
interface MeasurementTask {
  id: string;
  /** Block kind; drives the inter-block glue correction. */
  kind?: LayoutBlockKind;
  /** Heading blocks carry the theme's keep-with-next height. */
  heading?: boolean;
  /** Synthetic blocks are full-width components; both widths store the same value. */
  synthetic?: boolean;
  /** Whether the full-width candidate is measured. */
  measureFull: boolean;
  /** Emits the block content at the requested width. */
  content: (span: "column" | "full", widthPt: number) => string;
}

/**
 * Build the measurement tasks for the document.
 *
 * Real blocks are emitted through the renderer's block hook; synthetic
 * adapter blocks (chapter heading / opening image / title) are emitted through
 * the chapter and title hooks; the unplanned title page is always measured.
 */
function measurementTasks(project: Project, document?: LayoutDocument, synthetic: readonly SyntheticLayoutBlockLike[] = [], blockContext: "flow" | "fixed" = "flow"): MeasurementTask[] {
  const emit = layoutEmitHooks();
  const emitOptions: LayoutEmitOptions = {};
  const syntheticById = new Map(synthetic.map((entry) => [entry.id, entry]));
  const projectBlockById = new Map<string, Block>();
  for (const chapter of project.chapters) for (const block of chapter.blocks) projectBlockById.set(block.id, block);
  const sections = document
    ? document.sections.map((section) => ({ section, chapter: project.chapters.find((chapter) => chapter.id === section.id) }))
    : project.chapters.map((chapter) => ({ section: undefined, chapter }));
  const tasks: MeasurementTask[] = [];
  for (const { section, chapter } of sections) {
    if (!chapter) continue;
    const entries = section
      ? section.blocks
      : chapter.blocks.map((block) => ({ id: block.id, kind: block.type as LayoutBlockKind }));
    for (const entry of entries) {
      const adapterBlock = syntheticById.get(entry.id);
      if (adapterBlock) {
        const content = adapterBlock.reason === "front-matter-heading"
          ? (): string => emit.title(project, emitOptions).join("\n")
          : adapterBlock.reason === "chapter-heading"
            ? (): string => emit.chapterHeadingBand(chapter, project, emitOptions)
            : (): string => emit.chapterOpeningImageBand(chapter, project, emitOptions);
        tasks.push({ id: adapterBlock.id, synthetic: true, measureFull: true, content });
        continue;
      }
      const block = projectBlockById.get(entry.id);
      if (!block || block.type === "toc" || block.type === "pageBreak") continue;
      tasks.push({
        id: block.id,
        kind: block.type as LayoutBlockKind,
        heading: block.type === "heading",
        measureFull: supportsFullWidth(block) && block.type !== "table",
        content: (span) => emit.block(block, project, emitOptions, { span, fixed: blockContext === "fixed" }),
      });
    }
  }
  // The renderer emits the title page before the first planned page; measure it
  // so the composer can reserve that space on the first front-matter page.
  tasks.push({ id: TITLE_MEASUREMENT_ID, synthetic: true, measureFull: true, content: () => emit.title(project, emitOptions).join("\n") });
  return tasks;
}


/**
 * Measure block heights with a real LaTeX pass.
 *
 * The pass typesets every block inside a `\vbox` of the requested width with the
 * project's theme preamble, writes the box height for each block id, compiles
 * once with the supplied adapter and parses the result. The caller owns the
 * scratch directory and the compile adapter so this module has no Node imports.
 *
 * @param project Project providing content and theme settings.
 * @param template Page template providing column/full widths.
 * @param options Scratch directory, IO adapter and comment toggle.
 * @returns Measurements keyed by block id.
 */
export function measureProjectWithLatex(
  project: Project,
  template: LayoutTemplate,
  options: LatexMeasurementOptions,
): MeasurementMap {
  const { columnPt, fullPt } = textWidths(template);
  const tasks = measurementTasks(project, options.document, options.synthetic);
  const measurements: Record<string, BlockMeasurement> = {};
  options.io.mkdir(options.dir);
  const texFile = measurementsTex(project, tasks, options, columnPt, fullPt);
  options.io.writeFile(`${options.dir}/measure.tex`, texFile);
  const result = options.io.compile("measure.tex", options.dir);
  if (!result.ok) {
    throw new Error(`LaTeX measurement pass failed: ${result.log?.slice(-2000) ?? "no log"}`);
  }
  const raw = options.io.readFile(`${options.dir}/measure.measure`);
  if (raw === undefined) throw new Error("LaTeX measurement pass produced no measure file");
  for (const line of raw.split(/\r?\n/)) {
    const match = /^(\S+) (column|full) ([\d.]+)pt$/.exec(line.trim());
    if (!match) continue;
    const [, blockId, kind, height] = match;
    const measurement = (measurements[blockId] ??= { blockId });
    const value = Math.round(Number.parseFloat(height) * 100) / 100;
    if (kind === "column") measurement.columnHeightPt = value;
    else measurement.fullHeightPt = value;
  }
  const syntheticById = new Map((options.synthetic ?? []).map((entry) => [entry.id, entry]));
  const estimated = mockMeasureProject(project, template, { document: options.document, synthetic: options.synthetic });
  for (const task of tasks) {
    const measurement = (measurements[task.id] ??= { blockId: task.id });
    const adapterBlock = syntheticById.get(task.id);
    if (adapterBlock) {
      // Synthetic components are full-width; store the measured height at both
      // candidate widths so the composer can reserve them in column flow too. A
      // `\section*` title loses its before/after glue inside a measuring `\vbox`,
      // so keep the adapter's theme-aware fallback as the lower bound.
      const measured = measurement.fullHeightPt ?? measurement.columnHeightPt ?? 0;
      const full = Math.max(measured, adapterBlock.fallbackHeightPt ?? 0);
      measurement.columnHeightPt = full;
      measurement.fullHeightPt = full;
      if (adapterBlock.reason === "chapter-heading") measurement.keepWithNextPt = BODY_LINE_PT;
    } else if (task.kind) {
      addBlockGap(measurement, task.kind, (options.blockContext ?? "flow") === "fixed");
    }
    if (task.heading) measurement.keepWithNextPt = BODY_LINE_PT;
    if (measurement.columnHeightPt === undefined && measurement.fullHeightPt === undefined && estimated[task.id]) {
      measurements[task.id] = estimated[task.id];
    }
  }
  // Structural table of contents: no text is emitted by the block hook, so use
  // the estimate (a page is reserved through the adapter's break hints).
  const tocMeasurement = estimateTocHeightPt(project, options.document);
  for (const section of options.document?.sections ?? []) {
    for (const block of section.blocks) {
      if (block.kind === "toc") measurements[block.id] = { blockId: block.id, columnHeightPt: tocMeasurement, fullHeightPt: tocMeasurement };
    }
  }
  const titleMeasurement = measurements[TITLE_MEASUREMENT_ID];
  const titleHeightPt = titleMeasurement?.fullHeightPt ?? titleMeasurement?.columnHeightPt ?? estimateTitleHeightPt(project);
  delete measurements[TITLE_MEASUREMENT_ID];
  reserveTitleHeight(project, options.document, measurements, titleHeightPt);
  return measurements;
}

/** Build the LaTeX document used by the measurement pass. */
function measurementsTex(
  project: Project,
  tasks: MeasurementTask[],
  options: LatexMeasurementOptions,
  columnPt: number,
  fullPt: number,
): string {
  const emit = layoutEmitHooks();
  const emitOptions: LayoutEmitOptions = { includeComments: options.includeComments };
  const lines = [...emit.documentHead(project, emitOptions)];
  lines.push(
    "% Generated by the layout measurement pass. Each block is set in a vbox at",
    "% the column and full text widths; the heights are written to measure.measure.",
    "\\newwrite\\dndmeasure",
    "\\immediate\\openout\\dndmeasure=\\jobname.measure",
    "\\makeatletter",
    "\\newcommand{\\dndmeasureheight}[3]{%",
    "  \\immediate\\write\\dndmeasure{#1\\space#2\\space#3}%",
    "}",
    "\\makeatother",
  );
  const measuredLatex = (task: MeasurementTask, span: "column" | "full", widthPt: number): string => {
    const width = `${widthPt.toFixed(2)}pt`;
    const content = task.content(span, widthPt);
    return [
      `\\setbox0=\\vbox{\\hsize=${width}\\linewidth=${width}\\relax\\noindent ${content}\\par}%`,
      `\\dndmeasureheight{${task.id}}{${span}}{\\the\\dimexpr\\ht0+\\dp0\\relax}%`,
    ].join("\n");
  };
  tasks.forEach((task, index) => {
    lines.push(measuredLatex(task, "column", columnPt));
    if (task.measureFull) lines.push(measuredLatex(task, "full", fullPt));
    // Flush accumulated node memory every 40 tasks so the 600+ block project
    // stays well below TeX's main-memory limit.
    if (index % 40 === 39) lines.push("\\clearpage");
  });
  // The measurement material lives in discarded boxes, so emit one empty page so
  // the engine has a real output file (latexmk treats a page-less run as failed).
  lines.push("\\immediate\\closeout\\dndmeasure", "\\null\\clearpage", "\\end{document}");
  return lines.join("\n");
}

/* -------------------------------------------------------------------------- */
/* Versioned measurement cache (M4-4)                                          */
/* -------------------------------------------------------------------------- */

/**
 * Format version of the serialized measurement cache. Bump on incompatible
 * field changes; caches with another version are rejected and the plan falls
 * back to the mock adapter.
 */
export const MEASUREMENT_CACHE_VERSION = 1 as const;

/**
 * Calibration version: bump whenever the mock/heuristic calibration constants
 * (gap table, fixed-frame stack extra, image estimates, title/toc estimates)
 * change, so stale caches are invalidated even when the project is unchanged.
 */
export const MEASUREMENT_CALIBRATION_VERSION = 1 as const;

/** Cache file kind marker. */
export const MEASUREMENT_CACHE_KIND = "dnd-module-studio/measurement-cache" as const;

/** Project summary stored next to the cache for diagnostics. */
export interface MeasurementCacheProjectInfo {
  id: string;
  title: string;
  updatedAt: string;
  blockCount: number;
  chapterCount: number;
  theme: string;
  pageSize: string;
  twoColumn: boolean;
}

/** A desktop-generated, versioned `MeasurementMap` for one project + template. */
export interface MeasurementCache {
  kind: typeof MEASUREMENT_CACHE_KIND;
  schemaVersion: typeof MEASUREMENT_CACHE_VERSION;
  calibrationVersion: typeof MEASUREMENT_CALIBRATION_VERSION;
  generatedAt: string;
  /** Fingerprint of the measurement-relevant project content. */
  fingerprint: string;
  /** Block emitter context the measurements were produced with. */
  blockContext: "flow" | "fixed";
  project: MeasurementCacheProjectInfo;
  template: LayoutTemplate;
  /** Measurements keyed by block id (including synthetic adapter blocks). */
  measurements: MeasurementMap;
  stats: {
    measuredBlocks: number;
    projectBlocks: number;
    /** True when every authored block has an entry. */
    complete: boolean;
    generator: string;
  };
}

/** Why a cache was rejected. */
export type MeasurementCacheRejectReason =
  | "not-an-object"
  | "invalid-json"
  | "unsupported-kind"
  | "schema-version"
  | "calibration-version"
  | "template-mismatch"
  | "fingerprint-mismatch"
  | "missing-measurements";

/** Cache validation result. */
export interface MeasurementCacheStatus {
  valid: boolean;
  reason?: MeasurementCacheRejectReason;
  /** The parsed cache when `valid`; undefined otherwise. */
  cache?: MeasurementCache;
}

/** Deterministic JSON with sorted object keys for fingerprints. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
}

/** FNV-1a 64-bit hash rendered as 16 hex characters (browser and Node safe). */
function fnv1a64Hex(value: string): string {
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

/** Canonical, measurement-relevant view of a project (no timestamps/UI cache). */
function measurementSeed(project: Project): unknown {
  return {
    id: project.id,
    title: project.title,
    subtitle: project.subtitle,
    author: project.author ?? null,
    version: project.version ?? null,
    coverImageAssetId: project.coverImageAssetId ?? null,
    settings: {
      pageSize: project.settings.pageSize,
      twoColumn: project.settings.twoColumn,
      theme: project.settings.theme,
      officialLayout: project.settings.officialLayout ?? null,
      headingNumbering: project.settings.headingNumbering ?? false,
      includeTableOfContents: project.settings.includeTableOfContents ?? false,
      includeHeadingEntries: project.settings.includeHeadingEntries ?? false,
      headingLevelScheme: project.settings.headingLevelScheme ?? 1,
      layoutMode: project.settings.layoutMode ?? "flow",
    },
    chapters: project.chapters.map((chapter) => ({
      id: chapter.id,
      kind: chapter.kind ?? "chapter",
      title: chapter.title,
      tocTitle: chapter.tocTitle ?? null,
      english: chapter.english ?? null,
      openingImageAssetId: chapter.openingImageAssetId ?? null,
      blocks: chapter.blocks,
    })),
    assets: project.assets.map((asset) => {
      const size = imageDataUrlSize(asset.dataUrl);
      return {
        id: asset.id,
        name: asset.name,
        mimeType: asset.mimeType,
        bytes: asset.dataUrl.length,
        width: size?.width ?? null,
        height: size?.height ?? null,
      };
    }),
  };
}

/**
 * Fingerprint of everything that can change measured block heights.
 *
 * Includes the project settings that affect the theme/geometry, every block
 * (text, rich runs, spans, image asset ids) and image pixel dimensions. The
 * editor's `updatedAt` timestamp and UI-only fields are excluded so save-only
 * changes do not invalidate a cache.
 *
 * @param project Project whose measurements are cached.
 * @returns Stable 16-character hex fingerprint.
 */
export function projectMeasurementFingerprint(project: Project): string {
  return fnv1a64Hex(stableStringify(measurementSeed(project)));
}

/** Compare the page geometry the measurements were produced for. */
function templateGeometryMatches(cached: LayoutTemplate, current: LayoutTemplate): boolean {
  const same = (left: number, right: number): boolean => Math.abs(left - right) < 0.01;
  return (
    same(cached.page.widthPt, current.page.widthPt)
    && same(cached.page.heightPt, current.page.heightPt)
    && same(cached.page.marginPt.topPt, current.page.marginPt.topPt)
    && same(cached.page.marginPt.bottomPt, current.page.marginPt.bottomPt)
    && same(cached.page.marginPt.leftPt, current.page.marginPt.leftPt)
    && same(cached.page.marginPt.rightPt, current.page.marginPt.rightPt)
    && cached.page.columns === current.page.columns
    && same(cached.page.gutterPt, current.page.gutterPt)
  );
}

/** Count authored blocks in a project. */
function authoredBlockCount(project: Project): number {
  return project.chapters.reduce((sum, chapter) => sum + chapter.blocks.length, 0);
}

/**
 * Wrap a `MeasurementMap` in a versioned cache document.
 *
 * @param project Project the measurements were produced for.
 * @param template Template the measurements were produced with.
 * @param measurements Measured block heights.
 * @param options Block context and generator label.
 * @returns Serializable cache object.
 */
export function createMeasurementCache(
  project: Project,
  template: LayoutTemplate,
  measurements: MeasurementMap,
  options: { blockContext?: "flow" | "fixed"; generator?: string; generatedAt?: string } = {},
): MeasurementCache {
  const measuredBlocks = Object.keys(measurements).length;
  const projectBlocks = authoredBlockCount(project);
  return {
    kind: MEASUREMENT_CACHE_KIND,
    schemaVersion: MEASUREMENT_CACHE_VERSION,
    calibrationVersion: MEASUREMENT_CALIBRATION_VERSION,
    generatedAt: options.generatedAt ?? new Date().toISOString(),
    fingerprint: projectMeasurementFingerprint(project),
    blockContext: options.blockContext ?? "flow",
    project: {
      id: project.id,
      title: project.title,
      updatedAt: project.updatedAt,
      blockCount: projectBlocks,
      chapterCount: project.chapters.length,
      theme: project.settings.theme,
      pageSize: project.settings.pageSize,
      twoColumn: project.settings.twoColumn,
    },
    template,
    measurements,
    stats: {
      measuredBlocks,
      projectBlocks,
      complete: measuredBlocks >= projectBlocks,
      generator: options.generator ?? "scripts/measure-project.ts",
    },
  };
}

/**
 * Parse a cache from a JSON string or an already-decoded value.
 *
 * @param value Cache JSON text or object.
 * @returns The cache when it has the expected shape, otherwise `undefined`.
 */
export function parseMeasurementCache(value: unknown): MeasurementCache | undefined {
  let candidate = value;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return undefined;
    }
  }
  if (candidate === null || typeof candidate !== "object" || Array.isArray(candidate)) return undefined;
  const record = candidate as Record<string, unknown>;
  if (record.kind !== MEASUREMENT_CACHE_KIND) return undefined;
  if (record.schemaVersion !== MEASUREMENT_CACHE_VERSION) return undefined;
  if (record.calibrationVersion !== MEASUREMENT_CALIBRATION_VERSION) return undefined;
  if (typeof record.fingerprint !== "string") return undefined;
  if (record.measurements === null || typeof record.measurements !== "object") return undefined;
  if (record.template === null || typeof record.template !== "object") return undefined;
  if (record.project === null || typeof record.project !== "object") return undefined;
  return record as unknown as MeasurementCache;
}

/**
 * Validate a cache against the current project and template, explaining why it
 * is rejected (version, calibration, geometry or content fingerprint).
 *
 * @param value Cache JSON text or object (missing values return a "missing" result
 *   through `valid: false` with reason `not-an-object`).
 * @param project Current project.
 * @param template Current plan template.
 * @returns Validation status; `cache` is set only when valid.
 */
export function validateMeasurementCache(value: unknown, project: Project, template: LayoutTemplate): MeasurementCacheStatus {
  if (value === undefined || value === null) return { valid: false, reason: "not-an-object" };
  const parsed = parseMeasurementCache(value);
  if (!parsed) {
    if (typeof value === "string") return { valid: false, reason: "invalid-json" };
    const record = value as Record<string, unknown>;
    if (record.kind !== undefined && record.kind !== MEASUREMENT_CACHE_KIND) return { valid: false, reason: "unsupported-kind" };
    if (record.schemaVersion !== undefined && record.schemaVersion !== MEASUREMENT_CACHE_VERSION) return { valid: false, reason: "schema-version" };
    if (record.calibrationVersion !== undefined && record.calibrationVersion !== MEASUREMENT_CALIBRATION_VERSION) return { valid: false, reason: "calibration-version" };
    return { valid: false, reason: "missing-measurements" };
  }
  if (!templateGeometryMatches(parsed.template, template)) return { valid: false, reason: "template-mismatch", cache: parsed };
  if (parsed.fingerprint !== projectMeasurementFingerprint(project)) return { valid: false, reason: "fingerprint-mismatch", cache: parsed };
  return { valid: true, cache: parsed };
}

/** Measurements resolved for plan composition. */
export interface ResolvedProjectMeasurements {
  measurements: MeasurementMap;
  source: "cache" | "mock";
  /** Cache validation status (including rejection reason when mock was used). */
  cacheStatus: MeasurementCacheStatus;
  /** Number of authored blocks filled from the mock because the cache lacked them. */
  missingBlocks: number;
  warnings: string[];
}

/**
 * Resolve plan measurements from a validated cache, falling back to the
 * deterministic mock adapter when the cache is missing, stale or incomplete.
 *
 * A partial cache keeps the cached heights and fills only missing blocks from
 * the mock adapter, recording a warning and the missing count.
 *
 * @param project Current project.
 * @param template Current plan template.
 * @param cacheInput Cache JSON text/object; omit for mock-only behaviour.
 * @param options Additional blocks (adapter synthetic ids) measured by the mock.
 * @returns Measurements plus source/status/warnings for logging and preview labels.
 */
export function resolveProjectMeasurements(
  project: Project,
  template: LayoutTemplate,
  cacheInput?: unknown,
  options: { document?: LayoutDocument; synthetic?: readonly SyntheticLayoutBlockLike[] } = {},
): ResolvedProjectMeasurements {
  const warnings: string[] = [];
  const mockMeasurements = (): MeasurementMap => mockMeasureProject(project, template, { document: options.document, synthetic: options.synthetic });
  if (cacheInput === undefined || cacheInput === null) {
    return { measurements: mockMeasurements(), source: "mock", cacheStatus: { valid: false, reason: "not-an-object" }, missingBlocks: 0, warnings };
  }
  const status = validateMeasurementCache(cacheInput, project, template);
  if (!status.valid || !status.cache) {
    warnings.push(`measurement-cache: fallback to mock (${status.reason ?? "invalid"})`);
    return { measurements: mockMeasurements(), source: "mock", cacheStatus: status, missingBlocks: 0, warnings };
  }
  const cached = status.cache.measurements;
  // Page-break markers carry no height, so they are never measured; every other
  // authored block and adapter synthetic id is expected to have an entry.
  const authored = new Set(project.chapters.flatMap((chapter) => chapter.blocks.filter((block) => block.type !== "pageBreak").map((block) => block.id)));
  const expectedSynthetic = new Set((options.synthetic ?? []).map((entry) => entry.id));
  const missing = [...authored, ...expectedSynthetic].filter((blockId) => cached[blockId] === undefined);
  if (missing.length === 0) {
    warnings.push(`measurement-cache: used ${Object.keys(cached).length} cached blocks (${status.cache.generatedAt}, latex)`);
    return { measurements: cached, source: "cache", cacheStatus: status, missingBlocks: 0, warnings };
  }
  // Fill only missing entries from the mock; the composer emits a
  // measurement-missing diagnostic for anything still absent.
  const mock = mockMeasurements();
  const merged: Record<string, BlockMeasurement> = { ...cached };
  for (const blockId of missing) if (mock[blockId]) merged[blockId] = mock[blockId];
  const stillMissing = missing.filter((blockId) => merged[blockId] === undefined).length;
  warnings.push(`measurement-cache: partial cache (missing ${missing.length} block(s)); filled from mock${stillMissing > 0 ? `, ${stillMissing} still missing` : ""}`);
  return { measurements: merged, source: "cache", cacheStatus: status, missingBlocks: missing.length, warnings };
}
