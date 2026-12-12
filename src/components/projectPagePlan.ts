import { composeLayout } from "../layout/composer";
import { applyAutoColumnDensity } from "../layout/density";
import type { ColumnizableStat, DensityRoundResult, DensitySkippedBlock } from "../layout/density";
import { mockMeasureProject, resolveProjectMeasurements } from "../layout/measurement";
import type { MeasurementCacheStatus } from "../layout/measurement";
import { adaptProjectForLayout } from "../layout/projectAdapter";
import type { SyntheticLayoutBlock } from "../layout/projectAdapter";
import type {
  LayoutDiagnostic,
  LayoutPlanStats,
  LayoutTemplate,
  MeasurementMap,
  PageFrame,
  PagePlan,
} from "../layout/types";
import { migrateHeadingLevelScheme, resolveLayoutBackend } from "../model";
import type { Project } from "../model";
import type { PreviewPlanMeta } from "./PaperPagination";
import { visiblePlanDiagnostics } from "./planDiagnostics";

/** Measurement adapter used for the editor's synchronous plan generation. */
export type ProjectPlanMeasurementMode = "mock" | "cache";

/** Options for the project plan builder. */
export interface ProjectPagePlanOptions {
  /**
   * Run WP1's auto-column density pass (user-approved): wasteful standalone
   * full-width stat blocks flow inside one column. Defaults to true.
   */
  autoColumnStats?: boolean;
  /** Maximum density compose/convert rounds (WP1 caps this at 2). */
  densityMaxRounds?: number;
  /**
   * Optional precomputed measurements (for example an imported LaTeX
   * measurement cache). Defaults to the backend's deterministic mock adapter.
   */
  measurements?: MeasurementMap;
  /**
   * Versioned desktop measurement cache (object or JSON text), for example the
   * text returned by the Tauri `read_measurement_cache` command. When it is
   * missing, stale or for another geometry, the builder falls back to the mock
   * adapter and records the reason in `measurementCacheStatus`.
   */
  measurementCache?: unknown;
  /**
   * Reject the plan instead of falling back to mock when the cache cannot be
   * used. Defaults to false (browser/offline builds still get a plan).
   */
  requireCache?: boolean;
  /**
   * Pass `includeFrontMatterHeading: true` to the project adapter. The editor
   * keeps the historical default (false); the M2/M3 reference plans and the
   * measurement-cache parity run use true so the title page participates in the
   * plan. Both variants consume the same measurement cache.
   */
  adapterIncludeFrontMatterHeading?: boolean;
}

/** Summary of the auto-column density pass, surfaced in the compile log/UI. */
export interface ProjectAutoDensitySummary {
  pagesBefore: number;
  pagesAfter: number;
  convertedBlockIds: readonly string[];
  conversions: readonly ColumnizableStat[];
  skipped: readonly DensitySkippedBlock[];
  rounds: readonly DensityRoundResult[];
  bandOnlyWasteBefore: number;
  bandOnlyWasteAfter: number;
  unusedBeforePt: number;
  unusedAfterPt: number;
}

/** A project-wide page plan produced by the editor before compiling/exporting. */
export interface ProjectPagePlan {
  plan: PagePlan;
  template: LayoutTemplate;
  measurements: MeasurementMap;
  diagnostics: readonly LayoutDiagnostic[];
  synthetic: readonly SyntheticLayoutBlock[];
  adapterWarnings: readonly string[];
  measurementMode: ProjectPlanMeasurementMode;
  /** Validation result of the desktop measurement cache (when one was passed). */
  measurementCacheStatus?: MeasurementCacheStatus;
  /** Measurement-resolution warnings (cache rejected/partial, mock fallback). */
  measurementWarnings?: readonly string[];
  generatedAt: string;
  /** Stat block ids converted from full-width to column by the density pass. */
  convertedBlockIds: readonly string[];
  /** Project copy with the converted stat blocks set to `span: "column"` for rendering. */
  adjustedProject: Project;
  density?: ProjectAutoDensitySummary;
  /** Set when the density pass threw; the base plan is used instead. */
  densityError?: string;
}

/** Result of building the project page plan; failures fall back to the legacy renderer. */
export type ProjectPagePlanResult = { ok: true; value: ProjectPagePlan } | { ok: false; error: string };

/**
 * Build the page plan for a whole project.
 *
 * Uses the WP1 project adapter (`adaptProjectForLayout`) for the document,
 * synthetic chapter headings/opening images and the page template; measurements
 * come from the LaTeX backend's deterministic measurement adapter, and the
 * composer is WP1's pure `composeLayout`. When auto-column density is enabled
 * (default), WP1 `applyAutoColumnDensity` may convert wasteful standalone
 * full-width stat blocks to column flow; the resulting project copy is returned
 * for the renderer and the converted block ids are logged by the App.
 *
 * The measurements are estimates (the App cannot run the TeX measurement pass or
 * measure every chapter in the DOM synchronously). They are a real
 * `MeasurementMap`; plans built from them are still real WP1 `PagePlan`s and are
 * labelled `measurementMode: "mock"`.
 *
 * @param project Project to compose.
 * @param options Auto-column density options.
 * @returns A complete plan bundle, or a human-readable failure reason.
 */
export function buildProjectPagePlan(project: Project, options: ProjectPagePlanOptions = {}): ProjectPagePlanResult {
  try {
    // Keep the plan on the same migrated project the renderer will see.
    const currentProject = migrateHeadingLevelScheme(project);
    if (currentProject.settings.layoutMode === "source-positioned") {
      return { ok: false, error: "source-positioned 项目使用参考渲染器，不生成页面计划。" };
    }
    if (!currentProject.chapters?.length) return { ok: false, error: "项目没有章节，无法生成页面计划。" };
    // The editor keeps its historical adapter default even with a cache; callers
    // that need the M2/M3 reference adapter variant (title page as a synthetic
    // plan band) pass `adapterIncludeFrontMatterHeading: true` explicitly.
    const adapted = adaptProjectForLayout(
      currentProject,
      options.adapterIncludeFrontMatterHeading === true ? { includeFrontMatterHeading: true } : {},
    );
    // Desktop measurement cache first (versioned + fingerprint checked); the
    // deterministic mock adapter is the browser fallback and the legacy
    // `options.measurements` injection stays supported for callers that already
    // provide a MeasurementMap.
    const resolved = options.measurements
      ? undefined
      : resolveProjectMeasurements(currentProject, adapted.template, options.measurementCache, {
          document: adapted.document,
          synthetic: adapted.synthetic,
        });
    if (options.requireCache && (!resolved || resolved.source !== "cache")) {
      const reason = resolved?.cacheStatus.reason ?? "not-provided";
      return { ok: false, error: `真实测量缓存不可用（${reason}），已拒绝回退到 mock（requireCache=true）。` };
    }
    const measurements = options.measurements ?? resolved?.measurements ?? mockMeasureProject(currentProject, adapted.template, { document: adapted.document, synthetic: adapted.synthetic });
    const measurementMode: ProjectPlanMeasurementMode = resolved?.source ?? "mock";
    const measurementWarnings = resolved?.warnings ?? [];
    const measurementCacheStatus = resolved?.cacheStatus;
    const adapterWarnings = [...adapted.warnings, ...measurementWarnings];
    const basePlan = composeLayout(adapted.document, adapted.template, measurements);
    let plan = basePlan;
    let convertedBlockIds: readonly string[] = [];
    let density: ProjectAutoDensitySummary | undefined;
    let densityError: string | undefined;
    if (options.autoColumnStats !== false) {
      try {
        const result = applyAutoColumnDensity({
          document: adapted.document,
          template: adapted.template,
          measurements,
          plan: basePlan,
          maxRounds: options.densityMaxRounds ?? 2,
        });
        plan = result.plan;
        convertedBlockIds = result.convertedBlockIds;
        density = {
          pagesBefore: result.report.pagesBefore,
          pagesAfter: result.report.pagesAfter,
          convertedBlockIds: result.convertedBlockIds,
          conversions: result.conversions,
          skipped: result.skipped,
          rounds: result.rounds,
          bandOnlyWasteBefore: result.report.bandOnlyWasteBefore,
          bandOnlyWasteAfter: result.report.bandOnlyWasteAfter,
          unusedBeforePt: result.report.unusedBeforePt,
          unusedAfterPt: result.report.unusedAfterPt,
        };
      } catch (error) {
        // Density is an optimization: keep the base plan and report the failure.
        densityError = error instanceof Error ? error.message : String(error);
      }
    }
    return {
      ok: true,
      value: {
        plan,
        template: adapted.template,
        measurements,
        diagnostics: plan.diagnostics,
        synthetic: adapted.synthetic,
        adapterWarnings,
        measurementMode,
        ...(measurementCacheStatus ? { measurementCacheStatus } : {}),
        ...(measurementWarnings.length > 0 ? { measurementWarnings } : {}),
        generatedAt: new Date().toISOString(),
        convertedBlockIds,
        adjustedProject: applyColumnStatConversions(currentProject, convertedBlockIds),
        ...(density ? { density } : {}),
        ...(densityError ? { densityError } : {}),
      },
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Human-readable one-line plan summary for the compile log and notices. */
export function planSummaryLine(plan: PagePlan, project?: Project): string {
  const { pageCount, fullWidthPlacements, movedFullWidthBlocks, deferredFullWidthBlocks } = plan.stats;
  const diagnostics = project ? visiblePlanDiagnostics(project, plan.diagnostics) : plan.diagnostics;
  return `页面计划：${pageCount} 页 · 全宽放置 ${fullWidthPlacements} · 诊断 ${diagnostics.length}（全宽块移位 ${movedFullWidthBlocks}，延迟 ${deferredFullWidthBlocks}）`;
}

/** Multi-line plan summary plus the first diagnostics, for the compile log. */
export function planSummaryLines(plan: PagePlan, heading = "页面计划（WP1 composer + 估算测量）", project?: Project): string {
  const diagnostics = (project ? visiblePlanDiagnostics(project, plan.diagnostics) : plan.diagnostics).slice(0, 12).map((diagnostic) => {
    const where = diagnostic.page ? `第 ${diagnostic.page} 页` : "全文";
    return `- [${diagnostic.severity}] ${diagnostic.code}（${where}）：${diagnostic.message}`;
  });
  return [heading, planSummaryLine(plan, project), ...diagnostics].join("\n");
}

function sliceStats(plan: PagePlan, placements: PagePlan["placements"], pageCount: number): LayoutPlanStats {
  const usedHeightPt = placements.reduce((total, placement) => total + (placement.endYPt - placement.startYPt), 0);
  const fullWidthPlacements = placements.filter((placement) => placement.frame === -1 || plan.pages[placement.page - 1]?.[placement.frame]?.kind === "full").length;
  return {
    ...plan.stats,
    pageCount,
    usedHeightPt: Math.round(usedHeightPt * 100) / 100,
    unusedHeightPt: Math.round((pageCount * plan.stats.columnCount * plan.stats.contentHeightPt - usedHeightPt) * 100) / 100,
    fullWidthPlacements,
  };
}

/**
 * Extract one chapter's pages from a project-wide plan for the content preview.
 *
 * The editor previews one chapter at a time, while the compiled PDF consumes the
 * whole-document plan. This function renumbers the chapter's pages to 1..n,
 * remaps frames/placements ({@link PagePlan} numbering contract), filters the
 * chapter's diagnostics and recomputes `order`/`readingOrder`/`stats` so the
 * preview renders exactly the same placements the PDF backend will draw for that
 * section. `stats` are slice-scoped: page/height/full-width counters are
 * recomputed, and break/full-width counters derive from the surviving
 * diagnostics instead of the project totals.
 *
 * @param plan Whole-project plan.
 * @param chapterId Chapter/section id to extract.
 * @returns A standalone chapter plan, or null when the chapter has no placements.
 */
export function sliceChapterPlan(plan: PagePlan, chapterId: string): PagePlan | null {
  const placements = plan.placements.filter((placement) => placement.sectionId === chapterId);
  if (placements.length === 0) return null;
  const pageNumbers = [...new Set(placements.map((placement) => placement.page))].sort((left, right) => left - right);
  const frameMap = new Map<string, { page: number; frame: number; frameId: string }>();
  const frames: PageFrame[][] = [];
  for (const [pageIndex, page] of pageNumbers.entries()) {
    const relativePage = pageIndex + 1;
    const usedFrames = new Set(placements.filter((placement) => placement.page === page).map((placement) => placement.frame));
    const pageFrames: PageFrame[] = [];
    for (const [frameIndex, frame] of (plan.pages[page - 1] ?? []).entries()) {
      if (!usedFrames.has(frameIndex)) continue;
      const newFrameIndex = pageFrames.length;
      const newId = `${relativePage}/${frame.id.split("/").slice(1).join("/")}`;
      pageFrames.push({ ...frame, id: newId, page: relativePage });
      frameMap.set(`${page}|${frameIndex}`, { page: relativePage, frame: newFrameIndex, frameId: newId });
    }
    frames.push(pageFrames);
  }
  const remapped = placements.map((placement) => {
    const mapped = frameMap.get(`${placement.page}|${placement.frame}`);
    return {
      ...placement,
      page: mapped?.page ?? 1,
      frame: mapped?.frame ?? placement.frame,
      frameId: mapped?.frameId ?? placement.frameId,
    };
  });
  const byReading = [...remapped].sort((left, right) => left.readingOrder - right.readingOrder);
  byReading.forEach((placement, index) => { placement.readingOrder = index; });
  const byPhysical = [...remapped].sort((left, right) => left.order - right.order);
  byPhysical.forEach((placement, index) => { placement.order = index; });
  const diagnostics = plan.diagnostics
    .filter((diagnostic) => !diagnostic.sectionId || diagnostic.sectionId === chapterId)
    .map((diagnostic) => diagnostic.page && new Set(pageNumbers).has(diagnostic.page) ? { ...diagnostic, page: pageNumbers.indexOf(diagnostic.page) + 1 } : diagnostic);
  const fullWidthPlacements = placements.filter((placement) => plan.pages[placement.page - 1]?.[placement.frame]?.kind === "full").length;
  // Slice stats are scoped to this chapter: project-level counters must not leak
  // into the preview slice (WP5 audit: forcedPageBreaks was copied from the whole
  // document). Boundary counters derive from the diagnostics that survive the
  // section filter, so a slice with no diagnostics reports zero forced breaks.
  const boundaryDiagnostics = diagnostics.filter((diagnostic) => diagnostic.code === "explicit-page-break" || diagnostic.code === "chapter-start");
  const movedFullWidth = diagnostics.filter((diagnostic) => diagnostic.code === "full-width-moved").length;
  const deferredFullWidth = diagnostics.filter((diagnostic) => diagnostic.code === "full-width-deferred").length;
  return {
    schemaVersion: 1,
    pages: frames,
    placements: byPhysical,
    diagnostics,
    stats: {
      ...sliceStats(plan, placements, frames.length),
      fullWidthPlacements,
      forcedPageBreaks: boundaryDiagnostics.length,
      movedFullWidthBlocks: movedFullWidth,
      deferredFullWidthBlocks: deferredFullWidth,
      backfilledBlocks: 0,
    },
  };
}

/**
 * Apply WP1 auto-column density conversions to a project copy.
 *
 * Density reports the ids of full-width stat blocks that should flow inside one
 * column. The PDF renderer (legacy structural or plan-fixed) reads the project's
 * legacy `span` field for stat blocks, so the editor passes this adjusted copy
 * to `renderProject` while keeping the editable project state untouched. The
 * explicit `layoutHints.span` is updated too so a later adapter pass of the same
 * project copy stays column-scoped.
 *
 * @param project Editable project.
 * @param convertedBlockIds Stat block ids converted to column by the density API.
 * @returns A shallow copy with only those stat blocks changed, or the input when
 *   no block changes.
 */
export function applyColumnStatConversions(project: Project, convertedBlockIds: readonly string[]): Project {
  if (convertedBlockIds.length === 0) return project;
  const converted = new Set(convertedBlockIds);
  let changed = false;
  const chapters = project.chapters.map((chapter) => {
    const blocks = chapter.blocks.map((block) => {
      if (block.type !== "statBlock" || block.span !== "full" || !converted.has(block.id)) return block;
      changed = true;
      return { ...block, span: "column" as const, layoutHints: { ...(block.layoutHints ?? {}), span: "column" as const } };
    });
    return changed ? { ...chapter, blocks } : chapter;
  });
  return changed ? { ...project, chapters } : project;
}

/**
 * Preview metadata for a chapter extracted from the project-wide plan.
 *
 * The plan was composed with the deterministic measurement adapter, so it is a
 * real WP1 plan but its block heights are estimates; WP5/verification still
 * treats it as UNVERIFIED versus the TeX measurement pass.
 *
 * @param project Project that produced the plan.
 * @param chapterId Chapter/section id extracted for the preview.
 * @param measurementMode Measurement adapter used for the project plan.
 * @returns Metadata for the preview plan panel/export.
 */
export function documentPlanPreviewMeta(project: Project, chapterId: string, measurementMode: ProjectPlanMeasurementMode = "mock"): PreviewPlanMeta {
  const fromCache = measurementMode === "cache";
  return {
    status: "UNVERIFIED",
    source: fromCache ? "project-plan-latex-measurement-cache" : "project-plan-mock-measurement",
    backend: resolveLayoutBackend(project),
    documentScope: "chapter-preview",
    projectId: project.id,
    sectionId: chapterId,
    chapterId,
    pageSize: project.settings.pageSize,
    twoColumn: project.settings.twoColumn,
    generatedAt: new Date().toISOString(),
    notes: [
      fromCache
        ? `本预览使用编译时同一份项目 PagePlan 的 section 切片（measurementMode=cache，块高来自桌面端 LaTeX 测量缓存）。`
        : `本预览使用编译时同一份项目 PagePlan 的 section 切片（measurementMode=${measurementMode}，块高为确定性估算，非 TeX 测量）。`,
      "PDF 输出使用 structural 模式（委托现有 legacy flow 渲染，与无 plan 的 legacy 逐字节一致）；计划控制章节/全宽/显式分页意图，普通栏内自然分页，strict 页级未完全对齐（M2 limitation），故内容预览为近似。",
      "编辑器一次预览一个章节：pages/placement 已重编号为该章节内的 1..n。",
    ],
  };
}
