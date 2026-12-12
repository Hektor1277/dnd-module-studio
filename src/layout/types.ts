/**
 * Backend-agnostic layout contracts for the page-aware layout layer.
 *
 * The editor keeps a semantic document (blocks in reading order); a measurement
 * adapter supplies natural block heights at column/full width; the composer
 * turns both into a `PagePlan`. LaTeX and HTML/CSS backends consume the same
 * plan, and the editor preview can render it. Nothing in this module knows
 * about `Project`, LaTeX, the DOM, or the filesystem.
 *
 * Units are PDF points (`pt`). A measurement is the natural height of a block
 * at the requested width; splitting is not used by the M1 composer, whose
 * blocks are atomic.
 */

/** Width a block occupies on a page. */
export type LayoutSpan = "column" | "full";

/** Requested placement of a full-width block. */
export type LayoutFloat = "none" | "top" | "bottom" | "next-page";

/** Whether a block must stay with the following block, or cannot be split. */
export type KeepRule = "auto" | "with-next" | "together";

/** Break request before a block. */
export type BreakBefore = "auto" | "column" | "page";

/** Break request after a block. */
export type BreakAfter = "auto" | "page";

/**
 * Optional semantic hints authored on a block.
 *
 * `Block.span` in the project model maps to `span`; the remaining hints are new.
 * Missing hints mean natural flow: a column block, no float, no keep, automatic
 * breaks.
 */
export interface LayoutHints {
  span?: LayoutSpan;
  float?: LayoutFloat;
  keep?: KeepRule;
  breakBefore?: BreakBefore;
  breakAfter?: BreakAfter;
}

/** Block kinds the composer distinguishes. Unknown kinds are treated as column flow. */
export type LayoutBlockKind =
  | "heading"
  | "paragraph"
  | "callout"
  | "table"
  | "image"
  | "statBlock"
  | "list"
  | "divider"
  | "pageBreak"
  | "toc";

/** One semantic block in reading order. */
export interface LayoutBlock {
  id: string;
  kind: LayoutBlockKind;
  /** Optional semantic layout hints; absent means natural flow defaults. */
  hints?: LayoutHints;
}

/** Structural section kind, mirroring the document's preface/body/appendix split. */
export type LayoutSectionKind = "frontMatter" | "chapter" | "appendix";

/** A chapter-level boundary; sections are the natural forced-page unit. */
export interface LayoutSection {
  id: string;
  kind: LayoutSectionKind;
  title?: string;
  blocks: LayoutBlock[];
}

/** The semantic document handed to the composer, already flattened into sections. */
export interface LayoutDocument {
  sections: LayoutSection[];
}

/** Page margins in points. */
export interface PageMargins {
  topPt: number;
  rightPt: number;
  bottomPt: number;
  leftPt: number;
}

/** Physical page geometry and the column grid inside the margins. */
export interface PageGeometry {
  widthPt: number;
  heightPt: number;
  marginPt: PageMargins;
  columns: 1 | 2 | 3;
  gutterPt: number;
}

/**
 * How a full-width block is positioned when it interrupts column flow.
 *
 * - `auto`: place inline below the content already on the page when it fits
 *   (compact, no page break); otherwise defer it to the next page top and
 *   backfill later column blocks on the current page.
 * - `inline`: place inline when it fits; otherwise fall back to a strict next-page
 *   top move with an unused-space diagnostic.
 * - `next-page-top` / `current-page-top`: strict band-at-page-top placement; the
 *   current page ends first when it already has content.
 */
export type FullWidthPlacement = "inline" | "next-page-top" | "current-page-top" | "auto";

/** Page-level placement policies. */
export interface LayoutPolicies {
  /**
   * Preferred position for a full-width block that interrupts column flow.
   * The composer always prefers the current page when it is still empty (that
   * would otherwise create a blank page); otherwise it follows this preference.
   */
  fullWidthPlacement: FullWidthPlacement;
  /** Start every non-front-matter section on a fresh page. */
  chapterStartsNewPage: boolean;
  /** Default keep-with-next for headings when the block has no explicit keep. */
  keepHeadingWithNext: boolean;
  /** Reserved for M2 column balancing; the M1 composer fills sequentially. */
  balanceColumns?: boolean;
}

/** Style token bag reserved for backends; the composer never reads it. */
export type LayoutStyleTokens = Readonly<Record<string, string | number | boolean>>;

/** A template: geometry, policies and (later) style tokens. */
export interface LayoutTemplate {
  page: PageGeometry;
  policies: LayoutPolicies;
  styles?: Readonly<Record<string, LayoutStyleTokens>>;
}

/**
 * Natural size of one block, measured at the two candidate widths.
 *
 * Consumers fill in the widths they can measure; the composer falls back to the
 * other width and records a `measurement-missing` diagnostic when neither is
 * present.
 */
export interface BlockMeasurement {
  blockId: string;
  /** Height when laid out at one column width. */
  columnHeightPt?: number;
  /** Height when laid out at the full text width. */
  fullHeightPt?: number;
  /** Splitting support, reserved for M2. The M1 composer treats blocks as atomic. */
  splittable?: boolean;
  /** Fragment heights for a splittable block, reserved for M2. */
  fragmentsPt?: readonly number[];
  /** Height that must stay with the next block (e.g. a heading's first line box). */
  keepWithNextPt?: number;
}

/** Measurements keyed by block id. */
export type MeasurementMap = Readonly<Record<string, BlockMeasurement>>;

/** Which backend produced the measurements. */
export type MeasurementMode = "mock" | "latex" | "html";

/** A backend-neutral rectangle inside one page. */
export interface PageFrame {
  /**
   * Stable frame id: `<page>/column-<column>` for the first column segment,
   * `<page>/column-<column>-s<segment>` for later segments, and
   * `<page>/full-<n>` for a full-width band.
   */
  id: string;
  /** 1-based page number. */
  page: number;
  /** 0-based column index; -1 for a full-width frame. */
  column: number;
  kind: "column" | "full";
  /**
   * M2 additive: 0-based vertical segment index on the page. A page is a stack
   * of column segments and full-width bands (band = one segment). M1 plans omit
   * it; backends fall back to frame order.
   */
  segment?: number;
  /**
   * M2 additive balance hint for a column frame. `"balanced"` marks a column run
   * followed by an inline full-width band (a LaTeX backend may balance and
   * compress it); `"sequential"` marks the last run of the page (fills in order
   * and may break across pages). M1 plans omit it.
   */
  balanceMode?: "balanced" | "sequential";
  /** Absolute page coordinate in points (origin = page top-left, includes margins). */
  xPt: number;
  /** Absolute page coordinate in points (origin = page top-left, includes margins). */
  yPt: number;
  widthPt: number;
  heightPt: number;
}

/** Where one block was placed. */
export interface BlockPlacement {
  blockId: string;
  kind: LayoutBlockKind;
  sectionId: string;
  /** 1-based page number. */
  page: number;
  /** 0-based index into `PagePlan.pages[page - 1]`. */
  frame: number;
  frameId: string;
  /**
   * 0-based physical order in which the backend should draw placements. This is
   * the order in `PagePlan.placements`; a deferred full-width block can make it
   * differ from `readingOrder`.
   */
  order: number;
  /**
   * 0-based reading order among placeable blocks (page-break markers are not
   * placed, so they do not consume a position). Under
   * `fullWidthPlacement: "auto"` the composer may backfill later column blocks
   * before an earlier full-width block; `order` and `readingOrder` expose that.
   */
  readingOrder: number;
  /**
   * Absolute vertical position of the block's top edge on the page, in points.
   * Same coordinate system as `PageFrame.yPt`: it includes the page's top margin.
   */
  startYPt: number;
  /** Absolute vertical position of the block's bottom edge on the page, in points. */
  endYPt: number;
  /** Always false in M1: the composer places atomic blocks. */
  split: false;
}

/** Diagnostic codes emitted by the composer. */
export type LayoutDiagnosticCode =
  | "empty-page-suppressed"
  | "chapter-start"
  | "explicit-page-break"
  | "page-break-ignored"
  | "full-width-moved"
  | "full-width-unused-space"
  | "full-width-bottom-unsupported"
  | "full-width-deferred"
  | "full-width-floated"
  | "block-overflow"
  | "keep-unsatisfied"
  | "column-balance-not-implemented"
  | "measurement-missing"
  | "redundant-break-after"
  | "full-width-columnized";

export type LayoutDiagnosticSeverity = "info" | "warning" | "error";

/** One actionable composer diagnostic. `details` carries numbers for verification tools. */
export interface LayoutDiagnostic {
  code: LayoutDiagnosticCode;
  severity: LayoutDiagnosticSeverity;
  message: string;
  blockId?: string;
  sectionId?: string;
  /** 1-based page number, when the diagnostic refers to one. */
  page?: number;
  details?: Readonly<Record<string, number | string | boolean>>;
}

/** Aggregate numbers for verification and the diagnostics panel. */
export interface LayoutPlanStats {
  pageCount: number;
  columnCount: number;
  contentWidthPt: number;
  contentHeightPt: number;
  /** Sum of placed block heights. */
  usedHeightPt: number;
  /**
   * Unused space over all pages in column-height points:
   * `Σ page (columns × contentHeight - placed block heights)`. A full-width
   * block's height is counted once, not once per column.
   */
  unusedHeightPt: number;
  fullWidthPlacements: number;
  forcedPageBreaks: number;
  movedFullWidthBlocks: number;
  /** Full-width blocks deferred to a later page under `fullWidthPlacement: "auto"`. */
  deferredFullWidthBlocks: number;
  /** Column blocks backfilled onto a page before an earlier deferred full-width block. */
  backfilledBlocks: number;
}

/**
 * The backend-neutral layout result: pages, placements and diagnostics.
 *
 * Backend note (M1): a LaTeX column run followed by an inline full-width band may
 * be rendered with a balanced `multicols`, which can compress the run and place
 * the rendered band above `startYPt`. Block↔page assignment, frame ownership,
 * chapter boundaries and page count remain authoritative; exact band geometry
 * needs the M2 fixed-height column macro (optionally with an explicit frame
 * balance mode).
 *
 * The plan is plain JSON: `JSON.parse(JSON.stringify(plan))` round-trips it.
 * Numbering: `pages` is a 0-based array and `pages[page - 1]` is a 1-based page
 * number; `frame` (an index into the page's frame array), `order` and
 * `readingOrder` are 0-based. `placements[].order` is the physical drawing order
 * and equals the array index; `readingOrder` is the block's 0-based position in
 * the flattened document.
 */
export interface PagePlan {
  /** Plan format version; bump on incompatible contract changes. */
  schemaVersion: 1;
  /**
   * `pages[page - 1]` lists that page's frames in vertical stack order: a page is
   * a sequence of column segments and full-width bands (a full-width block may
   * sit inline, between two column segments), so frames are not necessarily
   * bands-first.
   */
  pages: PageFrame[][];
  placements: BlockPlacement[];
  diagnostics: LayoutDiagnostic[];
  stats: LayoutPlanStats;
}

/**
 * The LaTeX rendering backend over a shared `PagePlan`.
 */
export interface LayoutBackend {
  readonly id: "latex";
  readonly measurementMode: MeasurementMode;
  /** Optional measurement adapter; backends that render from supplied plans omit it. */
  measure?(document: LayoutDocument, template: LayoutTemplate): MeasurementMap | Promise<MeasurementMap>;
  /** Render the plan (plus the source document for text/styles) to backend output. */
  render(plan: PagePlan, document: LayoutDocument, template: LayoutTemplate): string | Promise<string>;
}

/** Default policies used by new layout templates. */
export const DEFAULT_LAYOUT_POLICIES: LayoutPolicies = {
  fullWidthPlacement: "next-page-top",
  chapterStartsNewPage: true,
  keepHeadingWithNext: true,
  balanceColumns: false,
};

/**
 * Build a complete layout template from required page dimensions.
 *
 * @param page Physical page geometry; margins/columns/gutter may be omitted.
 * @param policies Policy overrides over `DEFAULT_LAYOUT_POLICIES`.
 * @returns A usable template for the composer and backends.
 */
export function createLayoutTemplate(
  page: { widthPt: number; heightPt: number } & Partial<Omit<PageGeometry, "widthPt" | "heightPt">>,
  policies: Partial<LayoutPolicies> = {},
): LayoutTemplate {
  return {
    page: {
      widthPt: page.widthPt,
      heightPt: page.heightPt,
      marginPt: page.marginPt ?? { topPt: 54, rightPt: 54, bottomPt: 54, leftPt: 54 },
      columns: page.columns ?? 2,
      gutterPt: page.gutterPt ?? 21,
    },
    policies: { ...DEFAULT_LAYOUT_POLICIES, ...policies },
  };
}

/**
 * A4 page with the theme's 54pt margins, two columns and a 21pt gutter.
 *
 * This matches the reference layout scale used by the current preview and is a
 * convenient default for tests, mock plans and the first backend integration.
 *
 * @param policies Policy overrides.
 * @param page Page geometry overrides (for example a single-column template).
 * @returns The A4 default template.
 */
export function createA4Template(policies: Partial<LayoutPolicies> = {}, page: Partial<Omit<PageGeometry, "widthPt" | "heightPt">> = {}): LayoutTemplate {
  return createLayoutTemplate({ widthPt: 595.28, heightPt: 841.89, ...page }, policies);
}
