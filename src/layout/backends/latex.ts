/**
 * LaTeX backend for the page-aware layout engine (WP2).
 *
 * The backend consumes the shared `PagePlan` produced by the WP1 composer and
 * emits a complete `.tex` document for the current themes. It is deliberately
 * thin around the existing renderer: block/chapter/title LaTeX comes from hooks
 * registered by `src/renderer.ts`, so the legacy flow renderer and the planned
 * renderer emit identical block styling.
 *
 * Emission model (M1):
 * - The renderer's title hook emits the cover/title page content before the
 *   first planned page; a front-matter section may share that page, like the
 *   legacy renderer. The table of contents is structural and is emitted before
 *   the planned pages.
 * - Planned pages follow in page order. A chapter always starts on a fresh page
 *   (the renderer's chapter hook emits `\DNDChapter`, which clears the page).
 * - Inside a page, frames are emitted in creation order (top to bottom). A run
 *   of column frames with the same top edge becomes one `multicols` environment;
 *   a full-width frame is emitted at the full text measure between those runs.
 *   This supports both page-top full-width bands and inline bands that interrupt
 *   a page. The last column run of a page uses `multicols*` (sequential fill, no
 *   balancing); a run followed by an inline band uses the balanced `multicols`
 *   environment because the starred one always starts a new page when it ends.
 * - `pageBreaks: "plan"` (default) honours every planned page boundary with an
 *   explicit `\clearpage`; `"structural"` only breaks for chapter starts,
 *   full-width frames and explicit page-break blocks, letting ordinary column
 *   content flow naturally. The structural mode is the fallback for plans whose
 *   measurements are too coarse to keep LaTeX exactly on the planned pages.
 *
 * The backend never draws coordinates: it translates placements into natural
 * LaTeX flow commands.
 */
import type { Block, Chapter, Project } from "../../model";
import { chapterKind, imageSpansColumns, resolveImageLayout } from "../../model";
import type {
  BlockPlacement,
  LayoutBackend,
  LayoutBlockKind,
  LayoutDocument,
  LayoutHints,
  LayoutTemplate,
  MeasurementMap,
  PageFrame,
  PagePlan,
} from "../types";
import { createLayoutTemplate } from "../types";
import { layoutEmitHooks, mockMeasureProject } from "../measurement";
import type { LayoutEmitOptions } from "../measurement";

/** How strictly the LaTeX output follows the plan's page boundaries. */
export type LatexPageBreakMode = "plan" | "structural" | "plan-fixed";

/** Options for the LaTeX backend. */
export interface LatexBackendOptions {
  /** Emit `% block:<id>` comments before each block (fixtures/diagnostics). */
  includeComments?: boolean;
  /** Page-break strategy; see the module docs. Defaults to `"plan"`. */
  pageBreaks?: LatexPageBreakMode;
  /** Measurement adapter advertised by `createLatexBackend`; defaults to `"mock"`. */
  measurementMode?: "mock" | "latex";
  /**
   * Emit an invisible absolute-positioned `DND-PAGE-<n>` text marker on every
   * planned page. Verification uses it to map plan pages to PDF pages without
   * changing the layout (the marker is a zero-size page overlay).
   */
  debugPageMarkers?: boolean;
}

/** Frames whose top edges are within this tolerance share one multicols run. */
const SAME_TOP_TOLERANCE_PT = 0.5;

/**
 * Render a page plan to a complete LaTeX document.
 *
 * @param plan Composer output. Placements are read in `order` (physical order),
 *   grouped by their planned page and frame.
 * @param document Semantic document; only section ids/kinds/blocks are read.
 * @param template Page geometry (columns, gutter) and policies.
 * @param project Project supplying the actual block text, assets and theme.
 * @param options Backend options.
 * @returns A complete `.tex` source string.
 */
export function renderLatex(
  plan: PagePlan,
  document: LayoutDocument,
  template: LayoutTemplate,
  project: Project,
  options: LatexBackendOptions = {},
): string {
  const hooks = layoutEmitHooks();
  const emitOptions: LayoutEmitOptions = { includeComments: options.includeComments };
  const pageBreaks = options.pageBreaks ?? "plan";
  const fixedFrames = pageBreaks === "plan-fixed";
  const lines: string[] = [...hooks.documentHead(project, emitOptions)];
  // The title page is emitted as a planned band in fixed-frame mode; the flow
  // modes keep it above the first planned page so it can share page 1.
  if (!fixedFrames) lines.push(...hooks.title(project, emitOptions));
  if (pageBreaks === "structural") return renderStructuralPlan(plan, document, template, project, emitOptions, lines);
  if (fixedFrames) return renderFixedPlan(plan, document, template, project, emitOptions, lines, options.debugPageMarkers === true);

  const sectionById = new Map(document.sections.map((section) => [section.id, section]));
  const blocksById = new Map<string, Block>();
  for (const chapter of project.chapters) for (const block of chapter.blocks) blocksById.set(block.id, block);
  const chapterOfSection = mapChapters(document, project);
  const pages = groupByPage(plan.placements);
  const startedSections = new Set<string>();
  let emittedPages = 0;
  let dirtyPage = false;
  // Both modes own one column environment per frame run; the difference is the
  // environment flavour and whether a page break follows it.
  let multicolsOpen = false;
  let multicolsStarred = false;
  let multicolsTop: number | undefined;
  const closeMulticols = (): void => {
    if (!multicolsOpen) return;
    lines.push(`\\end{multicols${multicolsStarred ? "*" : ""}}`);
    multicolsOpen = false;
    multicolsTop = undefined;
  };
  const openMulticols = (starred: boolean, columns: number, topPt: number): void => {
    if (columns > 1) lines.push(`\\begin{multicols${starred ? "*" : ""}}{${columns}}`);
    multicolsOpen = columns > 1;
    multicolsStarred = starred;
    multicolsTop = topPt;
  };

  for (const [page, placements] of pages) {
    const frames = plan.pages[page - 1] ?? [];
    const newSections = [...new Set(placements.map((placement) => placement.sectionId))].filter((sectionId) => {
      const section = sectionById.get(sectionId);
      return section ? section.kind !== "frontMatter" && !startedSections.has(sectionId) : false;
    });
    const explicitBreak = placements.some((placement) => blocksById.get(placement.blockId)?.type === "pageBreak");
    const tocPlacements = placements.filter((placement) => blocksById.get(placement.blockId)?.type === "toc");
    if (newSections.length === 0 && emittedPages > 0 && dirtyPage) {
      lines.push("\\clearpage");
      dirtyPage = false;
    }
    if (newSections.length > 0) closeMulticols();
    for (const sectionId of newSections) {
      startedSections.add(sectionId);
      const chapter = chapterOfSection.get(sectionId);
      if (!chapter) continue;
      lines.push(...hooks.chapter(chapter, project, emitOptions));
      dirtyPage = true;
    }
    if (options.debugPageMarkers) {
      // Absolute overlay: no layout impact, but pdftotext can map this planned
      // page to the PDF page that actually contains it. A narrow textblock would
      // wrap the token, so give it a wide box that stays on one text line.
      lines.push(`\\begin{textblock*}{200pt}(1pt,1pt)\\fontsize{1}{1}\\selectfont\\textcolor{white}{DND-PAGE-${page}}\\end{textblock*}%`);
    }
    // The table of contents is structural: it owns a page (the adapter hints
    // break-before/after) and must sit outside the multicols flow.
    if (tocPlacements.length > 0) {
      closeMulticols();
      if (dirtyPage) {
        lines.push("\\clearpage");
        dirtyPage = false;
      }
      if (project.settings.includeHeadingEntries) lines.push("\\setcounter{tocdepth}{4}");
      lines.push("\\tableofcontents", "\\clearpage");
      dirtyPage = false;
    }

    // Emit the page's frame groups in creation (vertical stack) order. A run of
    // column frames sharing a top edge becomes one multicols environment; a
    // full-width band is emitted between runs at the full text measure.
    //
    // Plan mode: the starred environment (`multicols*`) fills columns
    // sequentially but always starts a new page when it ends, so it may only be
    // used for the last segment of a page. A segment followed by an inline band
    // uses the balanced environment (`multicols`) instead, which keeps the band
    // on the same page; its columns are balanced, so the band sits above the
    // plan's startYPt while the block-to-page assignment still matches the plan.
    // Structural mode: every planned page's column run uses the balanced
    // environment and is closed without a page break, so LaTeX keeps flowing
    // across planned page boundaries and paginates naturally.
    const tocIds = new Set(tocPlacements.map((placement) => placement.blockId));
    const groups: Array<{ frame: PageFrame; placements: BlockPlacement[] }> = [];
    for (let frameIndex = 0; frameIndex < frames.length; frameIndex += 1) {
      const frame = frames[frameIndex];
      const framePlacements = placements.filter((placement) => {
        if (placement.frame !== frameIndex) return false;
        if (tocIds.has(placement.blockId)) return false;
        const block = blocksById.get(placement.blockId);
        return Boolean(block);
      });
      if (framePlacements.length === 0) continue;
      const previous = groups[groups.length - 1];
      const sameTop = previous && previous.frame.kind === "column" && frame.kind === "column" && Math.abs(previous.frame.yPt - frame.yPt) <= SAME_TOP_TOLERANCE_PT;
      if (sameTop) previous.placements.push(...framePlacements);
      else groups.push({ frame, placements: [...framePlacements] });
    }
    for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
      const group = groups[groupIndex];
      const ordered = [...group.placements].sort((left, right) => left.order - right.order);
      if (group.frame.kind === "column") {
        const columnCount = Math.max(1, template.page.columns);
        if (!multicolsOpen || multicolsTop === undefined || Math.abs(multicolsTop - group.frame.yPt) > SAME_TOP_TOLERANCE_PT) {
          closeMulticols();
          openMulticols(groups[groupIndex + 1]?.frame.kind !== "full", columnCount, group.frame.yPt);
        }
        for (const placement of ordered) {
          const block = blocksById.get(placement.blockId);
          if (!block) continue;
          lines.push(hooks.block(block, project, emitOptions, { span: "column" }));
          dirtyPage = true;
        }
      } else {
        closeMulticols();
        for (const placement of ordered) {
          const block = blocksById.get(placement.blockId);
          if (!block) continue;
          lines.push(hooks.block(block, project, emitOptions, { span: "full" }));
          dirtyPage = true;
        }
      }
    }
    // Plan mode: every planned page owns its multicols runs.
    closeMulticols();
    emittedPages += 1;
  }
  closeMulticols();
  lines.push("\\end{document}");
  return lines.join("\n");
}

/**
 * Structural page-break variant: the plan fixes section/full-width order and the
 * TOC, but LaTeX paginates naturally with the legacy flow mechanics (balanced
 * `multicols` per chapter, full-width bands interrupt and restart the columns).
 * Used when strict plan pagination cannot be kept 1:1 and as the App fallback.
 */
function renderStructuralPlan(
  plan: PagePlan,
  document: LayoutDocument,
  template: LayoutTemplate,
  project: Project,
  emitOptions: LayoutEmitOptions,
  lines: string[],
): string {
  const hooks = layoutEmitHooks();
  const blocksById = new Map<string, Block>();
  for (const chapter of project.chapters) for (const block of chapter.blocks) blocksById.set(block.id, block);
  const chapterOfSection = mapChapters(document, project);
  const sectionOrder = [...new Set(plan.placements.map((placement) => placement.sectionId))];
  const placementsBySection = new Map<string, BlockPlacement[]>();
  for (const placement of plan.placements) placementsBySection.set(placement.sectionId, [...(placementsBySection.get(placement.sectionId) ?? []), placement]);
  const columnCount = Math.max(1, template.page.columns);
  let multicolsOpen = false;
  const closeColumns = (): void => {
    if (!multicolsOpen) return;
    lines.push("\\end{multicols}");
    multicolsOpen = false;
  };
  const openColumns = (): void => {
    if (multicolsOpen || columnCount <= 1) return;
    lines.push(`\\begin{multicols}{${columnCount}}`);
    multicolsOpen = true;
  };
  const emitBlock = (block: Block, span: "column" | "full"): void => {
    if (block.type === "toc") {
      closeColumns();
      lines.push("\\clearpage");
      if (project.settings.includeHeadingEntries) lines.push("\\setcounter{tocdepth}{4}");
      lines.push("\\tableofcontents", "\\clearpage");
      return;
    }
    if (block.type === "pageBreak") {
      closeColumns();
      lines.push("\\clearpage");
      return;
    }
    if (span === "full") {
      closeColumns();
      lines.push(hooks.block(block, project, emitOptions, { span: "full" }));
      return;
    }
    openColumns();
    lines.push(hooks.block(block, project, emitOptions, { span: "column" }));
  };
  for (const sectionId of sectionOrder) {
    const chapter = chapterOfSection.get(sectionId);
    const section = document.sections.find((candidate) => candidate.id === sectionId);
    const sectionPlacements = [...(placementsBySection.get(sectionId) ?? [])].sort((left, right) => left.readingOrder - right.readingOrder);
    if (!section) continue;
    if (section.kind !== "frontMatter" && chapter) {
      closeColumns();
      lines.push(...hooks.chapter(chapter, project, emitOptions));
    }
    for (const placement of sectionPlacements) {
      const block = blocksById.get(placement.blockId);
      if (!block) continue;
      const frame = plan.pages[placement.page - 1]?.[placement.frame];
      emitBlock(block, frame?.kind === "full" ? "full" : "column");
    }
    closeColumns();
  }
  closeColumns();
  lines.push("\\end{document}");
  return lines.join("\n");
}

/**
 * Fixed-height frame renderer (`layoutPageBreaks: "plan-fixed"`).
 *
 * Every planned page is reproduced literally: column frames become fixed-height
 * vertical boxes of exactly the planned frame width/height, placed side by side
 * on the text measure in frame order; full-width bands become full-measure boxes
 * of the planned band height, so their vertical position equals the plan's
 * `yPt` (frames are stacked without interline glue). The page is closed with
 * `\clearpage`, so plan pages and PDF pages match 1:1.
 *
 * The title page, synthetic chapter headings/opening images and the table of
 * contents are rendered at their planned placements through the renderer hooks.
 */
function renderFixedPlan(
  plan: PagePlan,
  document: LayoutDocument,
  template: LayoutTemplate,
  project: Project,
  emitOptions: LayoutEmitOptions,
  lines: string[],
  debugPageMarkers: boolean,
): string {
  const hooks = layoutEmitHooks();
  const blocksById = new Map<string, Block>();
  for (const chapter of project.chapters) for (const block of chapter.blocks) blocksById.set(block.id, block);
  const chapterOfSection = mapChapters(document, project);
  const sectionById = new Map(document.sections.map((section) => [section.id, section]));
  const contentWidth = template.page.widthPt - template.page.marginPt.leftPt - template.page.marginPt.rightPt;
  const columnCount = Math.max(1, template.page.columns);
  const columnWidth = columnCount > 1 ? (contentWidth - template.page.gutterPt * (columnCount - 1)) / columnCount : contentWidth;
  const gutterPt = columnCount > 1 ? template.page.gutterPt : 0;
  // The first box of a page must start at the text-area top, not at \topskip.
  lines.push("\\topskip=0pt\\parskip=0pt\\relax");
  const fixedBox = (widthPt: number, heightPt: number, content: string): string => {
    const inner = content.trim().length > 0 ? content : "\\null";
    return `\\vbox to ${heightPt.toFixed(2)}pt{\\hsize=${widthPt.toFixed(2)}pt\\linewidth=${widthPt.toFixed(2)}pt\\columnwidth=${widthPt.toFixed(2)}pt\\parindent=21pt\\relax\\noindent ${inner}\\par\\vfil}`;
  };
  const syntheticContent = (blockId: string, sectionId: string): string => {
    const chapter = chapterOfSection.get(sectionId);
    if (!sectionById.get(sectionId) || !chapter) return "";
    if (blockId.endsWith("::front-matter-heading")) return hooks.title(project, emitOptions).join("\n");
    if (blockId.endsWith("::chapter-heading")) return hooks.chapterHeadingBand(chapter, project, emitOptions);
    if (blockId.endsWith("::opening-image")) return hooks.chapterOpeningImageBand(chapter, project, emitOptions);
    return "";
  };
  let emittedPages = 0;
  plan.pages.forEach((frames, index) => {
    const page = index + 1;
    const placements = plan.placements.filter((placement) => placement.page === page);
    if (placements.length === 0) return;
    if (emittedPages > 0) lines.push("\\clearpage");
    if (debugPageMarkers) emitPageMarker(lines, page);
    const tocPlacement = placements.find((placement) => blocksById.get(placement.blockId)?.type === "toc");
    if (tocPlacement) {
      if (project.settings.includeHeadingEntries) lines.push("\\setcounter{tocdepth}{4}");
      lines.push("\\tableofcontents", "\\clearpage");
      emittedPages += 1;
      return;
    }
    // Frames are stacked top-to-bottom; same-top column frames form one row.
    const groups: Array<{ kind: "full"; frame: number } | { kind: "columns"; frames: number[] }> = [];
    for (let frameIndex = 0; frameIndex < frames.length; frameIndex += 1) {
      const frame = frames[frameIndex];
      const framePlacements = placements.filter((placement) => placement.frame === frameIndex);
      if (framePlacements.length === 0) continue;
      const last = groups[groups.length - 1];
      if (frame.kind === "column" && last && last.kind === "columns") {
        const lastFrame = frames[last.frames[0]];
        if (Math.abs(lastFrame.yPt - frame.yPt) <= SAME_TOP_TOLERANCE_PT) {
          last.frames.push(frameIndex);
          continue;
        }
      }
      groups.push(frame.kind === "full" ? { kind: "full", frame: frameIndex } : { kind: "columns", frames: [frameIndex] });
    }
    for (const group of groups) {
      if (group.kind === "full") {
        const frame = frames[group.frame];
        const groupPlacements = placements.filter((placement) => placement.frame === group.frame).sort((left, right) => left.order - right.order);
        const first = groupPlacements[0];
        const block = blocksById.get(first.blockId);
        const content = block
          ? hooks.block(block, project, emitOptions, { span: "full", fixed: true })
          : syntheticContent(first.blockId, first.sectionId);
        lines.push("\\nointerlineskip");
        lines.push(fixedBox(contentWidth, frame.heightPt, content));
      } else {
        const rowHeight = Math.max(...group.frames.map((frameIndex) => frames[frameIndex].heightPt));
        const boxes: string[] = [];
        for (const frameIndex of group.frames) {
          const frame = frames[frameIndex];
          const groupPlacements = placements.filter((placement) => placement.frame === frameIndex).sort((left, right) => left.order - right.order);
          const content = groupPlacements
            .map((placement) => {
              const block = blocksById.get(placement.blockId);
              return block ? hooks.block(block, project, emitOptions, { span: "column", fixed: true }) : syntheticContent(placement.blockId, placement.sectionId);
            })
            .filter((latex) => latex.trim().length > 0)
            .join("\n");
          boxes.push(fixedBox(frame.widthPt, rowHeight, content));
        }
        const filler = boxes.length > 1 ? `\\hskip ${gutterPt.toFixed(2)}pt` : "";
        lines.push("\\nointerlineskip");
        // `\noindent\hbox…` opens a paragraph line; `\par` returns to vertical
        // mode so the next frame's `\nointerlineskip`/vbox stays legal.
        lines.push(`\\noindent\\hbox to \\textwidth{${boxes.join(filler)}\\hfil}\\par`);
      }
    }
    emittedPages += 1;
  });
  lines.push("\\clearpage");
  lines.push("\\end{document}");
  return lines.join("\n");
}

/** Emit the invisible plan-page marker used by verification (no layout impact). */
function emitPageMarker(lines: string[], page: number): void {
  lines.push(`\\begin{textblock*}{200pt}(1pt,1pt)\\fontsize{1}{1}\\selectfont\\textcolor{white}{DND-PAGE-${page}}\\end{textblock*}%`);
}

/** Map document section ids to project chapters (id first, then order). */
function mapChapters(document: LayoutDocument, project: Project): Map<string, Chapter> {
  const result = new Map<string, Chapter>();
  const bodyChapters = project.chapters.filter((chapter) => chapterKind(chapter) !== "frontMatter");
  const bodySections = document.sections.filter((section) => section.kind !== "frontMatter");
  for (const section of document.sections) {
    const byId = project.chapters.find((chapter) => chapter.id === section.id);
    if (byId) {
      result.set(section.id, byId);
      continue;
    }
    const fallback = bodyChapters[bodySections.indexOf(section)];
    if (fallback) result.set(section.id, fallback);
  }
  return result;
}

/** Group placements by 1-based page number, keeping physical order. */
function groupByPage(placements: readonly BlockPlacement[]): Array<[number, BlockPlacement[]]> {
  const pages = new Map<number, BlockPlacement[]>();
  for (const placement of placements) {
    const list = pages.get(placement.page) ?? [];
    list.push(placement);
    pages.set(placement.page, list);
  }
  return [...pages.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([page, list]) => [page, [...list].sort((left, right) => left.order - right.order)] as [number, BlockPlacement[]]);
}

/* -------------------------------------------------------------------------- */
/* Project adapters                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Page template matching the project's page settings.
 *
 * Margins, gutter and column count mirror the geometry the renderer emits in the
 * document preamble, so plan coordinates correspond to the actual text area. The
 * storm-isle theme adds 7pt to `	extheight` (hybrid component tolerance), so the
 * bottom margin is reported 7pt smaller to keep the plan's content height equal to
 * the actual page grid. The M2 policies place full-width blocks inline-first,
 * start chapters on fresh pages and keep headings with their next block.
 *
 * @param project Project whose page settings drive the template.
 * @returns Template for the composer and this backend.
 */
export function templateFromProject(project: Project): LayoutTemplate {
  const letter = project.settings.pageSize === "letter";
  return createLayoutTemplate(
    {
      widthPt: letter ? 612 : 595.28,
      heightPt: letter ? 792 : 841.89,
      marginPt: { topPt: 54, rightPt: 54, bottomPt: 47, leftPt: 54 },
      columns: project.settings.twoColumn ? 2 : 1,
      gutterPt: 21,
    },
    {
      fullWidthPlacement: "auto",
      chapterStartsNewPage: true,
      keepHeadingWithNext: true,
    },
  );
}

/**
 * Adapt a project to the backend-neutral layout document.
 *
 * Section ids equal chapter ids so the backend can find the chapter content for
 * every placement; block ids equal block ids for the same reason.
 *
 * @param project Project to adapt.
 * @returns Layout document accepted by the composer and backends.
 */
export function layoutDocumentFromProject(project: Project): LayoutDocument {
  return {
    sections: project.chapters.map((chapter) => ({
      id: chapter.id,
      kind: chapterKind(chapter),
      title: chapter.title,
      blocks: chapter.blocks.map((block) => ({
        id: block.id,
        kind: block.type as LayoutBlockKind,
        hints: hintsForBlock(block),
      })),
    })),
  };
}

/** Map the project's semantic span/placement/keep fields onto layout hints. */
function hintsForBlock(block: Block): LayoutHints | undefined {
  const hints: LayoutHints = {};
  if (block.type === "callout" || block.type === "table") {
    hints.span = block.span;
    if (block.type === "callout") {
      if (block.placement === "top") hints.float = "top";
      else if (block.placement === "newPage") hints.float = "next-page";
      else if (block.placement === "bottom") hints.float = "bottom";
    }
  } else if (block.type === "statBlock") {
    hints.span = block.span;
  } else if (block.type === "image") {
    if (imageSpansColumns(block.layout)) hints.span = "full";
    const placement = resolveImageLayout(block).placement;
    if (placement === "top") hints.float = "top";
    else if (placement === "newPage") hints.float = "next-page";
    else if (placement === "bottom") hints.float = "bottom";
  } else if (block.type === "heading") {
    hints.keep = "with-next";
  }
  if (block.keepTogether) hints.keep = "together";
  return Object.keys(hints).length > 0 ? hints : undefined;
}

/**
 * Build a `LayoutBackend` bound to one project.
 *
 * The WP1 `LayoutBackend.render` signature has no content channel, so the
 * backend closes over the project whose block ids the plan references.
 *
 * @param project Project supplying block content and theme settings.
 * @param options Backend options.
 * @returns A backend usable by the renderer/preview pipeline.
 */
export function createLatexBackend(project: Project, options: LatexBackendOptions = {}): LayoutBackend {
  return {
    id: "latex",
    measurementMode: options.measurementMode ?? "mock",
    measure(document: LayoutDocument, template: LayoutTemplate): MeasurementMap {
      return mockMeasureProject(project, template, { document });
    },
    render(plan: PagePlan, document: LayoutDocument, template: LayoutTemplate): string {
      return renderLatex(plan, document, template, project, options);
    },
  };
}
