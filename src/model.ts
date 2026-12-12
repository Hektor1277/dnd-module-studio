/**
 * Layout-engine contracts live in `src/layout/types.ts` (WP1) and are re-exported
 * here so the editor model has a single source of truth for hint types. The
 * dependency is type-only and points model → layout, never the reverse.
 */
import type { LayoutDocument, LayoutHints, LayoutBlock, LayoutBlockKind } from "./layout/types";

export type {
  LayoutHints,
  LayoutSpan,
  LayoutFloat,
  KeepRule,
  BreakBefore,
  BreakAfter,
  LayoutBlock,
  LayoutBlockKind,
  LayoutDocument,
  LayoutDiagnostic,
  LayoutDiagnosticCode,
  PageFrame,
  PagePlan,
  BlockPlacement,
} from "./layout/types";

/** Backend id selected by a project; mirrors WP1's `LayoutBackend["id"]`. */
export type ProjectLayoutBackend = "latex";

export type ThemeName = "storm-isle" | "official-5e";
export type BlockType =
  | "paragraph"
  | "heading"
  | "list"
  | "callout"
  | "table"
  | "statBlock"
  | "image"
  | "pageBreak"
  | "divider"
  | "toc";

export type Span = "column" | "full";
export type Placement = "here" | "top" | "bottom" | "newPage";
export type CalloutMarker =
  | "none"
  | "circle-filled"
  | "circle-outline"
  | "square-filled"
  | "square-outline"
  | "triangle-filled"
  | "triangle-outline";
export type ImageLayout =
  | "column-inline"
  | "column-top"
  | "span-inline"
  | "span-wide"
  | "span-top"
  | "half-page"
  | "page-top"
  | "character-inline";

export type ImagePositionMode = "flow" | "absolute";
export type ImageWidth = "narrow" | "column" | "wide" | "full";

/** Inline character formatting shared by every authored text field. */
export type InlineMark = "bold" | "italic" | "underline" | "strike";

/** Theme colour tokens that can be applied to a run of text. */
export type InlineColor = "wine" | "ink" | "blue" | "gold" | "sand";

/**
 * Font-size presets for a run. `md` is the body default and is never stored as
 * an override; the other presets scale relative to the surrounding text.
 */
export type InlineSize = "sm" | "md" | "lg" | "xl";

/** A run of text with its inline formatting. Runs concatenate to the plain field value. */
export interface InlineRun {
  text: string;
  /** Canonical order: bold, italic, underline, strike. */
  marks?: (InlineMark | "regular")[];
  color?: InlineColor;
  size?: InlineSize;
}

/** Structured inline runs; empty means "no formatting". */
export type RichText = InlineRun[];

/**
 * Inline formatting stored per authored field path, e.g. `text`, `title`,
 * `items[0]`, `rows[1][2]`, `lines[0].label`, `actions[0].text`.
 *
 * The block keeps every authored field as plain text for compatibility with old
 * projects, search and export; this map only carries the extra formatting.
 */
export type RichTextFields = Record<string, RichText>;

export const inlineColors: Readonly<Record<InlineColor, { label: string; hex: string }>> = {
  wine: { label: "酒红", hex: "#80122f" },
  ink: { label: "墨黑", hex: "#000000" },
  blue: { label: "深蓝", hex: "#1e4d78" },
  gold: { label: "金色", hex: "#b79c61" },
  sand: { label: "沙色", hex: "#efcfb6" },
};

export const inlineSizes: Readonly<Record<InlineSize, { label: string; em: number; pt: number; leadingPt: number }>> = {
  sm: { label: "小", em: 0.85, pt: 7.5, leadingPt: 9.5 },
  md: { label: "正文", em: 1, pt: 8.5, leadingPt: 18 },
  lg: { label: "大", em: 1.18, pt: 10, leadingPt: 12 },
  xl: { label: "特大", em: 1.4, pt: 12, leadingPt: 14.5 },
};

/** Canonical mark order so equal formatting normalizes to the same run. */
export const inlineMarkOrder: readonly InlineMark[] = ["bold", "italic", "underline", "strike"];

export interface BaseBlock {
  id: string;
  type: BlockType;
  keepTogether?: boolean;
  /** Left indent in millimetres. Missing/0 means "no indent". */
  indentMm?: number;
  /** First line flush-left, following lines indented (hanging indent). */
  hangingIndent?: boolean;
  /** Inline formatting overlays keyed by field path; absent for unformatted text. */
  rich?: RichTextFields;
  /**
   * Semantic page-layout hints consumed by the layout composer and the content
   * preview. They never carry coordinates; legacy `span`, `placement` and
   * `keepTogether` stay supported and are kept in sync by `withLayoutHints`.
   */
  layoutHints?: LayoutHints;
}

export interface ParagraphBlock extends BaseBlock {
  type: "paragraph";
  text: string;
}

/** Editor heading levels: module title, chapter, section, subsection, sub-subsection. */
export type HeadingLevel = 0 | 1 | 2 | 3 | 4;

/** Line style of a heading's long underline rule. */
export type UnderlineStyle = "solid" | "dashed" | "dotted";

export interface HeadingUnderline {
  enabled: boolean;
  thicknessPt: number;
  color: InlineColor;
  style: UnderlineStyle;
}

/**
 * Default heading rules measured from the reference PDF (theme task-15): only
 * the 条 (H3) level carries a long golden rule; H0/H1/H2/H4 are plain. The
 * values are the theme's defaults, so the content preview and the compiled PDF
 * agree for headings without per-block overrides.
 */
export const headingUnderlineDefaults: Readonly<Record<HeadingLevel, HeadingUnderline>> = {
  0: { enabled: false, thicknessPt: 1, color: "gold", style: "solid" },
  1: { enabled: false, thicknessPt: 1, color: "gold", style: "solid" },
  2: { enabled: false, thicknessPt: 1, color: "gold", style: "solid" },
  3: { enabled: true, thicknessPt: 1, color: "gold", style: "solid" },
  4: { enabled: false, thicknessPt: 1, color: "gold", style: "solid" },
};

/**
 * Gap between the heading text's ink bottom and its rule, in points, matching the
 * theme's `rule-gap` default. The preview and `\DNDHeadingStyled` share it.
 */
export const headingUnderlineRuleGapPt = 1.9;

export interface HeadingBlock extends BaseBlock {
  type: "heading";
  level: HeadingLevel;
  text: string;
  english?: string;
  /** Partial override of the level's default underline; absent means "use the default". */
  underline?: Partial<HeadingUnderline>;
}

/** Editor labels for the five heading levels. */
export const headingLevelLabels: Readonly<Record<HeadingLevel, string>> = {
  0: "模组标题",
  1: "章标题",
  2: "节标题",
  3: "条标题",
  4: "款标题",
};

export function headingLevelLabel(level: HeadingLevel): string {
  return headingLevelLabels[level];
}

/** Merge a heading's underline override with the level default. */
export function resolveHeadingUnderline(block: Pick<HeadingBlock, "level" | "underline">): HeadingUnderline {
  return { ...headingUnderlineDefaults[block.level], ...block.underline };
}

/** True when the block carries its own underline override instead of the level default. */
export function hasCustomHeadingUnderline(block: Pick<HeadingBlock, "underline">): boolean {
  return Boolean(block.underline && Object.keys(block.underline).length > 0);
}

export const chapterOpeningImageMaxHeightMm = 92;

export interface ListBlock extends BaseBlock {
  type: "list";
  ordered: boolean;
  items: string[];
}

export interface CalloutBlock extends BaseBlock {
  type: "callout";
  variant: "readAloud" | "dmNote" | "important" | "warning" | "story";
  title: string;
  text: string;
  span: Span;
  placement: Placement;
  marker?: CalloutMarker;
}

export const calloutMarkerDefaults: Readonly<Record<CalloutBlock["variant"], CalloutMarker>> = {
  readAloud: "circle-filled",
  dmNote: "triangle-filled",
  important: "none",
  warning: "square-outline",
  story: "circle-outline",
};

export function resolveCalloutMarker(block: CalloutBlock): CalloutMarker {
  return block.marker ?? calloutMarkerDefaults[block.variant];
}

export interface TableBlock extends BaseBlock {
  type: "table";
  headers: string[];
  rows: string[][];
  span: Span;
  /** Optional table caption. Empty or missing means "no caption". */
  caption?: string;
}

export type StatFieldGroup = "core" | "other";

export interface StatField {
  sheetField?: import("./creatureSheet").SheetField;
  label: string;
  value: string;
  group?: StatFieldGroup;
}

export function defaultStatFieldGroup(label: string, theme: ThemeName): StatFieldGroup {
  if (theme === "official-5e") return "core";
  const normalized = label.replace(/[：:\s_()-]/g, "").toLowerCase();
  return /^(护甲等级|护甲|ac|armorclass|生命值|hp|hitpoints|速度|speed)$/.test(normalized) ? "core" : "other";
}

export function resolveStatFieldGroup(field: StatField, theme: ThemeName): StatFieldGroup {
  return field.group === "core" || field.group === "other" ? field.group : defaultStatFieldGroup(field.label, theme);
}

export interface StatBlock extends BaseBlock {
  sheet?: import("./creatureSheet").CreatureSheet;
  type: "statBlock";
  name: string;
  english?: string;
  creatureType?: string;
  lines: StatField[];
  /** Optional six-score row used by official-style creature entries. */
  abilities?: Array<{ label: string; value: string }>;
  actions: StatAction[];
  span: Span;
}

export interface StatAction {
  name: string;
  text: string;
  kind?: StatActionKind;
  uses?: string;
  roll?: string;
  formula?: string;
}

export type StatActionKind = "trait" | "action" | "reaction" | "legendary";

export interface ImageAsset {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
  credit?: string;
}

/** The project asset index is shared by rendering, archives, and native compilation. */
export function assetFileName(asset: Pick<ImageAsset, "id" | "name" | "mimeType">, index: number): string {
  const mime = asset.mimeType.toLowerCase();
  const extension = mime === "image/jpeg"
    ? "jpg"
    : mime === "image/png"
      ? "png"
      : mime === "image/webp"
        ? "webp"
        : mime === "image/svg+xml"
          ? "svg"
          : mime === "application/pdf"
            ? "pdf"
            : asset.name.split(".").pop()?.replace(/[^a-zA-Z0-9]/g, "").toLowerCase() || "bin";
  return `asset-${index}.${extension}`;
}

export interface ImageBlock extends BaseBlock {
  type: "image";
  assetId: string;
  layout: ImageLayout;
  placement: Placement;
  width: ImageWidth;
  maxHeight?: number;
  fit: "contain" | "cover";
  alignment: "left" | "center" | "right";
  caption: string;
  altText: string;
  edgeStyle: "none" | "line" | "shadow";
  /** Cross-column image bleeds through the page margins (normal top-page art). */
  bleed?: boolean;
  /**
   * Source-order policy for images that may be deferred by TeX floats. Reflow
   * is the default for dense pages. Strict order remains an explicit option.
   */
  reflow?: "strict" | "allow";
  /** Flow is the safe default; absolute places an image by A4 page coordinates. */
  positionMode?: ImagePositionMode;
  /** Percentage of the selected flow-width preset. */
  scalePercent?: number;
  /** Fine adjustment in millimetres when positionMode is flow. */
  offsetXmm?: number;
  offsetYmm?: number;
  /** A4 page coordinates and size for positionMode = absolute. */
  pageXmm?: number;
  pageYmm?: number;
  widthMm?: number;
  heightMm?: number;
}

export interface ImageLayoutDefaults {
  placement: Placement;
  width: ImageWidth;
  maxHeight: number;
  fit: "contain" | "cover";
  alignment: "left" | "center" | "right";
  edgeStyle: "none" | "line" | "shadow";
  /** Cross-column image bleeds through the page margins (normal top-page art). */
  bleed?: boolean;
  reflow: "strict" | "allow";
  positionMode: ImagePositionMode;
  scalePercent: number;
  offsetXmm: number;
  offsetYmm: number;
  pageXmm: number;
  pageYmm: number;
  widthMm: number;
  heightMm?: number;
}

/**
 * Storm-isle defaults are distilled from the reference module's recurring
 * image treatments. They are starting points only and remain editable.
 */
export const imageLayoutDefaults: Readonly<Record<ImageLayout, ImageLayoutDefaults>> = {
  "column-inline": { placement: "here", width: "column", maxHeight: 88, fit: "contain", alignment: "center", edgeStyle: "line", reflow: "allow", positionMode: "flow", scalePercent: 100, offsetXmm: 0, offsetYmm: 2, pageXmm: 20, pageYmm: 46, widthMm: 80 },
  "column-top": { placement: "top", width: "column", maxHeight: 88, fit: "contain", alignment: "center", edgeStyle: "line", reflow: "allow", positionMode: "flow", scalePercent: 100, offsetXmm: 0, offsetYmm: 0, pageXmm: 20, pageYmm: 20, widthMm: 80 },
  "span-inline": { placement: "here", width: "full", maxHeight: 108, fit: "contain", alignment: "center", edgeStyle: "line", reflow: "allow", positionMode: "flow", scalePercent: 100, offsetXmm: 0, offsetYmm: 3, pageXmm: 20, pageYmm: 54, widthMm: 170 },
  "span-wide": { placement: "here", width: "full", maxHeight: 108, fit: "contain", alignment: "center", edgeStyle: "line", reflow: "allow", positionMode: "flow", scalePercent: 108, offsetXmm: 0, offsetYmm: 3, pageXmm: 20, pageYmm: 54, widthMm: 185 },
  "span-top": { placement: "top", width: "full", maxHeight: 108, fit: "contain", alignment: "center", edgeStyle: "line", reflow: "allow", positionMode: "flow", scalePercent: 100, offsetXmm: 0, offsetYmm: 0, pageXmm: 20, pageYmm: 20, widthMm: 170 },
  "half-page": { placement: "here", width: "full", maxHeight: 124, fit: "contain", alignment: "center", edgeStyle: "line", reflow: "allow", positionMode: "flow", scalePercent: 100, offsetXmm: 0, offsetYmm: 4, pageXmm: 20, pageYmm: 76, widthMm: 170, heightMm: 124 },
  "page-top": { placement: "newPage", width: "full", maxHeight: 190, fit: "contain", alignment: "center", edgeStyle: "none", reflow: "allow", positionMode: "flow", scalePercent: 100, offsetXmm: 0, offsetYmm: 0, pageXmm: 0, pageYmm: 0, widthMm: 210, heightMm: 190 },
  "character-inline": { placement: "here", width: "narrow", maxHeight: 100, fit: "contain", alignment: "right", edgeStyle: "none", reflow: "allow", positionMode: "flow", scalePercent: 100, offsetXmm: 1, offsetYmm: -2, pageXmm: 132, pageYmm: 70, widthMm: 52, heightMm: 100 },
};

/** Resolve omitted fields from projects created before image fine adjustment. */
export function resolveImageLayout(block: ImageBlock): ImageLayoutDefaults {
  const defaults = imageLayoutDefaults[block.layout];
  return {
    ...defaults,
    placement: block.placement ?? defaults.placement,
    width: block.width ?? defaults.width,
    maxHeight: block.maxHeight ?? defaults.maxHeight,
    fit: block.fit ?? defaults.fit,
    alignment: block.alignment ?? defaults.alignment,
    edgeStyle: block.edgeStyle ?? defaults.edgeStyle,
    reflow: block.reflow ?? defaults.reflow,
    positionMode: block.positionMode ?? defaults.positionMode,
    scalePercent: block.scalePercent ?? defaults.scalePercent,
    offsetXmm: block.offsetXmm ?? defaults.offsetXmm,
    offsetYmm: block.offsetYmm ?? defaults.offsetYmm,
    pageXmm: block.pageXmm ?? defaults.pageXmm,
    pageYmm: block.pageYmm ?? defaults.pageYmm,
    widthMm: block.widthMm ?? defaults.widthMm,
    heightMm: block.heightMm ?? defaults.heightMm,
  };
}

export function createImageBlock(assetId: string, altText: string, layout: ImageLayout = "column-inline"): ImageBlock {
  return {
    id: createId("image"),
    type: "image",
    assetId,
    layout,
    ...imageLayoutDefaults[layout],
    caption: "",
    altText,
  };
}

export function imageSpansColumns(layout: ImageLayout): boolean {
  return ["span-inline", "span-wide", "span-top", "half-page", "page-top"].includes(layout);
}

export function pageDimensions(pageSize: Project["settings"]["pageSize"]) {
  return pageSize === "letter" ? { width: 215.9, height: 279.4 } : { width: 210, height: 297 };
}

/** Shared bounds for HTML and PDF, including projects imported from older editors. */
export function imageRenderSettings(block: ImageBlock, pageSize: Project["settings"]["pageSize"]) {
  const settings = resolveImageLayout(block);
  const page = pageDimensions(pageSize);
  const bound = (value: number | undefined, fallback: number, min: number, max: number) =>
    Math.min(max, Math.max(min, Number.isFinite(value) ? value! : fallback));
  const pageXmm = bound(settings.pageXmm, 20, 0, page.width - 10);
  const pageYmm = bound(settings.pageYmm, 46, 0, page.height - 10);
  return { ...settings, pageXmm, pageYmm,
    widthMm: bound(settings.widthMm, 80, 10, page.width - pageXmm),
    heightMm: settings.heightMm && settings.heightMm > 0 ? bound(settings.heightMm, 0, 5, page.height - pageYmm) : undefined,
    maxHeight: bound(settings.maxHeight, 0, 0, 260),
    offsetXmm: bound(settings.offsetXmm, 0, -50, 50),
    offsetYmm: bound(settings.offsetYmm, 0, -50, 50),
  };
}

export function imageWidthFactor(block: ImageBlock): number {
  const settings = resolveImageLayout(block);
  const factors = imageSpansColumns(block.layout)
    ? { narrow: 0.48, column: 0.64, wide: 0.82, full: block.layout === "span-wide" ? 1.08 : 0.98 }
    : { narrow: 0.65, column: 1, wide: 1, full: 1 };
  const scale = Number.isFinite(settings.scalePercent) ? Math.min(300, Math.max(10, settings.scalePercent)) : 100;
  return factors[settings.width] * scale / 100;
}

export function applyImageLayoutPreset(block: ImageBlock, layout: ImageLayout): ImageBlock {
  return { ...block, layout, ...imageLayoutDefaults[layout] };
}

export interface PageBreakBlock extends BaseBlock {
  type: "pageBreak";
}

/** Semantic divider colours. Keys map to the theme's colour tokens. */
export const dividerColors = {
  gold: { label: "金色", token: "dndgold" },
  wine: { label: "酒红", token: "dndwine" },
  blue: { label: "深蓝", token: "dndblue" },
  ink: { label: "墨黑", token: "dndink" },
  sand: { label: "沙色", token: "dndsand" },
} as const;

/**
 * How a divider fades along its length. `solid` is the default so a divider looks
 * the same as it did before these options existed.
 *
 * `fade-both` means "solid through the middle, fading towards both ends": the
 * earlier opaque-ends variant looked nearly identical in print, so the two were
 * merged into one option rather than offering a choice that cannot be told apart.
 */
export const dividerStyles = {
  solid: { label: "无渐变" },
  "fade-right": { label: "向右渐变" },
  "fade-left": { label: "向左渐变" },
  "fade-both": { label: "双向渐变" },
} as const;

export type DividerColor = keyof typeof dividerColors;
export type DividerStyle = keyof typeof dividerStyles;

export interface DividerBlock extends BaseBlock {
  type: "divider";
  /** Defaults resolve to the golden rule the theme used before this was editable. */
  color?: DividerColor;
  /** Line weight in points, clamped when rendered. */
  thicknessPt?: number;
  style?: DividerStyle;
}

export const dividerDefaults = {
  color: "gold" as DividerColor,
  thicknessPt: 0.7,
  style: "solid" as DividerStyle,
};

export function resolveDivider(block: DividerBlock): { color: DividerColor; thicknessPt: number; style: DividerStyle } {
  return {
    color: block.color ?? dividerDefaults.color,
    thicknessPt: Math.min(4, Math.max(0.2, block.thicknessPt ?? dividerDefaults.thicknessPt)),
    style: block.style ?? dividerDefaults.style,
  };
}

/**
 * Placeholder for the automatic table of contents. Only a front matter chapter
 * may contain it, exactly once, as its final block: the renderer turns it into
 * the generated contents and the editor never asks the user to fill it in.
 */
export interface TocBlock extends BaseBlock {
  type: "toc";
}

export function createTocBlock(): TocBlock {
  return { id: createId("toc"), type: "toc" };
}

export type Block =
  | ParagraphBlock
  | HeadingBlock
  | ListBlock
  | CalloutBlock
  | TableBlock
  | StatBlock
  | ImageBlock
  | PageBreakBlock
  | DividerBlock
  | TocBlock;

// ---------------------------------------------------------------------------
// Inline rich text
//
// Every authored text field keeps its plain string so old projects, search,
// validation and export stay unchanged. A block's optional `rich` map stores
// structured runs per field path (`text`, `title`, `items[0]`, `rows[1][2]`,
// `lines[0].label`, `actions[0].text`, …); the runs always concatenate to the
// plain value. The renderer/preview use the runs, everything else uses plain.
// ---------------------------------------------------------------------------

/** Convert a plain field value to a single unformatted run. */
export function plainToRuns(text: string): RichText {
  return text ? [{ text }] : [];
}

/** Concatenate run text back to the plain field value. */
export function runsToPlain(runs: RichText): string {
  return runs.map((run) => run.text).join("");
}

function canonicalMarks(marks: InlineRun["marks"]): InlineRun["marks"] {
  if (!marks?.length) return undefined;
  const ordered: NonNullable<InlineRun["marks"]> = inlineMarkOrder.filter((mark) => marks.includes(mark));
  if (marks.includes("regular") && !marks.includes("bold")) ordered.push("regular");
  return ordered.length ? [...ordered] : undefined;
}

function sameRunStyle(left: InlineRun, right: InlineRun): boolean {
  const leftMarks = canonicalMarks(left.marks) ?? [];
  const rightMarks = canonicalMarks(right.marks) ?? [];
  return leftMarks.join() === rightMarks.join()
    && (left.color ?? "") === (right.color ?? "")
    && (left.size ?? "md") === (right.size ?? "md");
}

/**
 * Drop empty runs, canonicalize mark order and merge adjacent runs with equal
 * style. `md` is the default size and is not stored as an override.
 *
 * @param runs Runs to normalize.
 * @returns Normalized runs; empty array means "no formatting".
 */
export function normalizeRuns(runs: RichText): RichText {
  const normalized: RichText = [];
  for (const run of runs) {
    if (!run.text) continue;
    const marks = canonicalMarks(run.marks);
    const size = run.size && run.size !== "md" ? run.size : undefined;
    const next: InlineRun = { text: run.text, ...(marks ? { marks } : {}), ...(run.color ? { color: run.color } : {}), ...(size ? { size } : {}) };
    const previous = normalized.at(-1);
    if (previous && sameRunStyle(previous, next)) previous.text += next.text;
    else normalized.push(next);
  }
  return normalized;
}

/** True when the runs carry no formatting and can be stored as plain text only. */
export function runsArePlain(runs: RichText): boolean {
  return normalizeRuns(runs).every((run) => !run.marks?.length && !run.color && (!run.size || run.size === "md"));
}

/** Structural equality of two run lists, ignoring empty runs and run boundaries. */
export function runsEqual(left: RichText, right: RichText): boolean {
  const a = normalizeRuns(left);
  const b = normalizeRuns(right);
  return a.length === b.length && a.every((run, index) => run.text === b[index].text && sameRunStyle(run, b[index]));
}

interface StyledChar {
  char: string;
  marks: NonNullable<InlineRun["marks"]>;
  color?: InlineColor;
  size?: InlineSize;
}

/** Expand runs to per-character styles; offsets match textarea selection indices (UTF-16 units). */
function toStyledChars(runs: RichText): StyledChar[] {
  const chars: StyledChar[] = [];
  for (const run of normalizeRuns(runs)) {
    const marks = canonicalMarks(run.marks) ?? [];
    for (const char of run.text.split("")) chars.push({ char, marks: [...marks], color: run.color, size: run.size });
  }
  return chars;
}

function fromStyledChars(chars: StyledChar[]): RichText {
  return normalizeRuns(chars.map(({ char, marks, color, size }) => ({ text: char, ...(marks.length ? { marks } : {}), ...(color ? { color } : {}), ...(size ? { size } : {}) })));
}

/** Inline formatting snapshot used by the toolbar. */
export interface InlineFormatting {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  color?: InlineColor;
  size: InlineSize;
}

const defaultFormatting: InlineFormatting = { bold: false, italic: false, underline: false, strike: false, size: "md" };

function formattingOfChars(chars: StyledChar[], defaultBold: boolean): InlineFormatting {
  if (!chars.length) return { ...defaultFormatting, bold: defaultBold };
  const has = (mark: InlineMark) => chars.every((character) => character.marks.includes(mark));
  const colors = new Set(chars.map((character) => character.color ?? ""));
  const sizes = new Set(chars.map((character) => character.size ?? "md"));
  return {
    bold: chars.every((c) => c.marks.includes("bold") || (defaultBold && !c.marks.includes("regular"))),
    italic: has("italic"),
    underline: has("underline"),
    strike: has("strike"),
    color: colors.size === 1 ? (chars[0].color ?? undefined) : undefined,
    size: sizes.size === 1 ? (chars[0].size ?? "md") : "md",
  };
}

/** Formatting of the character at `index`, used for a collapsed caret. */
export function formattingAt(runs: RichText, index: number, defaultBold = false): InlineFormatting {
  const chars = toStyledChars(runs);
  if (!chars.length) return { ...defaultFormatting, bold: defaultBold };
  const clamped = Math.max(0, Math.min(chars.length - 1, index));
  return formattingOfChars([chars[clamped]], defaultBold);
}

/** Formatting shared by every character in `[start, end)`; mixed values fall back to defaults. */
export function formattingInRange(runs: RichText, start: number, end: number, defaultBold = false): InlineFormatting {
  const chars = toStyledChars(runs);
  if (!chars.length) return { ...defaultFormatting, bold: defaultBold };
  const from = Math.max(0, Math.min(chars.length, start));
  const to = Math.max(from, Math.min(chars.length, end));
  if (to === from) return formattingAt(runs, from, defaultBold);
  return formattingOfChars(chars.slice(from, to), defaultBold);
}

/** A formatting change applied to the current selection (or to pending typed text). */
export interface InlineFormatPatch {
  /** Toggle a character mark over the range. */
  mark?: InlineMark;
  /** Set a colour, or `null` to clear it back to the theme default. */
  color?: InlineColor | null;
  /** Set a size preset; `md` clears the override. */
  size?: InlineSize;
}

/**
 * Apply a formatting patch to `[start, end)`.
 *
 * Marks toggle: when every character in the range already has the mark it is
 * removed, otherwise it is added. Colours and sizes are set/cleared directly.
 *
 * @param runs Runs being edited.
 * @param start Inclusive selection start (textarea index).
 * @param end Exclusive selection end (textarea index).
 * @param patch Formatting change to apply.
 * @returns New normalized runs.
 */
export function applyInlineFormatting(runs: RichText, start: number, end: number, patch: InlineFormatPatch, defaultBold = false): RichText {
  const chars = toStyledChars(runs);
  const from = Math.max(0, Math.min(chars.length, start));
  const to = Math.max(from, Math.min(chars.length, end));
  if (to === from) return normalizeRuns(runs);
  const range = chars.slice(from, to);
  let addMark = true;
  if (patch.mark === "bold") addMark = !formattingOfChars(range, defaultBold).bold;
  else if (patch.mark) addMark = !range.every((character) => character.marks.includes(patch.mark!));
  for (const character of range) {
    if (patch.mark) {
      const without = character.marks.filter((mark) => mark !== patch.mark && !(patch.mark === "bold" && mark === "regular"));
      if (addMark) without.push(patch.mark);
      else if (patch.mark === "bold" && defaultBold) without.push("regular");
      character.marks = canonicalMarks(without) ?? [];
    }
    if (patch.color !== undefined) character.color = patch.color ?? undefined;
    if (patch.size !== undefined) character.size = patch.size === "md" ? undefined : patch.size;
  }
  return fromStyledChars(chars);
}

/** Result of keeping run formatting in sync after a textarea edit. */
export interface TextEditRunsResult {
  runs: RichText;
  /** Start of the inserted/replaced text in the new plain value. */
  insertedStart: number;
  /** End of the inserted/replaced text in the new plain value. */
  insertedEnd: number;
}

function commonPrefixLength(left: string, right: string): number {
  const limit = Math.min(left.length, right.length);
  let index = 0;
  while (index < limit && left[index] === right[index]) index += 1;
  return index;
}

function commonSuffixLength(left: string, right: string, prefix: number): number {
  const limit = Math.min(left.length - prefix, right.length - prefix);
  let index = 0;
  while (index < limit && left[left.length - 1 - index] === right[right.length - 1 - index]) index += 1;
  return index;
}

/**
 * Adjust run offsets after the user edits the plain value.
 *
 * Newly typed text inherits the formatting of the character before the edit (or
 * after it at the start of the field); text around the edit keeps its marks. The
 * caller can then apply pending toolbar formatting to `[insertedStart, insertedEnd)`.
 *
 * @param oldRuns Runs before the edit.
 * @param oldPlain Plain value before the edit.
 * @param newPlain Plain value after the edit.
 * @returns Runs adjusted to the new plain value and the inserted range.
 */
export function runsAfterTextEdit(oldRuns: RichText, oldPlain: string, newPlain: string): TextEditRunsResult {
  if (oldPlain === newPlain) return { runs: normalizeRuns(oldRuns), insertedStart: 0, insertedEnd: 0 };
  const baseRuns = runsToPlain(oldRuns) === oldPlain ? oldRuns : plainToRuns(oldPlain);
  const chars = toStyledChars(baseRuns);
  const prefix = commonPrefixLength(oldPlain, newPlain);
  const suffix = commonSuffixLength(oldPlain, newPlain, prefix);
  const insertedText = newPlain.slice(prefix, newPlain.length - suffix);
  const neighbour = chars[prefix - 1] ?? chars[oldPlain.length - suffix];
  const inherited: StyledChar = neighbour
    ? { char: "", marks: [...neighbour.marks], color: neighbour.color, size: neighbour.size }
    : { char: "", marks: [] };
  const inserted: StyledChar[] = insertedText.split("").map((char) => ({ char, marks: [...inherited.marks], color: inherited.color, size: inherited.size }));
  const nextChars = [...chars.slice(0, prefix), ...inserted, ...chars.slice(oldPlain.length - suffix)];
  return { runs: fromStyledChars(nextChars), insertedStart: prefix, insertedEnd: prefix + insertedText.length };
}

// ---------------------------------------------------------------------------
// Rich text field paths
// ---------------------------------------------------------------------------

const listItemPath = /^items\[(\d+)\]$/;
const tableHeaderPath = /^headers\[(\d+)\]$/;
const tableCellPath = /^rows\[(\d+)\]\[(\d+)\]$/;
const statLinePath = /^(lines|abilities)\[(\d+)\]\.(label|value)$/;
const statActionPath = /^actions\[(\d+)\]\.(name|text|uses|roll|formula)$/;

/** All text field paths a block can carry, in document order. */
export function blockRichFieldPaths(block: Block): string[] {
  switch (block.type) {
    case "paragraph": return ["text"];
    case "heading": return ["text", "english"];
    case "list": return block.items.map((_, index) => `items[${index}]`);
    case "callout": return ["title", "text"];
    case "table":
      return ["caption", ...block.headers.map((_, index) => `headers[${index}]`), ...block.rows.flatMap((row, rowIndex) => row.map((_, columnIndex) => `rows[${rowIndex}][${columnIndex}]`))];
    case "statBlock":
      return [
        "name", "english", "creatureType",
        ...block.lines.map((_, index) => `lines[${index}].label`),
        ...block.lines.map((_, index) => `lines[${index}].value`),
        ...(block.abilities ?? []).map((_, index) => `abilities[${index}].label`),
        ...(block.abilities ?? []).map((_, index) => `abilities[${index}].value`),
        ...block.actions.map((_, index) => `actions[${index}].name`),
        ...block.actions.map((_, index) => `actions[${index}].text`),
        ...block.actions.flatMap((action, index) => [
          ...(action.uses !== undefined ? [`actions[${index}].uses`] : []),
          ...(action.roll !== undefined ? [`actions[${index}].roll`] : []),
          ...(action.formula !== undefined ? [`actions[${index}].formula`] : []),
        ]),
      ];
    case "image": return ["caption"];
    default: return [];
  }
}

/** Plain value of a text field path, or undefined when the path does not exist on the block. */
export function richFieldPlain(block: Block, path: string): string | undefined {
  const itemIndex = listItemPath.exec(path);
  if (itemIndex) return block.type === "list" ? block.items[Number(itemIndex[1])] : undefined;
  if (path === "text") {
    if (block.type === "paragraph" || block.type === "heading" || block.type === "callout") return block.text;
    return undefined;
  }
  if (path === "title") return block.type === "callout" ? block.title : undefined;
  if (path === "caption") return block.type === "table" || block.type === "image" ? block.caption : undefined;
  if (path === "name") return block.type === "statBlock" ? block.name : undefined;
  if (path === "english") return block.type === "heading" || block.type === "statBlock" ? block.english : undefined;
  if (path === "creatureType") return block.type === "statBlock" ? block.creatureType : undefined;
  const header = tableHeaderPath.exec(path);
  if (header) return block.type === "table" ? block.headers[Number(header[1])] : undefined;
  const cell = tableCellPath.exec(path);
  if (cell) return block.type === "table" ? block.rows[Number(cell[1])]?.[Number(cell[2])] : undefined;
  const line = statLinePath.exec(path);
  if (line) {
    if (block.type !== "statBlock") return undefined;
    const entry = line[1] === "lines" ? block.lines[Number(line[2])] : block.abilities?.[Number(line[2])];
    return entry ? entry[line[3] as "label" | "value"] : undefined;
  }
  const action = statActionPath.exec(path);
  if (action) {
    if (block.type !== "statBlock") return undefined;
    const entry = block.actions[Number(action[1])];
    return entry ? entry[action[2] as "name" | "text" | "uses" | "roll" | "formula"] : undefined;
  }
  return undefined;
}

/** Copy of the block with one plain text field replaced; unknown paths return the block unchanged. */
export function setRichFieldPlain(block: Block, path: string, plain: string): Block {
  const itemIndex = listItemPath.exec(path);
  if (itemIndex && block.type === "list") return { ...block, items: block.items.map((item, index) => index === Number(itemIndex[1]) ? plain : item) };
  if (path === "text" && (block.type === "paragraph" || block.type === "heading" || block.type === "callout")) return { ...block, text: plain };
  if (path === "title" && block.type === "callout") return { ...block, title: plain };
  if (path === "caption" && (block.type === "table" || block.type === "image")) return { ...block, caption: plain };
  if (path === "name" && block.type === "statBlock") return { ...block, name: plain };
  if (path === "english" && block.type === "heading") return { ...block, english: plain };
  if (path === "english" && block.type === "statBlock") return { ...block, english: plain };
  if (path === "creatureType" && block.type === "statBlock") return { ...block, creatureType: plain };
  const header = tableHeaderPath.exec(path);
  if (header && block.type === "table") {
    const index = Number(header[1]);
    return { ...block, headers: block.headers.map((headerText, headerIndex) => headerIndex === index ? plain : headerText) };
  }
  const cell = tableCellPath.exec(path);
  if (cell && block.type === "table") {
    const [rowIndex, columnIndex] = [Number(cell[1]), Number(cell[2])];
    return { ...block, rows: block.rows.map((row, index) => index === rowIndex ? row.map((value, cellIndex) => cellIndex === columnIndex ? plain : value) : row) };
  }
  const line = statLinePath.exec(path);
  if (line && block.type === "statBlock") {
    const index = Number(line[2]);
    const key = line[3] as "label" | "value";
    if (line[1] === "lines") return { ...block, lines: block.lines.map((entry, entryIndex) => entryIndex === index ? { ...entry, [key]: plain } : entry) };
    return { ...block, abilities: (block.abilities ?? []).map((entry, entryIndex) => entryIndex === index ? { ...entry, [key]: plain } : entry) };
  }
  const action = statActionPath.exec(path);
  if (action && block.type === "statBlock") {
    const index = Number(action[1]);
    const key = action[2] as "name" | "text" | "uses" | "roll" | "formula";
    return { ...block, actions: block.actions.map((entry, entryIndex) => entryIndex === index ? { ...entry, [key]: plain } : entry) };
  }
  return block;
}

/** True when the text field path exists on the block. */
export function isRichFieldPath(block: Block, path: string): boolean {
  return blockRichFieldPaths(block).includes(path);
}

/**
 * Runs for a field: the stored overlay when it is in sync with the plain value,
 * otherwise one unformatted run per plain character sequence.
 */
/** Fixed ability order used by the editor, preview, HTML and LaTeX renders. */
export const statAbilityLabels = ["力量", "敏捷", "体质", "智力", "感知", "魅力"] as const;

/**
 * Project one ability slot per fixed stat dimension.
 *
 * Existing values are preserved by position; labels always come from the fixed
 * order so a stat block cannot gain or lose dimensions across the three backends.
 *
 * @param block Stat block to normalize.
 * @returns Exactly six ability label/value pairs.
 */
export function statAbilities(block: StatBlock): { label: string; value: string }[] {
  return statAbilityLabels.map((label, index) => ({ label, value: block.abilities?.[index]?.value ?? "" }));
}

/** One rendered line inside a text field (paragraphs, lists and blank lines). */
export type RichFlowLineKind = "paragraph" | "unordered" | "ordered" | "blank";

/** A parsed line of a rich text field with the runs covering exactly that line. */
export interface RichFlowLine {
  kind: RichFlowLineKind;
  text: string;
  runs: RichText;
}

/** Slice rich runs to [start, end) without splitting formatting. */
export function sliceRichRuns(runs: RichText, start: number, end: number): RichText {
  const out: RichText = [];
  let offset = 0;
  for (const run of runs) {
    const runStart = offset;
    const runEnd = offset + run.text.length;
    offset = runEnd;
    const from = Math.max(start, runStart);
    const to = Math.min(end, runEnd);
    if (to <= from) continue;
    out.push({ ...run, text: run.text.slice(from - runStart, to - runStart) });
  }
  return normalizeRuns(out);
}

/**
 * Split a rich text field into natural paragraphs, blank lines and list items.
 *
 * A line starting with `- ` / `* ` / `• ` is an unordered item and one starting
 * with `1. ` / `1) ` is an ordered item; every other non-empty line is a
 * paragraph. Runs are sliced to the line so formatting follows the text.
 *
 * @param block Block owning the field.
 * @param path Field path (`text`, `rows[0][1]`, `actions[0].text`, …).
 * @param plain Current plain value.
 * @returns Parsed lines in document order.
 */
export function richFlowLines(block: Block, path: string, plain: string): RichFlowLine[] {
  const runs = richFieldRuns(block, path, plain);
  const lines: RichFlowLine[] = [];
  let offset = 0;
  for (const raw of plain.split("\n")) {
    const lineStart = offset;
    offset += raw.length + 1;
    const trimmed = raw.trim();
    if (!trimmed) {
      lines.push({ kind: "blank", text: "", runs: [] });
      continue;
    }
    const unordered = /^(\s*)([-*•])\s+(.*)$/.exec(raw);
    if (unordered) {
      const textStart = lineStart + unordered[1].length + unordered[2].length + 1;
      lines.push({ kind: "unordered", text: unordered[3], runs: sliceRichRuns(runs, textStart, textStart + unordered[3].length) });
      continue;
    }
    const ordered = /^(\s*)(\d+[.)])\s+(.*)$/.exec(raw);
    if (ordered) {
      const textStart = lineStart + ordered[1].length + ordered[2].length + 1;
      lines.push({ kind: "ordered", text: ordered[3], runs: sliceRichRuns(runs, textStart, textStart + ordered[3].length) });
      continue;
    }
    lines.push({ kind: "paragraph", text: trimmed, runs: sliceRichRuns(runs, lineStart + (raw.length - raw.trimStart().length), lineStart + raw.trimEnd().length) });
  }
  return lines;
}

/** True when a field has no explicit paragraph/list structure worth a flow wrapper. */
export function richFlowIsSingleParagraph(lines: readonly RichFlowLine[]): boolean {
  return lines.length <= 1 && lines.every((line) => line.kind === "paragraph");
}

export function richFieldRuns(block: Block, path: string, plain?: string): RichText {
  const value = plain ?? richFieldPlain(block, path) ?? "";
  const overlay = block.rich?.[path];
  if (overlay && runsToPlain(overlay) === value) return normalizeRuns(overlay);
  return plainToRuns(value);
}

/** Copy of the block with a field's formatting overlay replaced (plain text is not changed). */
export function setRichFieldRuns(block: Block, path: string, runs: RichText): Block {
  const normalized = normalizeRuns(runs);
  const overlay: RichTextFields = { ...(block.rich ?? {}) };
  if (!normalized.length || runsArePlain(normalized)) delete overlay[path];
  else overlay[path] = normalized;
  return { ...block, rich: Object.keys(overlay).length ? overlay : undefined };
}

/** Replace a field's plain text and formatting together, keeping the two representations in sync. */
export function setRichField(block: Block, path: string, plain: string, runs: RichText): Block {
  return setRichFieldRuns(setRichFieldPlain(block, path, plain), path, runs);
}

/**
 * Drop formatting overlays that no longer describe the block.
 *
 * Structural edits (removing a list item, table row or stat action) shift or
 * delete field paths; the overlays for missing paths are stale. Overlays whose
 * runs no longer concatenate to the plain value are also dropped, so a manual
 * text edit can never leave formatting attached to the wrong characters.
 *
 * @param block Block whose overlays are checked.
 * @returns The block with only consistent overlays.
 */
export function pruneRichFields(block: Block): Block {
  const overlay = block.rich;
  if (!overlay) return block;
  const existingPaths = new Set(blockRichFieldPaths(block));
  const next: RichTextFields = {};
  for (const [path, runs] of Object.entries(overlay)) {
    if (!existingPaths.has(path)) continue;
    const plain = richFieldPlain(block, path) ?? "";
    const normalized = normalizeRuns(runs);
    if (runsToPlain(normalized) !== plain || runsArePlain(normalized)) continue;
    next[path] = normalized;
  }
  return { ...block, rich: Object.keys(next).length ? next : undefined };
}

// ---------------------------------------------------------------------------
// Block indentation
// ---------------------------------------------------------------------------

/** Upper bound for the per-block left indent, in millimetres. */
export const maxBlockIndentMm = 100;

/** Bounded left indent of a block; missing/invalid values mean "no indent". */
export function blockIndentMm(block: Pick<BaseBlock, "indentMm">): number {
  const value = block.indentMm;
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.round(Math.min(maxBlockIndentMm, Math.max(0, value)) * 100) / 100;
}

/** Copy of the block with its left indent set; 0 clears the property. */
export function withBlockIndent<T extends Block>(block: T, indentMm: number): T {
  const bounded = blockIndentMm({ indentMm });
  if (bounded <= 0) {
    const { indentMm: _removed, ...rest } = block;
    return rest as T;
  }
  return { ...block, indentMm: bounded };
}

// ---------------------------------------------------------------------------
// Semantic layout hints (WP4; contracts live in src/layout/types.ts)
// ---------------------------------------------------------------------------

/** Hints with every dimension resolved; the editor never exposes coordinates. */
export interface ResolvedLayoutHints {
  span: NonNullable<LayoutHints["span"]>;
  float: NonNullable<LayoutHints["float"]>;
  keep: NonNullable<LayoutHints["keep"]>;
  breakBefore: NonNullable<LayoutHints["breakBefore"]>;
  breakAfter: NonNullable<LayoutHints["breakAfter"]>;
}

const naturalLayoutHints: ResolvedLayoutHints = { span: "column", float: "none", keep: "auto", breakBefore: "auto", breakAfter: "auto" };

function placementToFloat(placement: "here" | "top" | "bottom" | "newPage"): NonNullable<LayoutHints["float"]> {
  return placement === "top" ? "top" : placement === "bottom" ? "bottom" : placement === "newPage" ? "next-page" : "none";
}

function floatToPlacement(float: NonNullable<LayoutHints["float"]>): "here" | "top" | "bottom" | "newPage" {
  return float === "top" ? "top" : float === "bottom" ? "bottom" : float === "next-page" ? "newPage" : "here";
}

/** Span implied by the legacy block fields (before explicit layout hints). */
function legacyBlockSpan(block: Block): NonNullable<LayoutHints["span"]> {
  if (block.type === "callout" || block.type === "table" || block.type === "statBlock") return block.span;
  if (block.type === "image") return imageSpansColumns(block.layout) ? "full" : "column";
  return "column";
}

/**
 * Resolve a block's semantic layout hints, mapping the legacy `span`,
 * `placement`, `keepTogether` and `pageBreak` fields so old projects keep their
 * current layout without being rewritten.
 *
 * @param block Block to inspect.
 * @returns Fully resolved hints with natural-flow defaults filled in.
 */
export function resolveLayoutHints(block: Block): ResolvedLayoutHints {
  const hints = block.layoutHints ?? {};
  const legacyFloat = block.type === "callout" || block.type === "image" ? placementToFloat(block.placement) : "none";
  return {
    span: block.type === "image" ? legacyBlockSpan(block) : hints.span ?? legacyBlockSpan(block),
    float: hints.float ?? legacyFloat,
    keep: hints.keep ?? (block.keepTogether ? "together" : "auto"),
    breakBefore: hints.breakBefore ?? (block.type === "pageBreak" ? "page" : "auto"),
    breakAfter: hints.breakAfter ?? "auto",
  };
}

/** True when the block carries an explicit (non-default) semantic hint. */
export function hasLayoutHint(block: Block): boolean {
  const resolved = resolveLayoutHints(block);
  return resolved.span !== naturalLayoutHints.span
    || resolved.float !== naturalLayoutHints.float
    || resolved.keep !== naturalLayoutHints.keep
    || resolved.breakBefore !== naturalLayoutHints.breakBefore
    || resolved.breakAfter !== naturalLayoutHints.breakAfter;
}

/** Compact a resolved hints record by dropping natural-flow defaults. */
function compactLayoutHints(hints: ResolvedLayoutHints): LayoutHints | undefined {
  const compact: LayoutHints = {};
  if (hints.span !== naturalLayoutHints.span) compact.span = hints.span;
  if (hints.float !== naturalLayoutHints.float) compact.float = hints.float;
  if (hints.keep !== naturalLayoutHints.keep) compact.keep = hints.keep;
  if (hints.breakBefore !== naturalLayoutHints.breakBefore) compact.breakBefore = hints.breakBefore;
  if (hints.breakAfter !== naturalLayoutHints.breakAfter) compact.breakAfter = hints.breakAfter;
  return Object.keys(compact).length ? compact : undefined;
}

/**
 * Apply semantic layout hints to a block.
 *
 * Legacy fields are kept in sync so the LaTeX backend and the preview agree:
 * `span` for callout/table/stat blocks, `placement` for callout/image blocks and
 * `keepTogether` for the "together" rule. Image spans stay owned by the image
 * layout preset; a span hint on an image is ignored (the inspector shows the
 * resolved value instead).
 *
 * @param block Block being edited.
 * @param patch Hint changes; a value equal to the natural default clears the hint.
 * @returns New block with compact hints and synced legacy fields.
 */
export function withLayoutHints<T extends Block>(block: T, patch: Partial<LayoutHints>): T {
  const merged: LayoutHints = { ...(block.layoutHints ?? {}), ...patch };
  for (const key of Object.keys(naturalLayoutHints) as (keyof LayoutHints)[]) {
    if (merged[key] === naturalLayoutHints[key]) delete merged[key];
  }
  let next = { ...block, layoutHints: Object.keys(merged).length ? merged : undefined } as T;
  if (next.type === "image") {
    const imageHints = { ...(next.layoutHints ?? {}) };
    delete imageHints.span;
    next = { ...next, layoutHints: Object.keys(imageHints).length ? imageHints : undefined };
  }
  const resolved = resolveLayoutHints(next);
  // A span patch equal to the natural default is deliberately removed from the
  // compact hint record, so resolving after compaction would fall back to the
  // old legacy `span` (e.g. "full") and the select would silently snap back.
  // Apply the explicit request to the legacy field as well.
  const requestedSpan = next.type === "image" ? undefined : patch.span;
  if (next.type === "callout" || next.type === "table" || next.type === "statBlock") {
    next = { ...next, span: requestedSpan ?? resolved.span };
  }
  if (next.type === "callout" || next.type === "image") {
    next = { ...next, placement: floatToPlacement(resolved.float) };
  }
  if (patch.keep !== undefined) {
    next = { ...next, keepTogether: resolved.keep === "together" ? true : undefined };
  }
  return next;
}

/** Layout-engine block kind for one editor block. */
export function layoutBlockKind(block: Block): LayoutBlockKind {
  return block.type;
}

/**
 * Project one editor block to the layout composer's block contract.
 *
 * Legacy span/placement/keep/pageBreak fields become semantic hints; unresolved
 * natural defaults are omitted so the composer's policies stay in charge.
 *
 * @param block Editor block in reading order.
 * @returns The layout block (id, kind, compact hints).
 */
export function toLayoutBlock(block: Block): LayoutBlock {
  return { id: block.id, kind: layoutBlockKind(block), hints: compactLayoutHints(resolveLayoutHints(block)) };
}

/**
 * Flatten a project (or a subset of its chapters) into the composer document.
 *
 * @param project Project that owns the chapters.
 * @param chapters Chapters to include in reading order; defaults to all chapters.
 * @returns Sections in order with semantic layout blocks.
 */
export function toLayoutDocument(project: Pick<Project, "chapters">, chapters: Chapter[] = project.chapters): LayoutDocument {
  return {
    sections: chapters.map((chapter) => ({
      id: chapter.id,
      kind: chapterKind(chapter),
      title: chapter.title,
      blocks: chapter.blocks.map((block) => {
        const layoutBlock = toLayoutBlock(block);
        if (block.type === "pageBreak" && !layoutBlock.hints?.breakBefore) {
          return { ...layoutBlock, hints: { ...(layoutBlock.hints ?? {}), breakBefore: "page" as const } };
        }
        return layoutBlock;
      }),
    })),
  };
}

/** True when a block can request a full-width span in the editor UI. */
export function blockSupportsFullWidth(block: Block): boolean {
  return block.type === "callout" || block.type === "table" || block.type === "statBlock" || block.type === "image";
}

/** True when the editor offers float controls for the block. */
export function blockSupportsFloat(block: Block): boolean {
  return blockSupportsFullWidth(block);
}

/** True when the editor offers keep/break controls for the block. */
export function blockSupportsKeepAndBreaks(block: Block): boolean {
  return block.type !== "pageBreak" && block.type !== "divider" && block.type !== "toc";
}



/** Structural chapter kinds. Projects written before kinds existed have only body chapters. */
export type ChapterKind = "frontMatter" | "chapter" | "appendix";

/** The only front matter chapter is the mandatory, unremovable “序”. */
export const chapterKindLabels: Readonly<Record<ChapterKind, string>> = {
  frontMatter: "序",
  chapter: "正文章节",
  appendix: "附录",
};

/** Kinds the chapter creator can insert; the mandatory 序 is created automatically. */
export type InsertableChapterKind = Exclude<ChapterKind, "frontMatter">;

export interface Chapter {
  id: string;
  /** Missing in projects written before chapter kinds existed; such chapters are body chapters. */
  kind?: ChapterKind;
  title: string;
  /** Optional shorter label used only in the table of contents and its navigation. */
  tocTitle?: string;
  english?: string;
  openingImageAssetId?: string;
  /**
   * Author lock. A locked chapter is read-only in the editor: its title, blocks,
   * metadata form and block inspector cannot be changed until it is unlocked in
   * the chapter settings.
   */
  locked?: boolean;
  /**
   * Deletion protection. The delete action stays disabled until the author turns
   * this off in the chapter settings, which prevents accidental removal.
   */
  deleteProtected?: boolean;
  blocks: Block[];
}

/**
 * Whether the editor may delete a chapter.
 *
 * The structural “序” can never be deleted. Every other chapter can be deleted
 * unless its author enabled deletion protection. The caller still owns the
 * project-level rule that a project keeps at least one chapter.
 *
 * @param chapter Chapter to test.
 * @returns True when deletion is allowed by kind and protection flags.
 */
export function canDeleteChapter(chapter: Pick<Chapter, "kind" | "deleteProtected">): boolean {
  return !(chapter.deleteProtected ?? (chapterKind(chapter) === "frontMatter"));
}

/** Resolve a chapter's structural kind. A missing kind means an ordinary body chapter. */
export function chapterKind(chapter: Pick<Chapter, "kind">): ChapterKind {
  return chapter.kind ?? "chapter";
}

export function isChapterKind(value: unknown): value is ChapterKind {
  return value === "frontMatter" || value === "chapter" || value === "appendix";
}

/**
 * Sort position of a chapter kind. The supported document order is
 * `[front matter] [body chapters…] [appendices…]`.
 */
export function chapterKindRank(kind: ChapterKind): number {
  return kind === "frontMatter" ? 0 : kind === "chapter" ? 1 : 2;
}

export function findFrontMatterChapter(chapters: Chapter[]): Chapter | undefined {
  return chapters.find((chapter) => chapterKind(chapter) === "frontMatter");
}

/**
 * Chapter title used by the chapter tree, the paper preview heading, and the
 * PDF chapter heading.
 *
 * WYSIWYG: the authored title is returned verbatim. The editor no longer
 * injects `01`, `1.` or `附录A：` prefixes, so `numbered` is accepted for caller
 * compatibility but never changes the result.
 */
export function chapterHeadingTitle(_chapters: Chapter[], chapter: Pick<Chapter, "id" | "kind" | "title">, _numbered = false): string {
  return chapter.title;
}

/**
 * Table-of-contents label: the optional short `tocTitle`, otherwise the title,
 * both verbatim. `numbered` is accepted for caller compatibility and ignored,
 * matching `chapterHeadingTitle`.
 */
export function chapterTocEntryTitle(_chapters: Chapter[], chapter: Pick<Chapter, "id" | "kind" | "title" | "tocTitle">, _numbered = false): string {
  return chapter.tocTitle?.trim() || chapter.title;
}

/**
 * Clone a chapter for a reusable scene or branch while keeping IDs unique.
 *
 * Protection flags are cleared on the copy: a duplicate is a new, editable
 * chapter, so inheriting a lock or deletion protection from the source would
 * leave the author with a chapter they cannot edit or remove without unlocking
 * it first.
 */
export function duplicateChapter(chapter: Chapter): Chapter {
  const copy = structuredClone(chapter);
  return {
    ...copy,
    id: createId("chapter"),
    title: `${chapter.title}（副本）`,
    tocTitle: chapter.tocTitle?.trim() ? `${chapter.tocTitle}（副本）` : undefined,
    locked: undefined,
    deleteProtected: undefined,
    blocks: copy.blocks.map((block) => ({ ...block, id: createId(block.type) })),
  };
}

/**
 * Whether moving a chapter one slot keeps the supported document order
 * `[front matter] [body chapters…] [appendices…]`. Front matter therefore stays
 * first, appendices stay last, and chapters can only trade places with a
 * chapter of the same kind.
 */
export function canMoveChapter(chapters: Chapter[], id: string, direction: -1 | 1): boolean {
  const index = chapters.findIndex((chapter) => chapter.id === id);
  const destination = index + direction;
  if (index < 0 || destination < 0 || destination >= chapters.length) return false;
  return chapterKindRank(chapterKind(chapters[index])) === chapterKindRank(chapterKind(chapters[destination]));
}

/** Reorder without changing chapter identity, content, or the input array; kind order is preserved. */
export function moveChapter(chapters: Chapter[], id: string, direction: -1 | 1): Chapter[] {
  if (!canMoveChapter(chapters, id, direction)) return chapters;
  const index = chapters.findIndex(chapter => chapter.id === id);
  const destination = index + direction;
  const reordered = [...chapters];
  [reordered[index], reordered[destination]] = [reordered[destination], reordered[index]];
  return reordered;
}

/**
 * Place a new chapter where its kind belongs: the front matter goes first, body
 * chapters stay ahead of the appendices, and appendices go last. The caller is
 * responsible for rejecting a second front matter chapter.
 */
export function insertChapterInKindOrder(chapters: Chapter[], chapter: Chapter): Chapter[] {
  const kind = chapterKind(chapter);
  if (kind === "frontMatter") return [chapter, ...chapters];
  if (kind === "appendix") return [...chapters, chapter];
  let insertion = chapters.length;
  while (insertion > 0 && chapterKind(chapters[insertion - 1]) === "appendix") insertion -= 1;
  return [...chapters.slice(0, insertion), chapter, ...chapters.slice(insertion)];
}

/**
 * Repair the structural invariants of a loaded project: every project owns
 * exactly one “序”, it is the first chapter, non-front-matter chapters never
 * carry the automatic contents block, and the “序” owns exactly one TOC block as
 * its final block.
 *
 * A project written before the mandatory “序” existed receives the default
 * template, which keeps legacy documents openable without inventing body
 * chapters. A second front matter chapter (only possible in a hand-edited file)
 * is demoted to a body chapter rather than deleted.
 *
 * @param chapters Chapters to normalize; the input array is not mutated.
 * @returns New chapters array with the 序 first and TOC blocks repaired.
 */
export function normalizeChapters(chapters: Chapter[], settings: Pick<ProjectSettings, "omitFrontMatter" | "omitToc"> = {}): Chapter[] {
  const cleaned = chapters.map((chapter) => ({
    ...chapter,
    blocks: (Array.isArray(chapter.blocks) ? chapter.blocks : [])
      .filter((block) => chapterKind(chapter) === "frontMatter" || block.type !== "toc")
      .map((block) => {
        if (block.type !== "heading") return block;
        // Source-positioned reference imports predate the 0..4 HeadingLevel
        // field and used `headingLevel`. Normalize before the editor inspects a
        // heading: an undefined level used to crash the Inspector while opening
        // those imported titles.
        const legacy = (block as HeadingBlock & { headingLevel?: unknown }).headingLevel;
        const level = (block as HeadingBlock).level ?? (typeof legacy === "number" ? legacy : 4);
        return { ...block, level: Math.max(0, Math.min(4, Math.round(level))) as HeadingLevel };
      }),
  }));
  const frontIndex = cleaned.findIndex((chapter) => chapterKind(chapter) === "frontMatter");
  const ordered = frontIndex < 0
    ? (settings.omitFrontMatter ? cleaned : [createFrontMatterChapter(), ...cleaned])
    : [cleaned[frontIndex], ...cleaned.filter((_, index) => index !== frontIndex).map((chapter) => chapterKind(chapter) === "frontMatter" ? { ...chapter, kind: "chapter" as const } : chapter)];
  return ordered.map((chapter) => {
    if (chapter.kind !== "frontMatter") return chapter;
    if (settings.omitToc) return { ...chapter, blocks: chapter.blocks.filter((block) => block.type !== "toc") };
    const toc = chapter.blocks.find((block) => block.type === "toc") ?? createTocBlock();
    return { ...chapter, blocks: [...chapter.blocks.filter((block) => block.type !== "toc"), toc] };
  });
}

export interface ProjectSettings {
  /** Explicit author choices distinguish deleted structural content from old projects needing migration. */
  omitFrontMatter?: boolean;
  omitToc?: boolean;
  /** Automatic save interval in seconds. Desktop defaults to 10 seconds. */
  autosaveIntervalSec?: 5 | 10 | 30 | 60;
  allowMissingSimHeiSubstitute?: boolean;
  pageSize: "A4" | "letter";
  language: "zh-CN" | "en-US";
  twoColumn: boolean;
  theme: ThemeName;
  /** official-5e only: template-exact rules ("strict") or A4/8.5pt product rules ("adapted"). */
  officialLayout?: "adapted" | "strict";
  /**
   * Legacy setting kept so old files round-trip. Titles are always shown exactly
   * as authored, so this flag no longer injects `1.` / `01` prefixes.
   */
  headingNumbering?: boolean;
  includeTableOfContents?: boolean;
  includeHeadingEntries?: boolean;
  /** The tutorial replica may opt into source-positioned fidelity mode. */
  layoutMode?: "flow" | "source-positioned";
  sourcePageSizes?: Record<string, { widthPt: number; heightPt: number }>;
  /**
   * Migration marker for the rich heading-level scheme.
   *
   * Version 2 means heading blocks use 0=module title, 1=chapter title,
   * 2=section, 3=subsection, 4=sub-subsection. A missing marker means the project
   * was written with the old scheme, where body heading blocks were 1/2/3; such
   * projects are shifted once by `migrateHeadingLevelScheme`.
   */
  headingLevelScheme?: 2;
  /**
   * Page-layout backend for this project. Missing means the production LaTeX
   * backend, so projects written before the setting existed stay unchanged.
   */
  layoutBackend?: ProjectLayoutBackend;
  /**
   * Render the module title's English subtitle on the same line as the Chinese
   * title (default false keeps the reference two-line layout). Both lines use the
   * same H0 20.05pt bold treatment.
   */
  titleInlineEnglish?: boolean;
  /** Show the author line under the cover title (default true). */
  showTitleAuthor?: boolean;
  /** Show the version line under the cover title (default true). */
  showTitleVersion?: boolean;
}

/** Selectable layout backends with their product-facing labels and caveats. */
export const layoutBackendOptions: Readonly<Record<ProjectLayoutBackend, { label: string; experimental: boolean; description: string }>> = {
  latex: {
    label: "LaTeX（生产）",
    experimental: false,
    description: "当前主题的正式后端：PDF 由 LaTeX 生成，页面计划用于内容预览。",
  },
};

/** Resolve the project backend; old projects default to the production LaTeX backend. */
export function resolveLayoutBackend(project: Pick<Project, "settings">): ProjectLayoutBackend {
  return "latex";
}

export interface Project {
  schemaVersion: 1;
  id: string;
  title: string;
  subtitle: string;
  author?: string;
  version?: string;
  coverImageAssetId?: string;
  settings: ProjectSettings;
  chapters: Chapter[];
  assets: ImageAsset[];
  updatedAt: string;
}

/** Current rich heading-level scheme; see `ProjectSettings.headingLevelScheme`. */
export const currentHeadingLevelScheme = 2 as const;

/**
 * Shift a legacy body-chapter heading one level deeper.
 *
 * Old heading blocks used 1/2/3 for what the reference layout calls
 * 节/条/款; the rich scheme reserves 1 for a chapter-level title and adds 4 for
 * the deepest level, so legacy body content moves to 2/3/4 and keeps its look.
 */
function shiftLegacyHeadingLevel(level: HeadingLevel): HeadingLevel {
  return Math.min(4, Math.max(1, level + 1)) as HeadingLevel;
}

/**
 * One-time migration to the rich heading-level scheme.
 *
 * Body chapters and appendices have their legacy heading blocks shifted
 * (1→2, 2→3, 3→4); the “序” keeps its levels because its own headings were
 * authored against the chapter/section levels already. Source-positioned
 * replicas are exempt: their headings carry measured coordinates instead of the
 * document hierarchy. Running the migration twice is a no-op.
 *
 * @param project Project loaded from an old file or created by an older editor.
 * @returns The project with a heading-level marker and, when needed, shifted headings.
 */
export function migrateHeadingLevelScheme(project: Project): Project {
  if (project.settings.headingLevelScheme === currentHeadingLevelScheme) return project;
  const settings = { ...project.settings, headingLevelScheme: currentHeadingLevelScheme };
  if (project.settings.layoutMode === "source-positioned") return { ...project, settings };
  return {
    ...project,
    settings,
    chapters: project.chapters.map((chapter) => chapterKind(chapter) === "frontMatter" ? chapter : {
      ...chapter,
      blocks: chapter.blocks.map((block) => block.type === "heading" ? { ...block, level: shiftLegacyHeadingLevel(block.level) } : block),
    }),
  };
}


export function createId(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

export const emptyTable = (): TableBlock => ({
  id: createId("table"),
  type: "table",
  headers: ["名称", "说明"],
  rows: [["新条目", "在这里输入内容"]],
  span: "column",
});

/**
 * Placeholder illustration used by the body-chapter template so the template
 * demonstrates a real image block. It is an original, generated graphic and is
 * never used as a stand-in for user content.
 */
export const sampleImageAsset: ImageAsset = {
  id: "asset-sample-illustration",
  name: "示例插画.png",
  mimeType: "image/png",
  dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAKAAAABkBAMAAADzmCa8AAAAD1BMVEXv5M+Kbz+3nGF8j6PgyI9VKyclAAAB7ElEQVR42u2ZzW3DMAxGP0e+N92gyAQCvIAPHbsHLyBAExQdIQOETQ9pYf2RsiACaRv74hzCh/eRshPZwMMdA4ajIu56PmgbjsD1rJf3CeqGDwgcAQAnFdb7Cvz8UAv7V3oofWHGm6bhOAOvisBxBtqIFeAcnX7hlTJuHd3dDOfsw377ujtwyT6UD6NtaO1G4CU5s4Je1dBYtznysqWFlrZP+bIAqNxhw8D1yJelxosFAQxH4KWjg5Nd3YZj/1DiwApTTgMflAV7gdES1ACmgXuBWeAa0JhWwcrvmQWctATJt90PDRxsU+AK0BK8sS2BZaCBB3nTJCgCLQEgTFuXYA34beAYYjGwCPypKA+mHFgCrhXFwTCCAnCtKA2mtARl4BREygfDBeaBJrpEsjZygXlgUuHiNvKCHDCriAbDLEEJmEWKBsMH5oCFSMFghMAcsKSwDkYSLAPLCj9tZJcgDywr0I0oBi4DuZLbYMTAZSBbQphqgiWgUOIwWdf8H1vK5EHNG3AxE3lq3gXITafmbUWt6c1AS1AF9gpmwF7BFDj1CiZAA6e7eewOnAC7J5ICFQQjoIZgBNQQDIEqgiFQRTAA6ggGQCLtpyJ+fxC0A/G/Xn8cTmqvP6D6Gk7jQdA+ZYzA8KyHu+obPuDxBd7AghoNvHaIAAAAAElFTkSuQmCC",
};

/** Return assets that include the bundled template illustration, when the project has no image yet. */
export function withSampleImageAsset(assets: ImageAsset[]): ImageAsset[] {
  return assets.some((asset) => asset.mimeType.startsWith("image/")) ? assets : [...assets, sampleImageAsset];
}

/** Non-empty defaults for the project metadata that the “序” owns. */
export const defaultProjectMetadata = {
  title: "未命名模组",
  subtitle: "Untitled Module",
  author: "未署名",
  version: "1.0",
} as const;

/**
 * Fill blank project metadata with the defaults above.
 *
 * Project title, subtitle, author and version are required by save/compile
 * validation, and the “序” edits them directly. Migration applies this to files
 * written by older editors, where the author was optional and could be empty,
 * so those projects stay openable instead of failing import validation.
 *
 * @param project Project whose metadata is checked.
 * @returns A project with every required metadata field non-empty.
 */
export function ensureRequiredMetadata(project: Project): Project {
  const text = (value: string | undefined, fallback: string): string => value?.trim() ? value : fallback;
  return {
    ...project,
    title: text(project.title, defaultProjectMetadata.title),
    subtitle: text(project.subtitle, defaultProjectMetadata.subtitle),
    author: text(project.author, defaultProjectMetadata.author),
    version: text(project.version, defaultProjectMetadata.version),
  };
}

/**
 * Initial content for the mandatory “序”: the four level-one headings 概述 /
 * 开始 / 世界观 / 冒险背景, each with a level-three subheading, and instructional
 * placeholder text that states what to write instead of pre-filling a story.
 * The automatic contents component is always the final block.
 */
export function createFrontMatterChapter(): Chapter {
  return {
    id: createId("chapter"),
    kind: "frontMatter",
    title: "序",
    blocks: [
      { id: createId("heading"), type: "heading", level: 1, text: "概述" },
      { id: createId("paragraph"), type: "paragraph", text: "这里填写模组的整体概述：适合几名角色、目标等级与预计篇幅，以及主持人开局前需要了解的要点。" },
      { id: createId("heading"), type: "heading", level: 3, text: "故事简介" },
      { id: createId("paragraph"), type: "paragraph", text: "这里填写故事背景与主要冲突的简要说明。" },
      { id: createId("heading"), type: "heading", level: 3, text: "运行准备" },
      { id: createId("paragraph"), type: "paragraph", text: "这里填写开始前需要准备的内容，例如地图、关键 NPC、道具或需要提前埋下的伏笔。" },
      { id: createId("heading"), type: "heading", level: 1, text: "开始" },
      { id: createId("paragraph"), type: "paragraph", text: "这里填写队伍如何进入本次冒险：开场地点、触发事件与第一场的主要目标。" },
      { id: createId("heading"), type: "heading", level: 3, text: "开场钩子" },
      { id: createId("paragraph"), type: "paragraph", text: "这里填写把队伍拉进故事的具体钩子或开场场景。" },
      { id: createId("heading"), type: "heading", level: 3, text: "队伍准备" },
      { id: createId("paragraph"), type: "paragraph", text: "这里填写角色需要具备的技能、背景，或此行需要携带的物资。" },
      { id: createId("heading"), type: "heading", level: 1, text: "世界观" },
      { id: createId("paragraph"), type: "paragraph", text: "这里填写模组所在区域、时代背景与整体氛围。" },
      { id: createId("heading"), type: "heading", level: 3, text: "区域与势力" },
      { id: createId("paragraph"), type: "paragraph", text: "这里填写主要地点、阵营与势力之间的关系。" },
      { id: createId("heading"), type: "heading", level: 3, text: "重要人物" },
      { id: createId("paragraph"), type: "paragraph", text: "这里填写关键人物的动机、秘密以及彼此之间的关联。" },
      { id: createId("heading"), type: "heading", level: 1, text: "冒险背景" },
      { id: createId("paragraph"), type: "paragraph", text: "这里填写事件的前因后果，以及玩家需要逐步揭开的历史。" },
      { id: createId("heading"), type: "heading", level: 3, text: "前情提要" },
      { id: createId("paragraph"), type: "paragraph", text: "这里填写模组开始前已经发生、主持人需要知道的关键事件。" },
      { id: createId("heading"), type: "heading", level: 3, text: "冲突与目标" },
      { id: createId("paragraph"), type: "paragraph", text: "这里填写各方冲突、最终目标与玩家可能面对的抉择。" },
      createTocBlock(),
    ],
  };
}

/**
 * Initial content for a new body chapter: two level-one headings, one level-two
 * heading under each, two level-three headings under the first of them, and a
 * balanced sample of body text, a read-aloud callout, a table and an image.
 * The content stays short enough to fit one page in the default layout.
 *
 * @param _chapters Existing chapters; retained for a stable template factory signature.
 * @param assets Project assets used to give the image example a real image.
 */
export function createBodyChapter(_chapters: Chapter[], assets: ImageAsset[] = []): Chapter {
  const imageAsset = assets.find((asset) => asset.mimeType.startsWith("image/"));
  return {
    id: createId("chapter"),
    kind: "chapter",
    title: "未命名章节",
    blocks: [
      { id: createId("heading"), type: "heading", level: 2, text: "场景概览" },
      { id: createId("paragraph"), type: "paragraph", text: "用一段简短导言说明本章的地点、目标，以及它与整体故事的关系。" },
      { id: createId("heading"), type: "heading", level: 3, text: "进入场景" },
      { id: createId("heading"), type: "heading", level: 4, text: "第一印象" },
      { id: createId("paragraph"), type: "paragraph", text: "描述队伍第一眼看到、听到或闻到的细节，让玩家在开始调查前先记住这个场景。" },
      { id: createId("callout"), type: "callout", variant: "readAloud", title: "朗读文本", text: "在这里写下玩家进入场景时看到的画面或听到的文本，控制在两三句话以内。", span: "column", placement: "here" },
      { id: createId("heading"), type: "heading", level: 4, text: "现场线索" },
      { id: createId("paragraph"), type: "paragraph", text: "列出玩家可以主动发现的两到三条线索，并说明每条线索指向哪个后续场景。" },
      { id: createId("table"), type: "table", headers: ["线索", "指向"], rows: [["第一条线索", "后续场景 A"], ["第二条线索", "后续场景 B"]], span: "column" },
      { id: createId("heading"), type: "heading", level: 2, text: "继续推进" },
      { id: createId("heading"), type: "heading", level: 3, text: "下一步" },
      { id: createId("paragraph"), type: "paragraph", text: "说明玩家完成本章目标后可以去哪里、会遇到谁，以及下一章开始时需要保留的状态。" },
      ...(imageAsset ? [{ id: createId("image"), type: "image" as const, assetId: imageAsset.id, layout: "column-inline" as const, ...imageLayoutDefaults["column-inline"], maxHeight: 45, scalePercent: 70, caption: "示例插画：替换为本章自己的图片", altText: "示例插画" }] : []),
    ],
  };
}

/** Complete, original sample appendix: a fully filled creature stat block and a filled magic-item table. */
export function createAppendixChapter(_chapters: Chapter[]): Chapter {
  return {
    id: createId("chapter"),
    kind: "appendix",
    title: "未命名附录",
    blocks: [
      { id: createId("heading"), type: "heading", level: 2, text: "附录资料" },
      { id: createId("paragraph"), type: "paragraph", text: "本附录收集正文中出现的生物与魔法物品，方便主持人在运行过程中直接查阅。以下内容均为示例，可按实际冒险替换。" },
      { id: createId("heading"), type: "heading", level: 3, text: "灰烬蜥蜴" },
      { id: createId("paragraph"), type: "paragraph", text: "灰烬蜥蜴在旧码头的石缝中筑巢，靠吞食被潮水冲上岸的余烬维生。它们不会主动离开巢穴，但会攻击任何靠近石阶的生物。" },
      {
        id: createId("stat"),
        type: "statBlock",
        name: "灰烬蜥蜴",
        english: "Ember Drake",
        creatureType: "小型龙类，中立邪恶",
        lines: [
          { label: "护甲等级", value: "13（天生护甲）" },
          { label: "生命值", value: "39（6d8 + 12）" },
          { label: "速度", value: "30 尺，飞行 30 尺" },
          { label: "感官", value: "盲视 10 尺，黑暗视觉 60 尺，被动察觉 11" },
          { label: "语言", value: "龙语" },
          { label: "挑战等级", value: "1（200 XP）" },
        ],
        abilities: [
          { label: "力量", value: "14（+2）" },
          { label: "敏捷", value: "15（+2）" },
          { label: "体质", value: "14（+2）" },
          { label: "智力", value: "6（−2）" },
          { label: "感知", value: "11（+0）" },
          { label: "魅力", value: "8（−1）" },
        ],
        actions: [
          { name: "余温鳞片", kind: "trait", text: "灰烬蜥蜴的鳞片持续散发热量。任何在其 5 尺内开始回合的生物受到 2（1d4）点火焰伤害。" },
          { name: "啃咬", kind: "action", text: "近战武器攻击：命中 +4，触及 5 尺，单一目标。命中：7（1d8 + 2）点穿刺伤害，外加 2（1d4）点火焰伤害。" },
          { name: "拍尾", kind: "reaction", text: "当有生物在灰烬蜥蜴 5 尺内结束移动时，它可以用反应进行一次尾击：命中 +4，造成 5（1d6 + 2）点钝击伤害。" },
          { name: "余烬吐息", kind: "legendary", text: "灰烬蜥蜴呼出一团余烬，覆盖 15 尺锥形区域。区域内每名生物进行一次 DC 11 的敏捷豁免，失败则受到 4（1d8）点火焰伤害。" },
        ],
        span: "column",
      },
      { id: createId("heading"), type: "heading", level: 3, text: "魔法物品" },
      { id: createId("paragraph"), type: "paragraph", text: "下列物品由潮痕湾的旧物改造而来，适合作为冒险奖励。稀有度与同调要求可按队伍等级调整。" },
      {
        id: createId("table"),
        type: "table",
        caption: "附录物品速查",
        headers: ["物品", "稀有度", "同调", "效果摘要"],
        rows: [
          ["潮痕罗盘", "非普通", "需要", "持握时指针始终指向最近的天然水源；每天一次，可指出磁性方向之外的隐藏水道。"],
          ["余烬护符", "珍稀", "需要", "佩戴者获得一次火焰伤害抗性，之后护符在下次黎明前失去光泽。"],
          ["白鸥的旧钥匙", "普通", "—", "能打开潮痕湾地区任意一扇木门，但每次使用后钥匙会变冷，持续一分钟。"],
        ],
        span: "full",
      },
    ],
  };
}

/**
 * Create the initial chapter content for a structural kind.
 *
 * The chapter creator only inserts body chapters and appendices; the mandatory
 * “序” is created with the project and repaired by migration. The front matter
 * branch stays available for scripts and tests that build a complete project.
 *
 * @param kind Structural chapter kind to build.
 * @param chapters Existing chapters, used by callers that keep the historic signature.
 * @param assets Project assets; the body template uses them for its image example.
 * @returns A new chapter with fresh block ids.
 */
export function createChapterTemplate(kind: ChapterKind, chapters: Chapter[], assets: ImageAsset[] = []): Chapter {
  if (kind === "frontMatter") return createFrontMatterChapter();
  if (kind === "appendix") return createAppendixChapter(chapters);
  return createBodyChapter(chapters, assets);
}

/**
 * A brand new project. "New project" must not silently reuse the previous
 * document's identity, so the id is fresh. The project automatically owns the
 * mandatory “序” (which carries title/subtitle/author/version and the table of
 * contents) and one deletable body chapter built from the body template.
 *
 * @param title Initial project title; the “序” edits the same field.
 * @param subtitle Initial project subtitle.
 * @returns A project that passes save/compile validation without edits.
 */
export function createBlankProject(title = defaultProjectMetadata.title, subtitle = defaultProjectMetadata.subtitle): Project {
  return {
    schemaVersion: 1,
    id: createId("project"),
    title,
    subtitle,
    author: defaultProjectMetadata.author,
    version: defaultProjectMetadata.version,
    settings: {
      pageSize: "A4",
      language: "zh-CN",
      twoColumn: true,
      theme: "storm-isle",
      headingNumbering: false,
      includeTableOfContents: false,
      includeHeadingEntries: false,
      headingLevelScheme: currentHeadingLevelScheme,
      titleInlineEnglish: false,
      showTitleAuthor: true,
      showTitleVersion: true,
      autosaveIntervalSec: 10,
    },
    assets: [sampleImageAsset],
    updatedAt: new Date().toISOString(),
    chapters: [createFrontMatterChapter(), createBodyChapter([], [sampleImageAsset])],
  };
}

/**
 * A fresh copy of the bundled starter example. Editing it must not mutate the
 * shared `starterProject` constant, and the ids have to be new so the copy
 * validates as its own document. Opening the example also gives it the
 * mandatory “序” so the opened copy follows the current document rules.
 *
 * @returns An independent starter project with fresh ids and a “序”.
 */
export function createStarterCopy(): Project {
  const copy = structuredClone(starterProject);
  copy.id = createId("project");
  copy.updatedAt = new Date().toISOString();
  copy.chapters = normalizeChapters(copy.chapters).map((chapter) => ({
    ...chapter,
    id: createId("chapter"),
    blocks: chapter.blocks.map((block) => ({ ...block, id: createId(block.type) })),
  }));
  return migrateHeadingLevelScheme(ensureRequiredMetadata(copy));
}

export const starterProject: Project = {
  schemaVersion: 1,
  id: "starter-adventure",
  title: "风暴湾的余烬",
  subtitle: "Stormbay Embers",
  author: "D&D Module Studio",
  version: "1.0",
    settings: { pageSize: "A4", language: "zh-CN", twoColumn: true, theme: "storm-isle", headingNumbering: false, includeTableOfContents: false, includeHeadingEntries: false, titleInlineEnglish: false, showTitleAuthor: true, showTitleVersion: true, autosaveIntervalSec: 10 },
  assets: [],
  updatedAt: new Date().toISOString(),
  chapters: [
    {
      id: "chapter-1",
      title: "第一章：灯塔下的潮声",
      blocks: [
        { id: "heading-1", type: "heading", level: 1, text: "灯塔下的潮声" },
        {
          id: "paragraph-1",
          type: "paragraph",
          text: "冒险从一座被海雾包围的灯塔开始。疲惫的旅人来到这里寻找补给，也带来了一个不能被潮汐带走的秘密。",
        },
        {
          id: "callout-1",
          type: "callout",
          variant: "readAloud",
          title: "朗读文本",
          text: "海浪在礁石间缓慢退去，灯塔的火光照亮了一条通往悬崖的窄路。",
          span: "column",
          placement: "here",
        },
        { id: "heading-2", type: "heading", level: 2, text: "失踪的守灯人" },
        {
          id: "paragraph-2",
          type: "paragraph",
          text: "守灯人的房间没有打斗痕迹，只有一张被海水浸透的地图。地图上圈出了岛屿北侧的一处旧码头。",
        },
        {
          id: "callout-2",
          type: "callout",
          variant: "dmNote",
          title: "DM 提示",
          text: "如果队伍忽略地图，可以让海鸥叼来一枚刻着同样符号的铜片。",
          span: "column",
          placement: "here",
        },
        {
          id: "table-1",
          type: "table",
          headers: ["线索", "发现方式"],
          rows: [
            ["潮湿的地图", "调查守灯人的房间"],
            ["铜制徽记", "与港口居民交谈"],
            ["蓝色火花", "在旧码头进行察觉检定"],
          ],
          span: "column",
        },
      ],
    },
    {
      id: "chapter-2",
      title: "第二章：旧码头",
      blocks: [
        { id: "heading-3", type: "heading", level: 1, text: "旧码头" },
        {
          id: "paragraph-3",
          type: "paragraph",
          text: "旧码头的木桩像一排折断的牙齿。这里曾经是商船进出岛屿的地方，如今只剩下生锈的铁环和一艘半沉的渡船。",
        },
        { id: "divider-1", type: "divider" },
        {
          id: "callout-3",
          type: "callout",
          variant: "important",
          title: "重要信息",
          text: "队伍第一次调查码头时，所有角色都能发现同一串新鲜脚印。",
          span: "column",
          placement: "here",
        },
      ],
    },
  ],
};
