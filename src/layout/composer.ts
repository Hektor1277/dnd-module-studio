import type {
  BlockMeasurement,
  BlockPlacement,
  BreakAfter,
  BreakBefore,
  KeepRule,
  LayoutBlock,
  LayoutBlockKind,
  LayoutDiagnostic,
  LayoutDocument,
  LayoutFloat,
  LayoutPlanStats,
  LayoutSection,
  LayoutSpan,
  LayoutTemplate,
  MeasurementMap,
  PageFrame,
  PagePlan,
} from "./types";

/** Fallback block heights used when a measurement is missing, in points. */
export const FALLBACK_BLOCK_HEIGHTS: Readonly<Record<LayoutBlockKind, number>> = {
  heading: 26,
  paragraph: 48,
  callout: 64,
  table: 76,
  image: 96,
  statBlock: 180,
  list: 36,
  divider: 12,
  pageBreak: 0,
  toc: 44,
};

/** Hints after defaults and template policies are applied. */
export interface ResolvedLayoutHints {
  span: LayoutSpan;
  float: LayoutFloat;
  keep: KeepRule;
  breakBefore: BreakBefore;
  breakAfter: BreakAfter;
}

/** Page geometry derived from the template, in points. */
export interface ComposerGeometry {
  leftPt: number;
  topPt: number;
  contentWidthPt: number;
  contentHeightPt: number;
  columnWidthPt: number;
  columns: number;
  gutterPt: number;
}

/**
 * Resolve a block's layout hints against template policies.
 *
 * Blocks without hints flow in a column; headings inherit the template's
 * keep-with-next policy; all break requests default to `auto`.
 *
 * @param block Block to resolve.
 * @param template Template providing the heading keep policy.
 * @returns Hints with every field set.
 */
export function resolveLayoutHints(block: LayoutBlock, template: LayoutTemplate): ResolvedLayoutHints {
  const hints = block.hints ?? {};
  const defaultKeep: KeepRule = block.kind === "heading" && template.policies.keepHeadingWithNext ? "with-next" : "auto";
  return {
    span: hints.span ?? "column",
    float: hints.float ?? "none",
    keep: hints.keep ?? defaultKeep,
    breakBefore: hints.breakBefore ?? "auto",
    breakAfter: hints.breakAfter ?? "auto",
  };
}

/**
 * Derive the composer geometry from a template.
 *
 * @param template Page template (columns are clamped to 1..3).
 * @returns Column and content geometry in points.
 */
export function composerGeometry(template: LayoutTemplate): ComposerGeometry {
  const { widthPt, heightPt, marginPt, gutterPt } = template.page;
  const columns = Math.max(1, Math.min(3, Math.round(template.page.columns)));
  const contentWidthPt = Math.max(0, widthPt - marginPt.leftPt - marginPt.rightPt);
  const contentHeightPt = Math.max(0, heightPt - marginPt.topPt - marginPt.bottomPt);
  const columnWidthPt = Math.max(0, (contentWidthPt - gutterPt * (columns - 1)) / columns);
  return { leftPt: marginPt.leftPt, topPt: marginPt.topPt, contentWidthPt, contentHeightPt, columnWidthPt, columns, gutterPt };
}

interface ColumnSegment {
  kind: "columns";
  /** 0-based segment index on its page; used for frame ids. */
  index: number;
  /** Absolute page y where the segment starts. */
  topPt: number;
  /** Available height for each column in this segment. */
  heightPt: number;
  usedPt: number[];
  currentColumn: number;
  frameIndices: number[];
  hasContent: boolean;
}

interface FullSegment {
  kind: "full";
  index: number;
  topPt: number;
  heightPt: number;
  frameIndex: number;
  blockId: string;
}

type PageSegment = ColumnSegment | FullSegment;

interface PageBuild {
  /** 1-based page number. */
  number: number;
  frames: PageFrame[];
  segments: PageSegment[];
  /** Open columns segment; null when the page has no room left. */
  current: ColumnSegment | null;
  /** Absolute bottom of the finalized segment stack. */
  stackBottomPt: number;
  /** Total height of blocks placed on this page. */
  usedPt: number;
  /** True once a column-flow block has been placed on this page. */
  hasColumnFlow: boolean;
  /** Next column-segment index (segment 0 owns the page top). */
  nextColumnSegmentIndex: number;
  /** Number of full-width bands placed on this page so far. */
  fullBandCount: number;
  /** Full-width blocks queued while this page kept filling columns. */
  deferredCount: number;
  /** Column blocks placed on this page after a full-width block was deferred. */
  backfilledBlocks: number;
  overflowed: boolean;
}

interface DeferredBlock {
  block: LayoutBlock;
  sectionId: string;
  readingOrder: number;
  hint: ResolvedLayoutHints;
  heightPt: number;
}

interface BlockHeights {
  columnPt: number;
  fullPt: number;
}

interface ComposeState {
  template: LayoutTemplate;
  geometry: ComposerGeometry;
  heights: Map<string, BlockHeights>;
  pages: PageFrame[][];
  placements: BlockPlacement[];
  diagnostics: LayoutDiagnostic[];
  deferred: DeferredBlock[];
  page: PageBuild;
  physicalOrder: number;
  stats: LayoutPlanStats;
}

function startColumnsSegment(index: number, topPt: number, heightPt: number, columns: number): ColumnSegment {
  return {
    kind: "columns",
    index,
    topPt,
    heightPt,
    usedPt: Array.from({ length: columns }, () => 0),
    currentColumn: 0,
    frameIndices: Array.from({ length: columns }, () => -1),
    hasContent: false,
  };
}

function startPage(pageNumber: number, geometry: ComposerGeometry): PageBuild {
  return {
    number: pageNumber,
    frames: [],
    segments: [],
    current: startColumnsSegment(0, geometry.topPt, geometry.contentHeightPt, geometry.columns),
    stackBottomPt: geometry.topPt,
    usedPt: 0,
    hasColumnFlow: false,
    nextColumnSegmentIndex: 1,
    fullBandCount: 0,
    deferredCount: 0,
    backfilledBlocks: 0,
    overflowed: false,
  };
}

function segmentMaxUsed(segment: ColumnSegment): number {
  return segment.hasContent ? Math.max(...segment.usedPt) : 0;
}

function roundPt(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Unused space on a page, in column-height points.
 *
 * Total capacity is `columns × contentHeight`; every placed block counts once
 * (a full-width band's height is not multiplied by the column count and is not
 * subtracted twice). This is the definition WP5 recomputes independently.
 */
function pageUnusedHeight(state: ComposeState, page: PageBuild): number {
  const capacityPt = state.geometry.contentHeightPt * state.geometry.columns;
  return Math.max(0, capacityPt - page.usedPt);
}

function pushDiagnostic(state: ComposeState, diagnostic: LayoutDiagnostic): void {
  state.diagnostics.push(diagnostic);
}

function addPlacement(state: ComposeState, block: LayoutBlock, sectionId: string, frameIndex: number, readingOrder: number, startYPt: number, heightPt: number): void {
  const frame = state.page.frames[frameIndex];
  state.placements.push({
    blockId: block.id,
    kind: block.kind,
    sectionId,
    page: state.page.number,
    frame: frameIndex,
    frameId: frame.id,
    order: state.physicalOrder,
    readingOrder,
    startYPt: roundPt(startYPt),
    endYPt: roundPt(startYPt + heightPt),
    split: false,
  });
  state.physicalOrder += 1;
  state.page.usedPt += heightPt;
}

/**
 * Create a column frame on demand for the segment currently in use.
 *
 * Frames are created with the segment's capacity; a mid-page full-width band
 * truncates the frames of the segment above it before the band is inserted.
 */
function ensureColumnFrame(state: ComposeState, segment: ColumnSegment, column: number): number {
  const existing = segment.frameIndices[column];
  if (existing >= 0) return existing;
  const { geometry } = state;
  const frame: PageFrame = {
    id: `${state.page.number}/${segment.index === 0 ? `column-${column}` : `column-${column}-s${segment.index}`}`,
    page: state.page.number,
    column,
    kind: "column",
    xPt: roundPt(geometry.leftPt + column * (geometry.columnWidthPt + geometry.gutterPt)),
    yPt: roundPt(segment.topPt),
    widthPt: roundPt(geometry.columnWidthPt),
    heightPt: roundPt(segment.heightPt),
  };
  state.page.frames.push(frame);
  const index = state.page.frames.length - 1;
  segment.frameIndices[column] = index;
  return index;
}

/** Close the current page, keeping only pages that actually received a placement. */
function closePage(state: ComposeState): void {
  const page = state.page;
  if (page.frames.length > 0) {
    if (!page.overflowed) state.stats.unusedHeightPt += pageUnusedHeight(state, page);
    if (page.deferredCount > 0 && page.backfilledBlocks > 0) {
      pushDiagnostic(state, {
        code: "full-width-floated",
        severity: "info",
        message: `第 ${page.number} 页在全宽块之后回填了 ${page.backfilledBlocks} 个栏内块，阅读顺序已记录。`,
        page: page.number,
        details: { page: page.number, backfilledBlocks: page.backfilledBlocks },
      });
      state.stats.backfilledBlocks += page.backfilledBlocks;
    }
    state.pages.push(page.frames);
  }
  state.page = startPage(state.pages.length + 1, state.geometry);
}

/**
 * Finalize the open columns segment above an inline full-width band.
 *
 * The segment's frames are truncated to the tallest used column so the band can
 * start immediately below the existing content. Returns the band's top y.
 */
function finalizeColumnsForBand(state: ComposeState): number {
  const page = state.page;
  const segment = page.current;
  if (!segment) return page.stackBottomPt;
  const used = segmentMaxUsed(segment);
  for (const frameIndex of segment.frameIndices) {
    if (frameIndex >= 0) page.frames[frameIndex].heightPt = roundPt(used);
  }
  if (segment.hasContent) page.stackBottomPt = segment.topPt + used;
  page.segments.push(segment);
  page.current = null;
  return page.stackBottomPt;
}

/** Insert a full-width band at the current stack position and reopen columns below it. */
function insertFullBand(state: ComposeState, deferred: DeferredBlock): void {
  const page = state.page;
  const { geometry } = state;
  const bandTop = finalizeColumnsForBand(state);
  const frame: PageFrame = {
    id: `${page.number}/full-${page.fullBandCount}`,
    page: page.number,
    column: -1,
    kind: "full",
    xPt: roundPt(geometry.leftPt),
    yPt: roundPt(bandTop),
    widthPt: roundPt(geometry.contentWidthPt),
    heightPt: roundPt(deferred.heightPt),
  };
  page.frames.push(frame);
  page.fullBandCount += 1;
  state.stats.fullWidthPlacements += 1;
  addPlacement(state, deferred.block, deferred.sectionId, page.frames.length - 1, deferred.readingOrder, bandTop, deferred.heightPt);
  page.stackBottomPt = bandTop + deferred.heightPt;
  page.segments.push({ kind: "full", index: page.segments.length, topPt: bandTop, heightPt: deferred.heightPt, frameIndex: page.frames.length - 1, blockId: deferred.block.id });
  if (deferred.heightPt > geometry.contentHeightPt) {
    page.overflowed = true;
    pushDiagnostic(state, {
      code: "block-overflow",
      severity: "error",
      message: `全宽块“${deferred.block.id}”高于整页（${roundPt(deferred.heightPt)}pt > ${roundPt(geometry.contentHeightPt)}pt），页面会溢出。`,
      blockId: deferred.block.id,
      sectionId: deferred.sectionId,
      page: page.number,
      details: { blockHeightPt: roundPt(deferred.heightPt), contentHeightPt: roundPt(geometry.contentHeightPt) },
    });
  }
  const remaining = geometry.topPt + geometry.contentHeightPt - page.stackBottomPt;
  page.current = remaining > 0.5
    ? startColumnsSegment(page.nextColumnSegmentIndex, page.stackBottomPt, remaining, geometry.columns)
    : null;
  if (page.current) page.nextColumnSegmentIndex += 1;
}

/** Whether a full-width band can be placed inline below the content already on this page. */
function canPlaceBandInline(state: ComposeState, heightPt: number): boolean {
  const page = state.page;
  if (page.usedPt === 0) return heightPt <= state.geometry.contentHeightPt + 0.01;
  const segment = page.current;
  if (!segment) return false;
  const bandTopRel = segment.topPt - state.geometry.topPt + segmentMaxUsed(segment);
  return bandTopRel + heightPt <= state.geometry.contentHeightPt + 0.01;
}

/**
 * Move deferred full-width blocks onto the current page.
 *
 * Called right after a page closes or at the end of the document, when the page
 * is about to receive new content. Deferred blocks keep their reading order.
 */
function drainDeferredBands(state: ComposeState): void {
  while (state.deferred.length > 0) {
    const page = state.page;
    if (!page.current) {
      closePage(state);
      continue;
    }
    const next = state.deferred[0];
    if (!canPlaceBandInline(state, next.heightPt) && page.usedPt > 0) {
      closePage(state);
      continue;
    }
    state.deferred.shift();
    insertFullBand(state, next);
    if (!state.page.current) closePage(state);
  }
}

function placeFullWidth(state: ComposeState, block: LayoutBlock, sectionId: string, readingOrder: number, hint: ResolvedLayoutHints, heightPt: number): void {
  if (hint.float === "bottom") {
    pushDiagnostic(state, {
      code: "full-width-bottom-unsupported",
      severity: "info",
      message: `全宽块“${block.id}”请求页底浮动；M1 按当前位置/页顶放置并记录，M2 再实现页底。`,
      blockId: block.id,
      sectionId,
      page: state.page.number,
    });
  }
  const deferred: DeferredBlock = { block, sectionId, readingOrder, hint, heightPt };
  const policy = state.template.policies.fullWidthPlacement;

  // Inline placement: the band goes directly below the content already on this
  // page, the columns above are truncated, and column flow continues below.
  if ((policy === "auto" || policy === "inline") && canPlaceBandInline(state, heightPt)) {
    insertFullBand(state, deferred);
    if (!state.page.current) closePage(state);
    return;
  }

  if (policy === "auto") {
    // Cannot fit inline: defer to the next page top and keep filling this page
    // with later column blocks; `order` vs `readingOrder` records the reorder.
    state.deferred.push(deferred);
    state.page.deferredCount += 1;
    state.stats.deferredFullWidthBlocks += 1;
    const segment = state.page.current;
    const usedBelow = segment ? segment.topPt - state.geometry.topPt + segmentMaxUsed(segment) : state.geometry.contentHeightPt;
    pushDiagnostic(state, {
      code: "full-width-deferred",
      severity: "info",
      message: `全宽块“${block.id}”无法在当前位置内联放置，延迟到下一页顶部；第 ${state.page.number} 页继续回填后续栏内块。`,
      blockId: block.id,
      sectionId,
      page: state.page.number,
      details: {
        page: state.page.number,
        readingOrder,
        fullHeightPt: roundPt(heightPt),
        remainingHeightPt: roundPt(Math.max(0, state.geometry.contentHeightPt - usedBelow)),
      },
    });
    return;
  }

  // Strict policies (and the inline fallback): consecutive full-width bands may
  // still stack while the page has no column content; once column flow started
  // the page ends and the band starts the next page.
  if (state.page.hasColumnFlow) {
    const unusedPt = pageUnusedHeight(state, state.page);
    pushDiagnostic(state, {
      code: "full-width-moved",
      severity: "warning",
      message: `全宽块“${block.id}”之前有内容，按“${policy}”移到下一页顶部；第 ${state.page.number} 页提前结束。`,
      blockId: block.id,
      sectionId,
      page: state.page.number,
      details: { unusedHeightPt: roundPt(unusedPt), policy },
    });
    pushDiagnostic(state, {
      code: "full-width-unused-space",
      severity: "info",
      message: `第 ${state.page.number} 页剩余 ${roundPt(unusedPt)}pt 未被使用（计入空白预算）。`,
      blockId: block.id,
      page: state.page.number,
      details: { unusedHeightPt: roundPt(unusedPt) },
    });
    state.stats.movedFullWidthBlocks += 1;
    closePage(state);
    drainDeferredBands(state);
  }
  insertFullBand(state, deferred);
  if (!state.page.current) closePage(state);
}

/** Pre-compute both candidate heights per block and report missing measurements once. */
function resolveDocumentHeights(document: LayoutDocument, template: LayoutTemplate, measurements: MeasurementMap, diagnostics: LayoutDiagnostic[]): Map<string, BlockHeights> {
  const heights = new Map<string, BlockHeights>();
  const finite = (value: number | undefined, fallback: number): number => (typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : fallback);
  document.sections.forEach((section) => {
    section.blocks.forEach((block) => {
      if (block.kind === "pageBreak") return;
      const measurement: BlockMeasurement | undefined = measurements[block.id];
      const hint = resolveLayoutHints(block, template);
      const fallback = FALLBACK_BLOCK_HEIGHTS[block.kind];
      const columnSource = measurement?.columnHeightPt ?? measurement?.fullHeightPt;
      const fullSource = measurement?.fullHeightPt ?? measurement?.columnHeightPt;
      const resolved: BlockHeights = { columnPt: finite(columnSource, fallback), fullPt: finite(fullSource, fallback) };
      const preferred = hint.span === "full" ? measurement?.fullHeightPt : measurement?.columnHeightPt;
      if (preferred === undefined) {
        diagnostics.push({
          code: "measurement-missing",
          severity: "warning",
          message: `块“${block.id}”缺少 ${hint.span} 宽度测量值，使用${columnSource !== undefined || fullSource !== undefined ? "另一宽度" : "按类型回退"}高度。`,
          blockId: block.id,
          sectionId: section.id,
          details: {
            blockId: block.id,
            span: hint.span,
            usedHeightPt: Math.round((hint.span === "full" ? resolved.fullPt : resolved.columnPt) * 100) / 100,
            fallbackKind: columnSource === undefined && fullSource === undefined,
          },
        });
      }
      heights.set(block.id, resolved);
    });
  });
  return heights;
}

function heightFor(state: ComposeState, block: LayoutBlock, span: LayoutSpan): number {
  const entry = state.heights.get(block.id);
  if (!entry) return FALLBACK_BLOCK_HEIGHTS[block.kind] ?? 0;
  return span === "full" ? entry.fullPt : entry.columnPt;
}

/** Look ahead for the next column-flow block in the same section (keep-with-next pair). */
function nextColumnBlockHeight(state: ComposeState, section: LayoutSection, index: number): number | null {
  for (let cursor = index + 1; cursor < section.blocks.length; cursor += 1) {
    const candidate = section.blocks[cursor];
    if (candidate.kind === "pageBreak") return null;
    const hint = resolveLayoutHints(candidate, state.template);
    if (hint.span === "full") return null;
    return heightFor(state, candidate, "column");
  }
  return null;
}

function breakPage(state: ComposeState, options: { code: LayoutDiagnostic["code"]; message: string; blockId?: string; sectionId?: string; details?: LayoutDiagnostic["details"] }): boolean {
  if (state.page.frames.length === 0) {
    pushDiagnostic(state, {
      code: "page-break-ignored",
      severity: "info",
      message: `${options.message}（当前页为空，已忽略，避免生成空白页。）`,
      blockId: options.blockId,
      sectionId: options.sectionId,
      page: state.page.number,
    });
    return false;
  }
  pushDiagnostic(state, {
    code: options.code,
    severity: "info",
    message: options.message,
    blockId: options.blockId,
    sectionId: options.sectionId,
    page: state.page.number,
    ...(options.details ? { details: options.details } : {}),
  });
  state.stats.forcedPageBreaks += 1;
  closePage(state);
  drainDeferredBands(state);
  return true;
}

/** Move to the next column of the current segment, or to a new page. */
function advanceColumn(state: ComposeState): void {
  const segment = state.page.current;
  if (segment && segment.currentColumn + 1 < state.geometry.columns) {
    segment.currentColumn += 1;
    return;
  }
  closePage(state);
  drainDeferredBands(state);
}

function placeColumnBlock(state: ComposeState, block: LayoutBlock, sectionId: string, readingOrder: number, hint: ResolvedLayoutHints, heightPt: number, keepWithNextPt: number | null): void {
  const { geometry } = state;
  // Keep-with-next: prefer a column where the heading and its next block fit together.
  const segment = state.page.current;
  if (keepWithNextPt !== null && hint.keep === "with-next" && segment?.hasContent) {
    const pairHeight = heightPt + keepWithNextPt;
    const remaining = segment.heightPt - segment.usedPt[segment.currentColumn];
    const columnHasContent = segment.usedPt[segment.currentColumn] > 0;
    if (columnHasContent && pairHeight <= geometry.contentHeightPt && remaining < pairHeight) {
      // Keep the pair together: use the next column when the pair fits one, and
      // start a new page when the current segment is too shallow for the pair.
      if (pairHeight <= segment.heightPt) advanceColumn(state);
      else {
        closePage(state);
        drainDeferredBands(state);
      }
    }
  }
  for (;;) {
    const page = state.page;
    const current = page.current;
    if (!current) {
      closePage(state);
      drainDeferredBands(state);
      continue;
    }
    const column = current.currentColumn;
    const remaining = current.heightPt - current.usedPt[column];
    if (heightPt <= remaining) {
      const frameIndex = ensureColumnFrame(state, current, column);
      const startY = current.topPt + current.usedPt[column];
      current.usedPt[column] += heightPt;
      current.hasContent = true;
      page.hasColumnFlow = true;
      addPlacement(state, block, sectionId, frameIndex, readingOrder, startY, heightPt);
      if (page.deferredCount > 0) page.backfilledBlocks += 1;
      return;
    }
    if (column + 1 < geometry.columns && heightPt <= current.heightPt) {
      current.currentColumn = column + 1;
      continue;
    }
    if (heightPt > geometry.contentHeightPt) {
      // Taller than any page: place atomically and diagnose instead of hunting
      // for a page where it cannot fit.
      const frameIndex = ensureColumnFrame(state, current, 0);
      const startY = current.topPt;
      current.usedPt[0] = heightPt;
      current.hasContent = true;
      page.hasColumnFlow = true;
      page.overflowed = true;
      addPlacement(state, block, sectionId, frameIndex, readingOrder, startY, heightPt);
      pushDiagnostic(state, {
        code: "block-overflow",
        severity: "error",
        message: `块“${block.id}”高于整页可用高度（${roundPt(heightPt)}pt > ${roundPt(geometry.contentHeightPt)}pt），无法完整放置。`,
        blockId: block.id,
        sectionId,
        page: page.number,
        details: { blockHeightPt: roundPt(heightPt), contentHeightPt: roundPt(geometry.contentHeightPt) },
      });
      return;
    }
    closePage(state);
    drainDeferredBands(state);
  }
}

function buildStats(state: ComposeState): LayoutPlanStats {
  return {
    pageCount: state.pages.length,
    columnCount: state.geometry.columns,
    contentWidthPt: roundPt(state.geometry.contentWidthPt),
    contentHeightPt: roundPt(state.geometry.contentHeightPt),
    usedHeightPt: roundPt(state.placements.reduce((total, placement) => total + (placement.endYPt - placement.startYPt), 0)),
    unusedHeightPt: roundPt(state.stats.unusedHeightPt),
    fullWidthPlacements: state.stats.fullWidthPlacements,
    forcedPageBreaks: state.stats.forcedPageBreaks,
    movedFullWidthBlocks: state.stats.movedFullWidthBlocks,
    deferredFullWidthBlocks: state.stats.deferredFullWidthBlocks,
    backfilledBlocks: state.stats.backfilledBlocks,
  };
}

/**
 * Compose a semantic document into pages, columns and block placements.
 *
 * The composer is deterministic, pure and backend-neutral: it never measures or
 * renders anything itself. Placement strategy (M1):
 *
 * - Column blocks fill the current column, then the next column, then a new page.
 * - A full-width block is placed **inline** below the content already on the
 *   page when it fits (`auto` / `inline` policies): the columns above the band
 *   are truncated to their used height, the band starts at that y, and column
 *   flow continues below the band. This keeps planned pages compact.
 * - When an inline band does not fit, `auto` defers it to the next page top and
 *   backfills later column blocks (`order`/`readingOrder` record the reorder);
 *   strict policies finish the current page and record the exact unused space.
 * - Headings with keep-with-next move to a fresh column when the pair does not
 *   fit, so the heading is not stranded at a column bottom.
 * - `pageBreak` blocks and `breakBefore: "page"` end the page; breaks on an
 *   empty page are ignored so the plan never contains a blank page.
 * - Sections always start a new page when `chapterStartsNewPage` is set, even
 *   after deferred full-width bands.
 * - Blocks taller than the page are placed atomically and reported with
 *   `block-overflow`, so no content silently disappears.
 *
 * @param document Semantic document (sections in reading order).
 * @param template Page geometry and placement policies.
 * @param measurements Natural block heights keyed by block id (pt).
 * @returns A JSON-serializable `PagePlan`.
 */
export function composeLayout(document: LayoutDocument, template: LayoutTemplate, measurements: MeasurementMap): PagePlan {
  const geometry = composerGeometry(template);
  const diagnostics: LayoutDiagnostic[] = [];
  const state: ComposeState = {
    template,
    geometry,
    heights: resolveDocumentHeights(document, template, measurements, diagnostics),
    pages: [],
    placements: [],
    diagnostics,
    deferred: [],
    page: startPage(1, geometry),
    physicalOrder: 0,
    stats: {
      pageCount: 0,
      columnCount: geometry.columns,
      contentWidthPt: 0,
      contentHeightPt: 0,
      usedHeightPt: 0,
      unusedHeightPt: 0,
      fullWidthPlacements: 0,
      forcedPageBreaks: 0,
      movedFullWidthBlocks: 0,
      deferredFullWidthBlocks: 0,
      backfilledBlocks: 0,
    },
  };

  if (template.policies.balanceColumns) {
    pushDiagnostic(state, {
      code: "column-balance-not-implemented",
      severity: "info",
      message: "模板请求栏平衡；M1 composer 采用顺序填充，未做平衡（M2 实现）。",
    });
  }

  let readingOrder = 0;
  /** Page-break blocks already consumed by a kept heading moved across them. */
  const consumedPageBreaks = new Set<string>();
  document.sections.forEach((section, sectionIndex) => {
    /** Start a new section page; deferred bands of the previous section get their own page first. */
    function beginSectionPage(): void {
      const hadContent = state.page.frames.length > 0;
      let boundary = false;
      if (hadContent) {
        closePage(state);
        boundary = true;
      }
      if (state.deferred.length > 0) {
        drainDeferredBands(state);
        if (state.page.frames.length > 0) {
          closePage(state);
          boundary = true;
        }
      }
      if (boundary) {
        pushDiagnostic(state, {
          code: "chapter-start",
          severity: "info",
          message: `章节“${section.id}”从新页开始。`,
          sectionId: section.id,
        });
        state.stats.forcedPageBreaks += 1;
      }
    }

    if (sectionIndex > 0 && template.policies.chapterStartsNewPage) beginSectionPage();

    section.blocks.forEach((block, blockIndex) => {
      // `readingOrder` numbers placeable blocks only; page-break markers are not
      // placed and therefore do not consume a reading position.
      const blockReadingOrder = readingOrder;
      if (block.kind !== "pageBreak") readingOrder += 1;
      // Deferred bands belong at the top of the page that receives the next content.
      if (state.page.frames.length === 0 && state.deferred.length > 0) drainDeferredBands(state);
      const hint = resolveLayoutHints(block, template);
      if (block.kind === "pageBreak") {
        if (consumedPageBreaks.has(block.id)) return;
        breakPage(state, { code: "explicit-page-break", message: `分页块“${block.id}”结束当前页。`, blockId: block.id, sectionId: section.id });
        return;
      }
      // A kept heading followed by an authored page break belongs to the page
      // after the break; move it there and consume the break marker so the
      // heading is not stranded on the previous page (keep-with-next).
      const followingBlock = section.blocks[blockIndex + 1];
      if (hint.keep === "with-next" && followingBlock?.kind === "pageBreak" && !consumedPageBreaks.has(followingBlock.id)) {
        consumedPageBreaks.add(followingBlock.id);
        if (hint.breakBefore !== "page" && state.page.frames.length > 0) {
          breakPage(state, {
            code: "explicit-page-break",
            message: `块“${block.id}”带 keep 且下一块是分页，标题移到分页后的新页（分页块被 keep 消费）。`,
            blockId: block.id,
            sectionId: section.id,
            details: { keepBlockId: block.id, consumedPageBreakId: followingBlock.id, reason: "keep-with-next" },
          });
        }
      }
      if (hint.breakBefore === "page") {
        breakPage(state, { code: "explicit-page-break", message: `块“${block.id}”请求页前分页。`, blockId: block.id, sectionId: section.id });
      } else if (hint.breakBefore === "column") {
        // A column break only means something when the current column already has content.
        const segment = state.page.current;
        if (segment && segment.usedPt[segment.currentColumn] > 0) advanceColumn(state);
      }

      if (hint.span === "full") {
        placeFullWidth(state, block, section.id, blockReadingOrder, hint, heightFor(state, block, "full"));
      } else {
        const keepWithNextPt = hint.keep === "with-next" ? nextColumnBlockHeight(state, section, blockIndex) : null;
        placeColumnBlock(state, block, section.id, blockReadingOrder, hint, heightFor(state, block, "column"), keepWithNextPt);
      }

      if (hint.breakAfter === "page") {
        if (state.page.frames.length > 0) {
          breakPage(state, { code: "explicit-page-break", message: `块“${block.id}”请求页后分页。`, blockId: block.id, sectionId: section.id });
        } else {
          pushDiagnostic(state, {
            code: "redundant-break-after",
            severity: "info",
            message: `块“${block.id}”的页后分页在空页上重复，已忽略。`,
            blockId: block.id,
            sectionId: section.id,
          });
        }
      }
    });
  });

  closePage(state);
  if (state.deferred.length > 0) {
    drainDeferredBands(state);
    closePage(state);
  }
  if (state.pages.length === 0) {
    pushDiagnostic(state, { code: "empty-page-suppressed", severity: "info", message: "文档没有可放置的内容，未生成页面。" });
  }

  // Keep-with-next verification: a kept block should share its page with the
  // following column block; otherwise the plan explains the orphan.
  const hintsById = new Map<string, ResolvedLayoutHints>();
  document.sections.forEach((section) => {
    section.blocks.forEach((block) => hintsById.set(block.id, resolveLayoutHints(block, template)));
  });
  const placementsByReading = [...state.placements].sort((left, right) => left.readingOrder - right.readingOrder);
  placementsByReading.forEach((placement, index) => {
    const hint = hintsById.get(placement.blockId);
    if (!hint || hint.keep !== "with-next" || hint.span === "full") return;
    const next = placementsByReading[index + 1];
    if (!next) return;
    const nextHint = hintsById.get(next.blockId);
    if (!nextHint || nextHint.span === "full") return;
    if (next.page !== placement.page) {
      pushDiagnostic(state, {
        code: "keep-unsatisfied",
        severity: "warning",
        message: `块“${placement.blockId}”要求与下一块同页，但下一块被排到第 ${next.page} 页。`,
        blockId: placement.blockId,
        sectionId: placement.sectionId,
        page: placement.page,
        details: { blockPage: placement.page, followingPage: next.page },
      });
    }
  });

  return {
    schemaVersion: 1,
    pages: state.pages,
    placements: state.placements,
    diagnostics: state.diagnostics,
    stats: buildStats(state),
  };
}
