/**
 * Density strategy for full-width StatBlocks (M3-1).
 *
 * Full-width stat blocks are design elements, but when one lands alone on a page
 * (a "band-only" page) it often wastes most of the page. This module detects
 * those pages from a composed `PagePlan` and converts the responsible stat
 * blocks to column flow (`span: "column"`), recomposing until the plan stops
 * improving (default: at most two rounds).
 *
 * The module is pure: it never measures, renders or mutates the input document.
 * Callers provide the document, template and measurements (the same values passed
 * to `composeLayout`), plus optionally the already-composed plan. The returned
 * `plan` contains `full-width-columnized` diagnostics; `convertedBlockIds` lets
 * the editor update the project's legacy `span` fields before compiling.
 *
 * Conversion rules:
 * - wasteful pages are considered: band-only pages (every placement is in a
 *   full-width frame) and mixed pages (full-width blocks plus column content)
 *   whose utilization is below the threshold;
 * - only `targetKinds` blocks (default: `statBlock`) with `span: "full"` convert;
 * - pages at/above the threshold are treated as intentional full-width layouts;
 * - a block stays full-width when its column height exceeds the page content
 *   height or when the measurement has no column height (`skipped`);
 * - image/toc blocks are never converted.
 */
import { composeLayout } from "./composer";
import type {
  BlockPlacement,
  LayoutBlock,
  LayoutBlockKind,
  LayoutDiagnostic,
  LayoutDocument,
  LayoutTemplate,
  MeasurementMap,
  PageFrame,
  PagePlan,
} from "./types";

/** Default maximum number of compose/convert rounds. */
export const DEFAULT_DENSITY_MAX_ROUNDS = 2;
/** Pages below this utilization count as wasteful when they are band-only. */
export const DEFAULT_DENSITY_UTILIZATION_THRESHOLD = 0.8;
/** Block kinds the density strategy may convert by default. */
export const DEFAULT_DENSITY_TARGET_KINDS: readonly LayoutBlockKind[] = ["statBlock"];

/** Why a full-width block was converted to column flow. */
export type DensityReason = "band-only-page" | "low-utilization";

/** One full-width block converted to column flow. */
export interface ColumnizableStat {
  blockId: string;
  sectionId: string;
  kind: LayoutBlockKind;
  /** Page the block occupied when the conversion was detected. */
  page: number;
  /** Page the block lands on after all rounds. */
  finalPage: number;
  reason: DensityReason;
  /** Utilization of the detected band-only page (0..1). */
  pageUtilization: number;
  fullHeightPt: number;
  columnHeightPt: number;
  /** 1-based conversion round. */
  round: number;
}

/** Why a full-width block was kept full-width. */
export type DensitySkipReason = "column-too-tall" | "missing-column-measurement";

/** A full-width block that matched a wasteful page but could not be converted. */
export interface DensitySkippedBlock {
  blockId: string;
  sectionId: string;
  page: number;
  reason: DensitySkipReason;
  columnHeightPt?: number;
  contentHeightPt: number;
}

/** One compose/convert round. */
export interface DensityRoundResult {
  round: number;
  convertedBlockIds: string[];
  pagesBefore: number;
  pagesAfter: number;
  unusedBeforePt: number;
  unusedAfterPt: number;
  bandOnlyWasteBefore: number;
  bandOnlyWasteAfter: number;
  /** True when the round was rolled back because it did not improve the plan. */
  reverted: boolean;
}

/** Measured effect of the density pass. */
export interface DensityReport {
  pagesBefore: number;
  pagesAfter: number;
  unusedBeforePt: number;
  unusedAfterPt: number;
  /** Pages whose placements are all full-width frames. */
  bandOnlyPagesBefore: number;
  bandOnlyPagesAfter: number;
  /** Band-only pages below the utilization threshold. */
  bandOnlyWasteBefore: number;
  bandOnlyWasteAfter: number;
  /** Mixed pages (full + column placements) below the threshold that contain a full target block. */
  mixedWastePagesBefore: number;
  mixedWastePagesAfter: number;
  /** Waste pages (band-only or mixed) that still contain a convertible target block (should be 0). */
  convertibleStatWasteBefore: number;
  convertibleStatWasteAfter: number;
  convertedBlocks: number;
  skippedBlocks: number;
  rounds: number;
}

/** Options accepted by {@link applyAutoColumnDensity}. */
export interface DensityInput {
  /** Semantic document composed by the plan. */
  document: LayoutDocument;
  /** Template the plan was composed with. */
  template: LayoutTemplate;
  /** Measurement map keyed by block id; target blocks need `columnHeightPt`. */
  measurements: MeasurementMap;
  /** Already-composed base plan; composed internally when omitted. */
  plan?: PagePlan;
  /** Maximum compose/convert rounds; defaults to 2. */
  maxRounds?: number;
  /** Band-only page utilization below this value is wasteful; defaults to 0.8. */
  utilizationThreshold?: number;
  /** Block kinds the strategy may convert; defaults to `["statBlock"]`. */
  targetKinds?: readonly LayoutBlockKind[];
}

/** Options for {@link findColumnizableStatBlocks}. */
export type DensityFindOptions = Pick<DensityInput, "utilizationThreshold" | "targetKinds">;

/** Result of {@link applyAutoColumnDensity}. */
export interface DensityResult {
  /** Document with converted blocks' `hints.span` set to `"column"`. */
  document: LayoutDocument;
  /** Final plan; contains `full-width-columnized` diagnostics. */
  plan: PagePlan;
  convertedBlockIds: string[];
  conversions: ColumnizableStat[];
  skipped: DensitySkippedBlock[];
  diagnostics: LayoutDiagnostic[];
  rounds: DensityRoundResult[];
  report: DensityReport;
}

interface ResolvedDensityOptions {
  maxRounds: number;
  utilizationThreshold: number;
  targetKinds: readonly LayoutBlockKind[];
}

interface PageFlow {
  page: number;
  placements: BlockPlacement[];
  frames: PageFrame[];
  hasFull: boolean;
  hasColumn: boolean;
  bandOnly: boolean;
  utilization: number;
}

interface CandidateScan {
  convertible: ColumnizableStat[];
  skipped: DensitySkippedBlock[];
}

function resolveOptions(input: DensityFindOptions & Pick<DensityInput, "maxRounds">): ResolvedDensityOptions {
  const maxRounds = input.maxRounds === undefined ? DEFAULT_DENSITY_MAX_ROUNDS : Math.max(1, Math.floor(input.maxRounds));
  const threshold = input.utilizationThreshold === undefined ? DEFAULT_DENSITY_UTILIZATION_THRESHOLD : input.utilizationThreshold;
  const utilizationThreshold = Number.isFinite(threshold) ? Math.max(0, Math.min(1, threshold)) : DEFAULT_DENSITY_UTILIZATION_THRESHOLD;
  const targetKinds = input.targetKinds?.length ? input.targetKinds : DEFAULT_DENSITY_TARGET_KINDS;
  return { maxRounds, utilizationThreshold, targetKinds };
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Build per-page placement/frame summaries used by detection and reporting. */
function analyzePlan(plan: PagePlan): PageFlow[] {
  const capacity = plan.stats.contentHeightPt * plan.stats.columnCount;
  const byPage = new Map<number, BlockPlacement[]>();
  for (const placement of plan.placements) {
    const list = byPage.get(placement.page) ?? [];
    list.push(placement);
    byPage.set(placement.page, list);
  }
  return plan.pages.map((frames, index) => {
    const page = index + 1;
    const placements = byPage.get(page) ?? [];
    const hasFull = placements.some((placement) => frames[placement.frame]?.kind === "full");
    const hasColumn = placements.some((placement) => frames[placement.frame]?.kind === "column");
    const bandOnly = placements.length > 0 && hasFull && !hasColumn;
    const used = placements.reduce((total, placement) => total + (placement.endYPt - placement.startYPt), 0);
    return { page, placements, frames, hasFull, hasColumn, bandOnly, utilization: capacity > 0 ? used / capacity : 0 };
  });
}

/**
 * A page is a density target when it is wasteful and carries a full-width block:
 * band-only pages (only full placements) or mixed pages (full + column content).
 * Pages at/above the threshold are considered intentional full-width layouts.
 */
function isWastePage(flow: PageFlow, threshold: number): boolean {
  return flow.hasFull && flow.utilization < threshold;
}

function contentHeightOf(plan: PagePlan): number {
  return plan.stats.contentHeightPt;
}

/** Scan wasteful pages for convertible target blocks plus blocks kept full-width. */
function scanCandidates(document: LayoutDocument, plan: PagePlan, measurements: MeasurementMap, options: ResolvedDensityOptions): CandidateScan {
  const blockById = new Map<string, LayoutBlock>();
  const sectionByBlock = new Map<string, string>();
  for (const section of document.sections) {
    for (const block of section.blocks) {
      blockById.set(block.id, block);
      sectionByBlock.set(block.id, section.id);
    }
  }
  const contentHeightPt = contentHeightOf(plan);
  const convertible: ColumnizableStat[] = [];
  const skipped = new Map<string, DensitySkippedBlock>();
  for (const flow of analyzePlan(plan)) {
    if (!isWastePage(flow, options.utilizationThreshold)) continue;
    for (const placement of flow.placements) {
      if (flow.frames[placement.frame]?.kind !== "full") continue;
      const block = blockById.get(placement.blockId);
      if (!block || !options.targetKinds.includes(block.kind)) continue;
      if (block.hints?.span !== "full") continue;
      const measurement = measurements[block.id];
      const columnHeightPt = measurement?.columnHeightPt;
      const fullHeightPt = measurement?.fullHeightPt ?? columnHeightPt;
      if (columnHeightPt === undefined || !Number.isFinite(columnHeightPt)) {
        skipped.set(block.id, {
          blockId: block.id,
          sectionId: sectionByBlock.get(block.id) ?? placement.sectionId,
          page: flow.page,
          reason: "missing-column-measurement",
          contentHeightPt,
        });
        continue;
      }
      if (columnHeightPt > contentHeightPt) {
        skipped.set(block.id, {
          blockId: block.id,
          sectionId: sectionByBlock.get(block.id) ?? placement.sectionId,
          page: flow.page,
          reason: "column-too-tall",
          columnHeightPt,
          contentHeightPt,
        });
        continue;
      }
      convertible.push({
        blockId: block.id,
        sectionId: sectionByBlock.get(block.id) ?? placement.sectionId,
        kind: block.kind,
        page: flow.page,
        finalPage: flow.page,
        reason: flow.bandOnly ? "band-only-page" : "low-utilization",
        pageUtilization: round3(flow.utilization),
        fullHeightPt: fullHeightPt ?? 0,
        columnHeightPt,
        round: 0,
      });
    }
  }
  return { convertible, skipped: [...skipped.values()] };
}

/**
 * Find full-width target blocks on wasteful band-only pages.
 *
 * Detection only; the document is not modified. Blocks whose column height
 * exceeds the content height or is missing are omitted (see
 * {@link applyAutoColumnDensity} for the skipped list).
 *
 * @param document Semantic document.
 * @param plan Composed plan for `document`.
 * @param measurements Measurement map keyed by block id.
 * @param options Threshold and target kinds.
 * @returns Convertible blocks in page/placement order.
 */
export function findColumnizableStatBlocks(document: LayoutDocument, plan: PagePlan, measurements: MeasurementMap, options: DensityFindOptions = {}): ColumnizableStat[] {
  return scanCandidates(document, plan, measurements, resolveOptions(options)).convertible;
}

/** Copy the document with the given blocks' span hint set to `column`. */
function convertSpans(document: LayoutDocument, blockIds: ReadonlySet<string>): LayoutDocument {
  return {
    sections: document.sections.map((section) => ({
      ...section,
      blocks: section.blocks.map((block): LayoutBlock => (blockIds.has(block.id) ? { ...block, hints: { ...(block.hints ?? {}), span: "column" } } : block)),
    })),
  };
}

interface PlanSummary {
  pages: number;
  unusedPt: number;
  bandOnlyPages: number;
  bandOnlyWaste: number;
  mixedWastePages: number;
  convertibleStatWaste: number;
}

function summarizePlan(document: LayoutDocument, plan: PagePlan, measurements: MeasurementMap, options: ResolvedDensityOptions): PlanSummary {
  const flows = analyzePlan(plan);
  const blockById = new Map<string, LayoutBlock>();
  for (const section of document.sections) for (const block of section.blocks) blockById.set(block.id, block);
  const contentHeightPt = plan.stats.contentHeightPt;
  let bandOnlyPages = 0;
  let bandOnlyWaste = 0;
  let mixedWastePages = 0;
  let convertibleStatWaste = 0;
  for (const flow of flows) {
    if (flow.bandOnly) bandOnlyPages += 1;
    if (!isWastePage(flow, options.utilizationThreshold)) continue;
    if (flow.bandOnly) bandOnlyWaste += 1;
    if (flow.hasColumn) {
      const hasTargetFullBlock = flow.placements.some((placement) => {
        const block = blockById.get(placement.blockId);
        return flow.frames[placement.frame]?.kind === "full" && block !== undefined && options.targetKinds.includes(block.kind) && block.hints?.span === "full";
      });
      if (hasTargetFullBlock) mixedWastePages += 1;
    }
    const hasConvertible = flow.placements.some((placement) => {
      if (flow.frames[placement.frame]?.kind !== "full") return false;
      const block = blockById.get(placement.blockId);
      if (!block || !options.targetKinds.includes(block.kind) || block.hints?.span !== "full") return false;
      const columnHeightPt = measurements[block.id]?.columnHeightPt;
      return columnHeightPt !== undefined && Number.isFinite(columnHeightPt) && columnHeightPt <= contentHeightPt;
    });
    if (hasConvertible) convertibleStatWaste += 1;
  }
  return { pages: plan.pages.length, unusedPt: plan.stats.unusedHeightPt, bandOnlyPages, bandOnlyWaste, mixedWastePages, convertibleStatWaste };
}

function mergeSkipped(target: Map<string, DensitySkippedBlock>, entries: readonly DensitySkippedBlock[]): void {
  for (const entry of entries) if (!target.has(entry.blockId)) target.set(entry.blockId, entry);
}

/**
 * Apply the automatic full-width StatBlock → column density strategy.
 *
 * Composes (or accepts) the base plan, converts full-width target blocks that
 * waste a band-only page, and repeats for up to `maxRounds`. A round is rolled
 * back when it does not reduce page count, band-only waste or unused space.
 *
 * @param input Document, template, measurements, optional base plan and options.
 * @returns Converted document, final plan (with diagnostics), conversions and report.
 */
export function applyAutoColumnDensity(input: DensityInput): DensityResult {
  const options = resolveOptions(input);
  const measurements = input.measurements;
  let currentDocument = input.document;
  let currentPlan = input.plan ?? composeLayout(input.document, input.template, measurements);
  const baseSummary = summarizePlan(currentDocument, currentPlan, measurements, options);
  const conversions: ColumnizableStat[] = [];
  const skipped = new Map<string, DensitySkippedBlock>();
  const rounds: DensityRoundResult[] = [];
  const convertedIds = new Set<string>();

  for (let round = 1; round <= options.maxRounds; round += 1) {
    const scan = scanCandidates(currentDocument, currentPlan, measurements, options);
    mergeSkipped(skipped, scan.skipped);
    const fresh = scan.convertible.filter((candidate) => !convertedIds.has(candidate.blockId));
    if (fresh.length === 0) break;
    const idSet = new Set(fresh.map((candidate) => candidate.blockId));
    const nextDocument = convertSpans(currentDocument, idSet);
    const nextPlan = composeLayout(nextDocument, input.template, measurements);
    const before = summarizePlan(currentDocument, currentPlan, measurements, options);
    const after = summarizePlan(nextDocument, nextPlan, measurements, options);
    const improved = nextPlan.pages.length < currentPlan.pages.length
      || after.bandOnlyWaste < before.bandOnlyWaste
      || after.mixedWastePages < before.mixedWastePages
      || (nextPlan.pages.length === currentPlan.pages.length && nextPlan.stats.unusedHeightPt < currentPlan.stats.unusedHeightPt - 0.5);
    const roundResult: DensityRoundResult = {
      round,
      convertedBlockIds: fresh.map((candidate) => candidate.blockId),
      pagesBefore: before.pages,
      pagesAfter: after.pages,
      unusedBeforePt: round3(before.unusedPt),
      unusedAfterPt: round3(after.unusedPt),
      bandOnlyWasteBefore: before.bandOnlyWaste,
      bandOnlyWasteAfter: after.bandOnlyWaste,
      reverted: !improved,
    };
    rounds.push(roundResult);
    if (!improved) break;
    for (const candidate of fresh) convertedIds.add(candidate.blockId);
    conversions.push(...fresh.map((candidate): ColumnizableStat => ({ ...candidate, round })));
    currentDocument = nextDocument;
    currentPlan = nextPlan;
  }

  const finalPagesByBlock = new Map(currentPlan.placements.map((placement) => [placement.blockId, placement.page]));
  const finalized = conversions.map((conversion): ColumnizableStat => ({ ...conversion, finalPage: finalPagesByBlock.get(conversion.blockId) ?? conversion.page }));
  const diagnostics: LayoutDiagnostic[] = finalized.map((conversion) => ({
    code: "full-width-columnized",
    severity: "info",
    message: `全宽资料块“${conversion.blockId}”在第 ${conversion.page} 页单独占页（利用率 ${Math.round(conversion.pageUtilization * 100)}%），第 ${conversion.round} 轮改为栏内放置。`,
    blockId: conversion.blockId,
    sectionId: conversion.sectionId,
    page: conversion.finalPage,
    details: {
      blockId: conversion.blockId,
      detectedPage: conversion.page,
      finalPage: conversion.finalPage,
      reason: conversion.reason,
      pageUtilization: conversion.pageUtilization,
      fullHeightPt: round3(conversion.fullHeightPt),
      columnHeightPt: round3(conversion.columnHeightPt),
      round: conversion.round,
    },
  }));
  const finalPlan: PagePlan = { ...currentPlan, diagnostics: [...currentPlan.diagnostics, ...diagnostics] };
  const finalSummary = summarizePlan(currentDocument, finalPlan, measurements, options);
  return {
    document: currentDocument,
    plan: finalPlan,
    convertedBlockIds: finalized.map((conversion) => conversion.blockId),
    conversions: finalized,
    skipped: [...skipped.values()],
    diagnostics,
    rounds,
    report: {
      pagesBefore: baseSummary.pages,
      pagesAfter: finalSummary.pages,
      unusedBeforePt: round3(baseSummary.unusedPt),
      unusedAfterPt: round3(finalSummary.unusedPt),
      bandOnlyPagesBefore: baseSummary.bandOnlyPages,
      bandOnlyPagesAfter: finalSummary.bandOnlyPages,
      bandOnlyWasteBefore: baseSummary.bandOnlyWaste,
      bandOnlyWasteAfter: finalSummary.bandOnlyWaste,
      mixedWastePagesBefore: baseSummary.mixedWastePages,
      mixedWastePagesAfter: finalSummary.mixedWastePages,
      convertibleStatWasteBefore: baseSummary.convertibleStatWaste,
      convertibleStatWasteAfter: finalSummary.convertibleStatWaste,
      convertedBlocks: finalized.length,
      skippedBlocks: skipped.size,
      rounds: rounds.filter((round) => !round.reverted).length,
    },
  };
}
