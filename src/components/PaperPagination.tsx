import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { pageDimensions, layoutBackendOptions, resolveLayoutBackend, toLayoutDocument } from "../model";
import type { Chapter, LayoutBlock, Project, ProjectLayoutBackend } from "../model";
import { composeLayout } from "../layout/composer";
import type { BlockMeasurement, LayoutDiagnostic, LayoutDiagnosticCode, LayoutDiagnosticSeverity, LayoutTemplate, MeasurementMap, PageFrame, PagePlan, BlockPlacement } from "../layout/types";
import { createLayoutTemplate } from "../layout/types";
import { visiblePlanDiagnostics } from "./planDiagnostics";

/** Paper margin used by the preview and the renderer, in PDF points. */
export const paperMarginPt = 54;
/** Vertical gap between two paper sheets, in logical preview pixels. */
export const paperPageGapPx = 26;
/** Column gap fallback used before the theme's computed value is available. */
const fallbackColumnGapPx = 22;

/** Synthetic layout block that reserves the page-one chapter header. */
export const PAGE_PLAN_HEADER_BLOCK_ID = "__paper-header";

export type PaperSpan = "column" | "full";

/** A block rendered in the chapter preview, before pagination. */
export interface PaperFlowItem {
  id: string;
  span: PaperSpan;
  node: ReactNode;
  /** Start this item on a new page; a null node is a pure page-break marker. */
  breakBefore?: boolean;
  /** Heading items contribute a keep-with-next height so they stay with the next block. */
  heading?: boolean;
}

/** A measured participation unit in the pagination flow. */
export interface PaperFlowUnit {
  id: string;
  height: number;
  span: PaperSpan;
  /** The following content starts on a new page. */
  breakBefore?: boolean;
  /** False for a pure page-break marker: the unit occupies no sheet space. */
  renders?: boolean;
}

export type PaperPageSegment =
  | { kind: "columns"; columns: PaperFlowUnit[][] }
  | { kind: "full"; unit: PaperFlowUnit };

/** One virtual page: a vertical stack of column columns sections and full-width blocks. */
export interface PaperPage {
  index: number;
  segments: PaperPageSegment[];
  /** The header (chapter title, opening image, cover metadata) is drawn on this page. */
  hasHeader: boolean;
  /** A single block taller than the page: the sheet grows instead of clipping it. */
  oversized: boolean;
}

/**
 * Assign measured units to virtual pages.
 *
 * This is the legacy front-end approximation retained for the pagination unit
 * tests. The editor preview now renders the shared `PagePlan` produced by the
 * layout composer; this helper stays as a documented fallback/reference and is
 * not used by `PaginatedPaper`.
 *
 * @param units Measured flow units in document order.
 * @param options Page content height, column count and optional header height on page one.
 * @returns Pages in reading order, at least one page.
 */
export function paginatePaperUnits(units: PaperFlowUnit[], options: { contentHeight: number; columnCount: 1 | 2; headerHeight?: number }): PaperPage[] {
  const pageHeight = Math.max(1, options.contentHeight);
  const columnCount = options.columnCount;
  const headerHeight = Math.max(0, options.headerHeight ?? 0);
  const pages: PaperPage[] = [];
  let page: PaperPage = { index: 1, segments: [], hasHeader: true, oversized: false };
  let remaining = pageHeight - headerHeight;
  let openColumns: PaperFlowUnit[][] | null = null;
  let columnHeights: number[] = [];
  let column = 0;

  const pageHasContent = (): boolean => page.segments.length > 0 || Boolean(openColumns && openColumns.some((items) => items.length > 0));
  const closeColumns = (): void => {
    if (!openColumns || openColumns.every((items) => items.length === 0)) {
      openColumns = null;
      columnHeights = [];
      column = 0;
      return;
    }
    const height = Math.max(...columnHeights);
    page.segments.push({ kind: "columns", columns: openColumns.map((items) => [...items]) });
    remaining -= height;
    openColumns = null;
    columnHeights = [];
    column = 0;
  };
  const flushPage = (keepEmpty = false): void => {
    closeColumns();
    // A page with only its header still owns a sheet and must be kept.
    if (page.segments.length > 0 || page.hasHeader || keepEmpty) pages.push(page);
    page = { index: pages.length + 1, segments: [], hasHeader: false, oversized: false };
    remaining = pageHeight;
  };
  const openColumnSegment = (): PaperFlowUnit[][] => {
    if (openColumns) return openColumns;
    if (remaining <= 0) flushPage();
    const created = Array.from({ length: columnCount }, () => [] as PaperFlowUnit[]);
    openColumns = created;
    columnHeights = Array.from({ length: columnCount }, () => 0);
    column = 0;
    return created;
  };
  const placeOnOwnPage = (unit: PaperFlowUnit): void => {
    flushPage();
    page.segments.push({ kind: "full", unit });
    if (unit.height > pageHeight) page.oversized = true;
    flushPage();
  };

  // A header taller than the page owns page one; content starts on page two.
  if (headerHeight >= pageHeight) {
    pages.push(page);
    page = { index: 2, segments: [], hasHeader: false, oversized: false };
    remaining = pageHeight;
  }

  for (const unit of units) {
    if (unit.breakBefore) {
      if (pageHasContent()) flushPage();
      if (unit.renders === false) continue;
      // A break-before unit with a node (e.g. the automatic contents) starts the new page.
    }
    if (unit.span === "full") {
      closeColumns();
      if (remaining < unit.height && page.segments.length > 0) flushPage();
      if (unit.height > pageHeight) {
        placeOnOwnPage(unit);
        continue;
      }
      page.segments.push({ kind: "full", unit });
      remaining -= unit.height;
      continue;
    }
    // A column unit taller than every column gets its own oversized page.
    if (unit.height > pageHeight) {
      closeColumns();
      page.segments.push({ kind: "columns", columns: Array.from({ length: columnCount }, (_, index) => index === 0 ? [unit] : [] as PaperFlowUnit[]) });
      page.oversized = true;
      flushPage();
      continue;
    }
    let columns = openColumnSegment();
    let capacity = Math.max(0, remaining);
    if (columnHeights[column] + unit.height <= capacity) {
      columns[column].push(unit);
      columnHeights[column] += unit.height;
    } else if (column + 1 < columnCount && unit.height <= capacity) {
      column += 1;
      columns[column].push(unit);
      columnHeights[column] += unit.height;
    } else {
      closeColumns();
      // The next column segment only starts on this page when the unit fits the
      // remaining page height; otherwise the unit starts the next sheet.
      if (unit.height > Math.max(0, remaining)) flushPage();
      columns = openColumnSegment();
      capacity = Math.max(0, remaining);
      columns[0].push(unit);
      columnHeights[0] += unit.height;
    }
    // Both columns are full: close the segment so the next unit starts a new band.
    if (columnHeights.every((height) => height >= capacity) && capacity > 0) closeColumns();
  }
  if (pageHasContent()) {
    closeColumns();
    pages.push(page);
  }
  if (pages.length === 0) pages.push({ index: 1, segments: [], hasHeader: Boolean(headerHeight), oversized: false });
  return pages.map((entry, index) => ({ ...entry, index: index + 1 }));
}

/** Logical paper geometry at 72 dpi; ScaledPaper later scales the whole sheet. */
export function paperGeometry(pageSize: Project["settings"]["pageSize"]): { pageWidth: number; pageHeight: number; contentWidth: number; contentHeight: number } {
  const page = pageDimensions(pageSize);
  const pageWidth = page.width / 25.4 * 72;
  const pageHeight = page.height / 25.4 * 72;
  return { pageWidth, pageHeight, contentWidth: pageWidth - 2 * paperMarginPt, contentHeight: pageHeight - 2 * paperMarginPt };
}

/** Product-facing labels for composer diagnostic codes (no coordinates). */
export const layoutDiagnosticLabels: Readonly<Record<LayoutDiagnosticCode, string>> = {
  "empty-page-suppressed": "空页已省略",
  "chapter-start": "章节起始",
  "explicit-page-break": "显式分页",
  "page-break-ignored": "重复分页已忽略",
  "full-width-moved": "全宽块移到下一页",
  "full-width-unused-space": "页面剩余空白",
  "full-width-bottom-unsupported": "页底浮动暂不支持",
  "full-width-deferred": "全宽块延迟（已重排）",
  "full-width-floated": "全宽块浮排（已重排）",
  "block-overflow": "块高于页面",
  "keep-unsatisfied": "保持规则未满足",
  "column-balance-not-implemented": "栏平衡未实现",
  "measurement-missing": "缺少测量值",
  "redundant-break-after": "重复页后分页",
  "full-width-columnized": "全宽资料块转栏内",
};

export interface LayoutDiagnosticGuidance {
  impact: string;
  cause: string;
  action: string;
  developer: string;
}

/** Product-facing explanation for each diagnostic. Keep this separate from the
 * composer message so backend wording can remain precise while the editor is
 * understandable to module authors. */
export const layoutDiagnosticGuidance: Readonly<Record<LayoutDiagnosticCode, LayoutDiagnosticGuidance>> = {
  "empty-page-suppressed": { impact: "预览计划省略空页；PDF 结果需另行核对", cause: "排版器发现空页并自动省略", action: "核对 PDF 页码", developer: "无需修复" },
  "chapter-start": { impact: "影响分页位置", cause: "章节被规则安排在新页开始", action: "如需连续排版，请检查章节设置", developer: "无需修复" },
  "explicit-page-break": { impact: "会强制换页", cause: "项目中存在显式分页块", action: "可删除或移动分页块", developer: "无需修复" },
  "page-break-ignored": { impact: "该分页不会再次产生空页", cause: "前一个块已经换页，重复分页被忽略", action: "可删除多余分页块", developer: "无需修复" },
  "full-width-moved": { impact: "全宽块位置改变，可能产生留白", cause: "当前位置剩余空间不足以容纳全宽块", action: "可调整前方内容或图片/块尺寸", developer: "通常无需修复" },
  "full-width-unused-space": { impact: "页面可能出现可见留白", cause: "全宽块按严格源顺序占用后续页面", action: "可改用允许回填的图片或块预设", developer: "无需修复" },
  "full-width-bottom-unsupported": { impact: "页底预设会退回安全位置", cause: "当前后端不支持页底浮动", action: "改用页顶、放大或普通跨栏预设", developer: "需要主题/后端支持时报告" },
  "full-width-deferred": { impact: "全宽块延后，正文可能回填空白", cause: "排版器为保持源顺序延迟放置", action: "检查块的顺序和回填选项", developer: "通常无需修复" },
  "full-width-floated": { impact: "全宽块浮排，位置可能与源位置不同", cause: "允许回填规则为避免大片留白进行重排", action: "若需严格顺序，选择严格模式", developer: "无需修复" },
  "block-overflow": { impact: "内容可能溢出页面或被拆分", cause: "单个块高度超过可用页面高度", action: "缩短内容、拆分块或减小图片", developer: "若拆分后仍溢出，需要开发者修复" },
  "keep-unsatisfied": { impact: "标题与后续内容可能被分开", cause: "保持在一起的空间约束无法满足", action: "缩短标题后的块或手动分页", developer: "通常无需修复" },
  "column-balance-not-implemented": { impact: "预览双栏底部高度可能不一致", cause: "当前页面计划不执行栏平衡", action: "核对 PDF 双栏底部；必要时调整内容", developer: "需要产品排版改进时报告" },
  "measurement-missing": { impact: "该块位置是估算值，预览可能偏差", cause: "预览未取得 DOM 或缓存测量值", action: "等待预览完成测量后重试", developer: "若持续出现需要开发者修复" },
  "redundant-break-after": { impact: "不会增加额外空页", cause: "连续分页被合并", action: "可删除重复分页块", developer: "无需修复" },
  "full-width-columnized": { impact: "预览计划将资料块转为栏内排版；PDF 内容需核对", cause: "全宽块高度或位置不适合当前页", action: "核对 PDF 中的块内容与位置", developer: "若 PDF 内容丢失需要开发者修复" },
};

const diagnosticSeverityLabels: Record<LayoutDiagnosticSeverity, string> = { error: "错误", warning: "警告", info: "信息" };

const diagnosticAttentionCodes: ReadonlySet<LayoutDiagnosticCode> = new Set([
  "block-overflow", "keep-unsatisfied", "full-width-bottom-unsupported",
  "full-width-unused-space", "measurement-missing", "full-width-columnized",
]);

function needsDiagnosticAttention(diagnostic: LayoutDiagnostic): boolean {
  return diagnosticAttentionCodes.has(diagnostic.code);
}

export function LayoutDiagnostics({ diagnostics, title, className, onNavigate, canNavigate }: { diagnostics: readonly LayoutDiagnostic[]; title: string; className: string; onNavigate?: (diagnostic: LayoutDiagnostic) => void; canNavigate?: (diagnostic: LayoutDiagnostic) => boolean }) {
  const [view, setView] = useState<"attention" | "automatic" | "all">("attention");
  const [severity, setSeverity] = useState<LayoutDiagnosticSeverity | "all">("all");
  if (diagnostics.length === 0) return null;
  const attentionCount = diagnostics.filter(needsDiagnosticAttention).length;
  const automaticCount = diagnostics.length - attentionCount;
  const visible = diagnostics.filter((diagnostic) => (view === "all" || needsDiagnosticAttention(diagnostic) === (view === "attention")) && (severity === "all" || diagnostic.severity === severity));
  return <details className={className}>
    <summary>{title}（需处理 {attentionCount} · 全部 {diagnostics.length}）</summary>
    <p className="diagnostic-scope">以下仅反映页面计划的预览估算；实际分页、断行和内容完整性以编译后的 PDF 核对结果为准。</p>
    <div className="diagnostic-filters" role="group" aria-label="按处理需求筛选诊断">
      <button type="button" aria-pressed={view === "attention"} onClick={() => setView("attention")}>仅显示需要处理（{attentionCount}）</button>
      <button type="button" aria-pressed={view === "automatic"} onClick={() => setView("automatic")}>自动信息（{automaticCount}）</button>
      <button type="button" aria-pressed={view === "all"} onClick={() => setView("all")}>全部（{diagnostics.length}）</button>
    </div>
    <div className="diagnostic-filters" role="group" aria-label="按严重程度筛选诊断">
      {(["all", "error", "warning", "info"] as const).map((level) => <button key={level} type="button" aria-pressed={severity === level} onClick={() => setSeverity(level)}>{level === "all" ? "全部级别" : diagnosticSeverityLabels[level]}（{level === "all" ? diagnostics.length : diagnostics.filter((item) => item.severity === level).length}）</button>)}
    </div>
    <ul>{visible.map((diagnostic, index) => {
      const guidance = layoutDiagnosticGuidance[diagnostic.code];
      return <li key={`${diagnostic.code}-${diagnostic.sectionId ?? ""}-${diagnostic.blockId ?? ""}-${index}`} className={`plan-diagnostic severity-${diagnostic.severity}`} data-code={diagnostic.code}>
        <span className="plan-diagnostic-code">{layoutDiagnosticLabels[diagnostic.code]} · {needsDiagnosticAttention(diagnostic) ? "需处理" : "自动信息"} · 技术级别：{diagnosticSeverityLabels[diagnostic.severity]}</span>
        <span className="plan-diagnostic-message">{diagnostic.message}{diagnostic.page ? `（计划第 ${diagnostic.page} 页）` : ""}</span>
        <span className="plan-diagnostic-guidance"><b>预览估算影响</b>{guidance.impact}<b>原因</b>{guidance.cause}<b>可执行操作</b>{guidance.action}<b>开发者处理</b>{guidance.developer}</span>
        {onNavigate && diagnostic.blockId && (!canNavigate || canNavigate(diagnostic)) && <button type="button" className="diagnostic-navigate" onClick={() => onNavigate(diagnostic)}>定位到内容块</button>}
      </li>;
    })}</ul>
    {visible.length === 0 && <p className="diagnostic-empty">{view === "attention" && attentionCount === 0 ? "当前没有需要处理的诊断；自动信息仍可查看。" : "当前筛选条件下没有诊断。"}</p>}
  </details>;
}

/** Metadata accompanying the serialized preview plan (WP5 artifact). */
export interface PreviewPlanMeta {
  /** The preview plan uses DOM-measured heights, not a PDF/TeX measurement pass. */
  status: "UNVERIFIED";
  source: "editor-preview-dom-measurement" | "project-plan-mock-measurement" | "project-plan-latex-measurement-cache";
  backend: "latex";
  /** The editor preview composes one chapter at a time, not the whole document. */
  documentScope: "chapter-preview";
  projectId: string;
  /** Chapter id; same as the composer section id for this chapter. */
  sectionId: string;
  chapterId: string;
  pageSize: Project["settings"]["pageSize"];
  twoColumn: boolean;
  generatedAt: string;
  /** Optional fixture label, set when the artifact is generated from a known fixture. */
  fixture?: string;
  notes: readonly string[];
}

/**
 * Serialize the preview plan with the metadata WP5 needs to treat it as an
 * approximation. The plan itself keeps the WP1 `PagePlan` schema; `meta` is an
 * additive field documented for verification tooling.
 *
 * @param plan Shared page plan produced by the layout composer.
 * @param meta Preview-side measurement metadata.
 * @returns Pretty-printed JSON suitable for `build/layout-engine/preview/page-plan.json`.
 */
export function serializePreviewPlan(plan: PagePlan, meta: PreviewPlanMeta): string {
  return JSON.stringify({ ...plan, meta }, null, 2);
}

function downloadJson(filename: string, content: string): void {
  if (typeof document === "undefined") return;
  const blob = new Blob([content], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

/** Compose the current chapter with the shared composer and DOM measurements. */
function composePreviewPlan(project: Project, chapter: Chapter, items: PaperFlowItem[], heights: Record<string, number>, keepWithNext: Record<string, number>, columnGap: number, hasHeader: boolean): PagePlan {
  const { pageWidth, pageHeight } = paperGeometry(project.settings.pageSize);
  const columns = project.settings.twoColumn ? 2 : 1;
  const template: LayoutTemplate = createLayoutTemplate(
    {
      widthPt: pageWidth,
      heightPt: pageHeight,
      marginPt: { topPt: paperMarginPt, rightPt: paperMarginPt, bottomPt: paperMarginPt, leftPt: paperMarginPt },
      columns,
      gutterPt: columnGap,
    },
    // M1 final contract: the natural-flow fixture uses `auto` full-width placement
    // (defer to the next page top and backfill when the current page has flow).
    { fullWidthPlacement: "auto", chapterStartsNewPage: true, keepHeadingWithNext: true, balanceColumns: false },
  );
  const measurements: Record<string, BlockMeasurement> = {};
  for (const item of items) {
    const height = heights[item.id] ?? 0;
    if (height <= 0) continue;
    const keepPt = keepWithNext[item.id];
    measurements[item.id] = {
      blockId: item.id,
      ...(item.span === "full" ? { fullHeightPt: height } : { columnHeightPt: height }),
      ...(keepPt && keepPt > 0 ? { keepWithNextPt: keepPt } : {}),
    };
  }
  const headerHeight = heights.__header ?? 0;
  if (hasHeader && headerHeight > 0) measurements[PAGE_PLAN_HEADER_BLOCK_ID] = { blockId: PAGE_PLAN_HEADER_BLOCK_ID, fullHeightPt: headerHeight };
  const document = toLayoutDocument(project, [chapter]);
  const section = document.sections[0];
  const itemById = new Map(items.map((item) => [item.id, item]));
  const blocks: LayoutBlock[] = [
    ...(hasHeader ? [{ id: PAGE_PLAN_HEADER_BLOCK_ID, kind: "heading" as const, hints: { span: "full" as const } }] : []),
    ...section.blocks.map((block) => {
      const item = itemById.get(block.id);
      if (block.kind === "toc" && item) {
        return { ...block, hints: { ...(block.hints ?? {}), span: item.span, ...(item.breakBefore ? { breakBefore: "page" as const } : {}) } };
      }
      if (!item?.breakBefore || block.hints?.breakBefore) return block;
      return { ...block, hints: { ...(block.hints ?? {}), breakBefore: "page" as const } };
    }),
  ];
  return composeLayout({ sections: [{ ...section, blocks }] }, template, measurements as MeasurementMap);
}

/** State returned by `usePaperPlan`; the plan is the single source for page rendering. */
export interface PaperPlanController {
  plan: PagePlan;
  meta: PreviewPlanMeta;
  backend: ProjectLayoutBackend;
  /** Hidden DOM used to measure block heights before composing the plan. */
  measureElement: ReactNode;
  needsMeasurement: boolean;
}

/**
 * Measure the chapter's blocks in the DOM and compose the shared page plan.
 *
 * The hook owns the hidden measurement pass (one layout pass per content or
 * geometry change), turns logical DOM heights into the composer's measurements
 * and recomposes the plan whenever they change. The preview summary and the page
 * sheets both consume the returned plan.
 *
 * @param options Project, chapter, page header node, flow items and a content key.
 * @returns Plan, preview metadata, backend, measurement node and measurement state.
 */
export function usePaperPlan({ project, chapter, header, items, contentKey }: {
  project: Project;
  chapter: Chapter;
  header?: ReactNode;
  items: PaperFlowItem[];
  contentKey: string;
}): PaperPlanController {
  const { contentWidth, contentHeight } = paperGeometry(project.settings.pageSize);
  const columns = project.settings.twoColumn ? 2 : 1;
  const [columnGap, setColumnGap] = useState(fallbackColumnGapPx);
  const [measurement, setMeasurement] = useState<{ key: string; heights: Record<string, number>; keepWithNext: Record<string, number> } | null>(null);
  const headerMeasure = useRef<HTMLDivElement>(null);
  const gapProbe = useRef<HTMLDivElement>(null);
  const itemMeasures = useRef(new Map<string, HTMLDivElement>());
  const columnWidth = columns === 2 ? (contentWidth - columnGap) / 2 : contentWidth;
  const measureKey = `${contentKey}|${project.settings.pageSize}|${columns}|${columnGap}`;
  const needsMeasurement = measurement?.key !== measureKey;

  const heights = measurement?.heights ?? {};
  const keepWithNext = measurement?.keepWithNext ?? {};
  const backend = resolveLayoutBackend(project);

  const measureElement = (element: HTMLElement | null): number => {
    if (!element) return 0;
    const style = getComputedStyle(element);
    const marginTop = Number.parseFloat(style.marginTop) || 0;
    const marginBottom = Number.parseFloat(style.marginBottom) || 0;
    // offsetHeight is layout height at logical scale; getBoundingClientRect would
    // return the ScaledPaper transform's scaled height.
    return element.offsetHeight + marginTop + marginBottom;
  };

  // The measurement copy exists for one synchronous render pass only: layout
  // effects run before paint, so the visible frame already uses the measured
  // plan and the document is never duplicated in the settled DOM.
  useLayoutEffect(() => {
    if (!needsMeasurement) return;
    const probe = gapProbe.current;
    const measuredGap = probe ? Number.parseFloat(getComputedStyle(probe).columnGap) : Number.NaN;
    if (Number.isFinite(measuredGap) && measuredGap > 0 && Math.abs(measuredGap - columnGap) > 0.5) {
      setColumnGap(measuredGap);
      return;
    }
    const next: Record<string, number> = { __header: measureElement(headerMeasure.current) };
    const nextKeep: Record<string, number> = {};
    for (const item of items) {
      if (item.breakBefore && item.node === null) continue;
      const element = itemMeasures.current.get(item.id) ?? null;
      next[item.id] = measureElement(element);
      // Keep-with-next uses the heading's first line box, matching the TeX
      // measurement adapter, so a heading never separates from the block below.
      if (item.heading && element) {
        const heading = element.querySelector<HTMLElement>(".paper-heading");
        const lineHeight = Number.parseFloat(heading ? getComputedStyle(heading).lineHeight : "NaN");
        if (Number.isFinite(lineHeight) && lineHeight > 0) nextKeep[item.id] = lineHeight;
      }
    }
    setMeasurement({ key: measureKey, heights: next, keepWithNext: nextKeep });
  });

  // Images and webfonts can change block heights after the first measurement;
  // re-measure once they have had a chance to load. The timer is bounded so a
  // permanently failing image cannot cause an endless measure loop.
  useEffect(() => {
    let cancelled = false;
    // Keep the last geometry while remeasuring so the scrollable paper does
    // not briefly collapse to a shorter document when fonts or images load.
    const invalidate = () => {
      if (!cancelled) setMeasurement(last => last && { ...last, key: "" });
    };
    const timer = window.setTimeout(invalidate, 350);
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    if (fonts?.ready) void fonts.ready.then(invalidate).catch(() => undefined);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [measureKey]);

  const hasHeader = header !== undefined && header !== null;
  const plan = useMemo(
    () => composePreviewPlan(project, chapter, items, heights, keepWithNext, columnGap, hasHeader),
    // The measurement key covers content/geometry changes; `measurement` covers
    // the measured heights that feed the composer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [measureKey, measurement],
  );
  const meta: PreviewPlanMeta = useMemo(() => ({
    status: "UNVERIFIED",
    source: "editor-preview-dom-measurement",
    backend,
    documentScope: "chapter-preview",
    projectId: project.id,
    sectionId: chapter.id,
    chapterId: chapter.id,
    pageSize: project.settings.pageSize,
    twoColumn: project.settings.twoColumn,
    generatedAt: new Date().toISOString(),
    notes: [
      "前端按 DOM 测量高度生成 PagePlan（逻辑 px 按 1:1 视为 pt）；TeX 测量会得到不同的精确值。",
      "PDF 由 LaTeX 后端按同一 fixture 重新测量/渲染，页内几何（inline band 的 y 位置）可能与计划不同；WP5 对比应视为近似。",
      `${PAGE_PLAN_HEADER_BLOCK_ID} 是为章标题预留的合成块；其 id 不属于编辑器内容，比较 placement 时应过滤。`,
      "编辑器一次预览一个章节，因此本计划只覆盖单个 section，而非整本文档。",
    ],
  }), [backend, chapter.id, project.id, project.settings.pageSize, project.settings.twoColumn]);

  const measureElementNode = <div className="paper-measure" aria-hidden="true">
    <div ref={gapProbe} className="paper-columns" style={{ width: contentWidth, columnCount: 1 }} />
    {hasHeader && <div className="paper-measure-item" ref={headerMeasure} style={{ width: contentWidth }}>{header}</div>}
    {items.map((item) => item.breakBefore && item.node === null ? null : <div
      key={item.id}
      className="paper-measure-item"
      ref={(element) => {
        if (element) itemMeasures.current.set(item.id, element);
        else itemMeasures.current.delete(item.id);
      }}
      style={{ width: item.span === "full" ? contentWidth : columnWidth }}
    >
      <div className="paper-columns measure-columns" style={{ width: "100%", columnCount: 1 }}>{item.node}</div>
    </div>)}
  </div>;

  return { plan, meta, backend, measureElement: measureElementNode, needsMeasurement };
}

/**
 * Plan summary and diagnostics shown above the preview sheets.
 *
 * The panel is outside the scaled paper so it stays readable: it reports the
 * page count, full-width placements, diagnostics and backend, and exposes the
 * composer's `PagePlan` JSON (also consumed by verification tests).
 *
 * @param props Plan, metadata and backend id.
 * @returns Plan strip with an expandable diagnostics list and JSON export.
 */
export function PagePlanSummary({ project, plan, meta, backend, planSource = "editor-dom-approximation", onNavigate, canNavigate }: { project: Project; plan: PagePlan; meta: PreviewPlanMeta; backend: ProjectLayoutBackend; planSource?: "editor-dom-approximation" | "document-plan"; onNavigate?: (diagnostic: LayoutDiagnostic) => void; canNavigate?: (diagnostic: LayoutDiagnostic) => boolean }) {
  const planJson = serializePreviewPlan(plan, meta);
  const fromDocumentPlan = planSource === "document-plan";
  const diagnostics = visiblePlanDiagnostics(project, plan.diagnostics);
  return <div className="page-plan-strip" data-page-plan-pages={plan.stats.pageCount} data-page-plan-full-width={plan.stats.fullWidthPlacements} data-page-plan-diagnostics={diagnostics.length} data-plan-status={meta.status} data-plan-source={planSource} data-layout-backend={backend}>
    <div className="page-plan-head">
      <span className="page-plan-title">页面计划 <span className="page-plan-approx">{fromDocumentPlan ? "编译同次（预览近似）" : "前端近似"}</span></span>
      <span className="page-plan-stats">{plan.stats.pageCount} 页 · 全宽 {plan.stats.fullWidthPlacements} 处 · 诊断 {diagnostics.length}</span>
      <span className="page-plan-backend">{layoutBackendOptions[backend].label}</span>
      <button type="button" className="page-plan-export" onClick={() => downloadJson("page-plan.json", planJson)} aria-label="导出页面计划 JSON">导出计划</button>
    </div>
    <LayoutDiagnostics diagnostics={diagnostics} title="页面计划诊断" className="page-plan-diagnostics" onNavigate={onNavigate} canNavigate={canNavigate} />
    <script type="application/json" className="page-plan-json">{planJson}</script>
  </div>;
}

/**
 * Render the shared page plan as measured paper sheets.
 *
 * Frames and block placements come from the plan (full bands first, then column
 * frames); the sheet grows when a block overflows the page instead of clipping
 * it. The preview pane remains the only scroll container.
 *
 * @param props Project, per-chapter header node, flow items, plan and measurement node.
 * @returns Paginated sheets for the plan plus the hidden measurement copy.
 */
export function PaginatedPaper({ project, header, items, plan, measureElement, label, extraNodes }: {
  project: Project;
  header?: ReactNode;
  items: PaperFlowItem[];
  plan: PagePlan;
  measureElement: ReactNode;
  label: string;
  /** Nodes for plan placements outside the flow items (synthetic chapter heading/opening image). */
  extraNodes?: Readonly<Record<string, ReactNode>>;
}) {
  const { pageWidth, pageHeight, contentWidth, contentHeight } = paperGeometry(project.settings.pageSize);
  const nodeById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const pages = useMemo(() => plan.pages.map((frames, pageIndex) => {
    const pageNumber = pageIndex + 1;
    const placements = plan.placements
      .filter((placement) => placement.page === pageNumber)
      .sort((left, right) => left.startYPt - right.startYPt || left.order - right.order);
    const byFrame = new Map<string, BlockPlacement[]>();
    for (const placement of placements) {
      const list = byFrame.get(placement.frameId) ?? [];
      list.push(placement);
      byFrame.set(placement.frameId, list);
    }
    return { pageNumber, frames, byFrame };
  }), [plan]);
  const fallback = pages.length === 0;
  const renderedPages = fallback ? [{ pageNumber: 1, frames: [] as PageFrame[], byFrame: new Map<string, BlockPlacement[]>() }] : pages;
  return <div className="paper-pages-wrap">
    {measureElement}
    <div className="paper-pages" aria-label={label}>
      {renderedPages.map(({ pageNumber, frames, byFrame }) => {
        const maxBottom = Math.max(paperMarginPt + contentHeight, ...frames.map((frame) => frame.yPt + frame.heightPt));
        const sheetHeight = Math.max(pageHeight, maxBottom + paperMarginPt);
        const oversized = sheetHeight > pageHeight;
        const tops = [...new Set(frames.map(frame => frame.yPt))].sort((a, b) => a - b);
        // Let tall content push every subsequent band and page down together.
        const rows = tops.map((top, index) => `minmax(${(tops[index + 1] ?? maxBottom) - top}px, max-content)`);
        const fullWidthCount = frames.filter((frame) => frame.kind === "full").length;
        return <section
          key={pageNumber}
          className={`paper-page is-plan ${oversized ? "is-oversized" : ""}`}
          data-page-number={pageNumber}
          data-plan-frames={frames.length}
          data-plan-full-width={fullWidthCount}
          aria-label={`第 ${pageNumber} 页（按页面计划渲染，前端近似）`}
          style={{ width: pageWidth, minHeight: sheetHeight }}
        >
          <div className="paper-plan-sheet" style={{ display: "grid", gridTemplateColumns: "100%", gridTemplateRows: rows.join(" "), alignContent: "start", paddingTop: tops[0] ?? paperMarginPt, paddingBottom: paperMarginPt }}>
            {frames.length === 0 && header && <div className="paper-plan-frame paper-columns" style={{ position: "absolute", left: paperMarginPt, top: paperMarginPt, width: contentWidth, columnCount: 1 }}>{header}</div>}
            {frames.map((frame) => {
              const rendered = byFrame.get(frame.id) ?? [];
              const isFull = frame.kind === "full";
              return <div
                key={frame.id}
                className={`paper-plan-frame paper-columns ${isFull ? "paper-page-full" : "paper-page-columns"}`}
                data-frame-id={frame.id}
                data-frame-kind={frame.kind}
                style={{ gridColumn: 1, gridRow: tops.indexOf(frame.yPt) + 1, alignSelf: "start", marginLeft: frame.xPt, width: frame.widthPt, columnCount: 1 }}
              >
                {rendered.map((placement) => placement.blockId === PAGE_PLAN_HEADER_BLOCK_ID
                  ? <div key={PAGE_PLAN_HEADER_BLOCK_ID} className="paper-page-header">{header}</div>
                  : <Fragment key={placement.blockId}>{nodeById.get(placement.blockId)?.node ?? extraNodes?.[placement.blockId]}</Fragment>)}
              </div>;
            })}
          </div>
          <span className="paper-page-number" aria-hidden="true">{pageNumber}</span>
        </section>;
      })}
    </div>
  </div>;
}
