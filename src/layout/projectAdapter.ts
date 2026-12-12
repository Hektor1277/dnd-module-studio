/**
 * Project → layout-document adapter (M2-1).
 *
 * The editor's `Project` is the source of truth for chapter structure, block
 * order, legacy layout fields (`span`, `placement`, `keepTogether`, page breaks)
 * and explicit semantic `layoutHints`. Hint resolution itself lives in
 * `src/model.ts` (`resolveLayoutHints`, `toLayoutBlock`, `toLayoutDocument`);
 * this module delegates to it and only adds what a whole project adds on top:
 *
 * - section metadata (chapter kind, English title, opening image),
 * - synthetic blocks so pagination reserves space for chapter titles and
 *   chapter opening images (rendered by the backend's chapter hook, not as
 *   ordinary blocks),
 * - TOC page ownership (`breakBefore` + `breakAfter` page) because the legacy
 *   table of contents always occupies its own page,
 * - project page settings as a `LayoutTemplate`,
 * - adaptation statistics, synthetic-block metadata and warnings.
 *
 * Synthetic block ids are deterministic and never collide with authored ids:
 * `${chapterId}::chapter-heading`, `${chapterId}::opening-image`,
 * `${chapterId}::front-matter-heading`. Backends skip synthetic ids when
 * emitting block content; measurement adapters use {@link isSyntheticLayoutBlockId}
 * and {@link SyntheticLayoutBlock} to supply heights.
 */
import { chapterKind, imageSpansColumns, toLayoutBlock } from "../model";
import type { Block, ChapterKind, Project } from "../model";
import { FALLBACK_BLOCK_HEIGHTS } from "./composer";
import { createLayoutTemplate } from "./types";
import type { LayoutBlock, LayoutBlockKind, LayoutDocument, LayoutHints, LayoutPolicies, LayoutSection, LayoutTemplate } from "./types";

/** Separator between a chapter id and a synthetic block suffix. */
export const SYNTHETIC_ID_SEPARATOR = "::";

/** Why a synthetic block exists in the adapted document. */
export type SyntheticBlockReason = "chapter-heading" | "opening-image" | "front-matter-heading";

/** Metadata for one synthetic block, consumed by measurement and rendering adapters. */
export interface SyntheticLayoutBlock {
  /** Deterministic synthetic block id (`<chapterId>::<reason>`). */
  id: string;
  /** Section/chapter the synthetic block belongs to. */
  sectionId: string;
  kind: LayoutBlockKind;
  reason: SyntheticBlockReason;
  /** Opening image asset id when `reason === "opening-image"`. */
  assetId?: string;
  /** Deterministic fallback height (pt) until a real measurement is available. */
  fallbackHeightPt: number;
}

/** A layout section enriched with the project chapter it came from. */
export interface ProjectLayoutSection extends LayoutSection {
  /** Same value as `id`; kept explicit for callers that read sections by chapter. */
  chapterId: string;
  chapterKind: ChapterKind;
  english?: string;
  openingImageAssetId?: string;
}

/** Layout document whose sections keep their source chapter metadata. */
export interface ProjectLayoutDocument extends LayoutDocument {
  sections: ProjectLayoutSection[];
}

/** Options for the project adapter. */
export interface ProjectAdapterOptions {
  /**
   * Add a synthetic heading block for every non-front-matter chapter so the
   * composer reserves room for the chapter title. Defaults to `true`.
   */
  includeChapterHeadings?: boolean;
  /**
   * Add a synthetic full-width image block for chapters with an opening image.
   * Defaults to `true`.
   */
  includeOpeningImages?: boolean;
  /**
   * Add a synthetic front-matter heading. Defaults to `false` because the
   * title page / cover are emitted by the front-matter hook, not by block flow.
   */
  includeFrontMatterHeading?: boolean;
  /**
   * Pin `keep: "with-next"` on heading blocks. Defaults to `true`; this matches
   * the renderer's heading behavior and makes the plan independent of the
   * template's `keepHeadingWithNext` policy.
   */
  keepHeadingsWithNext?: boolean;
  /**
   * Give the table of contents its own page (`breakBefore` and `breakAfter`
   * page). Defaults to `true`, matching the legacy renderer's clearpage pair.
   */
  tocOwnPage?: boolean;
  /** Policy overrides for the generated template; defaults to the library defaults. */
  policies?: Partial<LayoutPolicies>;
}

interface ResolvedAdapterOptions {
  includeChapterHeadings: boolean;
  includeOpeningImages: boolean;
  includeFrontMatterHeading: boolean;
  keepHeadingsWithNext: boolean;
  tocOwnPage: boolean;
  policies: Partial<LayoutPolicies>;
}

/**
 * Default policies for project-level plans.
 *
 * Real documents contain many full-width tables, callouts and images, so the
 * compact inline strategy is the product plan for a whole project. Callers can
 * override any policy through {@link ProjectAdapterOptions.policies} or
 * {@link projectToLayoutTemplate}.
 */
export const DEFAULT_PROJECT_LAYOUT_POLICIES: Readonly<Partial<LayoutPolicies>> = {
  fullWidthPlacement: "auto",
  chapterStartsNewPage: true,
  keepHeadingWithNext: true,
};

const DEFAULT_ADAPTER_OPTIONS: ResolvedAdapterOptions = {
  includeChapterHeadings: true,
  includeOpeningImages: true,
  includeFrontMatterHeading: false,
  keepHeadingsWithNext: true,
  tocOwnPage: true,
  policies: DEFAULT_PROJECT_LAYOUT_POLICIES,
};

/** Fallback heights for synthetic blocks, in points, until measured exactly. */
export const SYNTHETIC_FALLBACK_HEIGHTS_PT: Readonly<Record<SyntheticBlockReason, number>> = {
  "chapter-heading": 54,
  "opening-image": 180,
  "front-matter-heading": 54,
};

/** Hint usage counts over all adapted blocks. */
export interface ProjectAdapterHintStats {
  /** Blocks with `span: "full"`. */
  spanFull: number;
  /** Blocks with a non-`none` float. */
  floated: number;
  /** Blocks with a non-`auto` keep rule. */
  kept: number;
  /** Blocks with a non-`auto` breakBefore. */
  breakBefore: number;
  /** Blocks with a non-`auto` breakAfter. */
  breakAfter: number;
  /** Blocks where the adapter added the heading keep or TOC page rule on top of the model mapping. */
  policyAugmented: number;
}

/** Adaptation statistics for verification and user-facing reports. */
export interface ProjectAdapterStats {
  sections: number;
  sectionKinds: Record<ChapterKind, number>;
  blocks: number;
  realBlocks: number;
  syntheticBlocks: number;
  blocksByKind: Record<LayoutBlockKind, number>;
  hints: ProjectAdapterHintStats;
  /** Blocks whose compact hints come from legacy fields (no explicit `layoutHints`). */
  legacyMappedBlocks: number;
  richBlocks: number;
  richRuns: number;
  tocBlocks: number;
  pageBreakBlocks: number;
  chapterHeadings: number;
  frontMatterHeadings: number;
  openingImages: number;
}

/** Result of adapting a project. */
export interface ProjectAdapterResult {
  document: ProjectLayoutDocument;
  template: LayoutTemplate;
  synthetic: SyntheticLayoutBlock[];
  stats: ProjectAdapterStats;
  warnings: string[];
}

function resolveOptions(options: ProjectAdapterOptions = {}): ResolvedAdapterOptions {
  return {
    includeChapterHeadings: options.includeChapterHeadings ?? DEFAULT_ADAPTER_OPTIONS.includeChapterHeadings,
    includeOpeningImages: options.includeOpeningImages ?? DEFAULT_ADAPTER_OPTIONS.includeOpeningImages,
    includeFrontMatterHeading: options.includeFrontMatterHeading ?? DEFAULT_ADAPTER_OPTIONS.includeFrontMatterHeading,
    keepHeadingsWithNext: options.keepHeadingsWithNext ?? DEFAULT_ADAPTER_OPTIONS.keepHeadingsWithNext,
    tocOwnPage: options.tocOwnPage ?? DEFAULT_ADAPTER_OPTIONS.tocOwnPage,
    policies: options.policies ?? DEFAULT_ADAPTER_OPTIONS.policies,
  };
}

/**
 * Whether an id belongs to an adapter-synthetic block.
 *
 * @param blockId Layout block id from a plan or document.
 * @returns True for chapter heading / opening image / front-matter heading ids.
 */
export function isSyntheticLayoutBlockId(blockId: string): boolean {
  return blockId.includes(SYNTHETIC_ID_SEPARATOR);
}

/**
 * Build the page template for a project.
 *
 * Mirrors the renderer/backend preamble: A4 or US Letter, 54pt left/right/top
 * margins, 47pt bottom margin, 21pt gutter and one/two columns from
 * `settings.twoColumn`.
 *
 * @param project Project supplying page settings.
 * @param policies Optional policy overrides.
 * @returns Template for `composeLayout` and backends.
 */
export function projectToLayoutTemplate(project: Pick<Project, "settings">, policies: Partial<LayoutPolicies> = DEFAULT_PROJECT_LAYOUT_POLICIES): LayoutTemplate {
  const letter = project.settings.pageSize === "letter";
  return createLayoutTemplate(
    {
      widthPt: letter ? 612 : 595.28,
      heightPt: letter ? 792 : 841.89,
      marginPt: { topPt: 54, rightPt: 54, bottomPt: 47, leftPt: 54 },
      columns: project.settings.twoColumn ? 2 : 1,
      gutterPt: 21,
    },
    policies,
  );
}

/** True when the block carries legacy layout fields the model maps into hints. */
function hasLegacyLayoutFields(block: Block): boolean {
  if (block.keepTogether) return true;
  if (block.type === "pageBreak") return true;
  if (block.type === "callout" || block.type === "image") {
    if (block.placement !== "here") return true;
  }
  if (block.type === "callout" || block.type === "table" || block.type === "statBlock") {
    if (block.span === "full") return true;
  }
  if (block.type === "image" && imageSpansColumns(block.layout)) return true;
  return false;
}

/**
 * Map one editor block to the composer's block contract.
 *
 * Delegates to `model.toLayoutBlock` (the single hint-resolution source) and,
 * when enabled, adds the adapter's structural policies: headings keep with the
 * next block and the TOC owns a page of its own.
 *
 * @param block Editor block.
 * @param options Adapter options controlling the structural TOC/heading rules.
 * @returns Layout block with compact hints.
 */
export function adaptBlockForLayout(block: Block, options: ProjectAdapterOptions = {}): LayoutBlock {
  return adaptBlockWithMeta(block, resolveOptions(options)).block;
}

/** Adapter-local structural augmentation on top of `model.toLayoutBlock`. */
function adaptBlockWithMeta(block: Block, resolved: ResolvedAdapterOptions): { block: LayoutBlock; augmented: boolean } {
  const base = toLayoutBlock(block);
  const hints: LayoutHints = { ...(base.hints ?? {}) };
  let augmented = false;
  if (resolved.keepHeadingsWithNext && block.type === "heading" && (!hints.keep || hints.keep === "auto")) {
    hints.keep = "with-next";
    augmented = true;
  }
  if (resolved.tocOwnPage && block.type === "toc") {
    if (hints.breakBefore !== "page") {
      hints.breakBefore = "page";
      augmented = true;
    }
    if (hints.breakAfter !== "page") {
      hints.breakAfter = "page";
      augmented = true;
    }
  }
  return { block: augmented ? { ...base, hints } : base, augmented };
}

function countHints(blocks: readonly LayoutBlock[], augmentedIds: ReadonlySet<string>): ProjectAdapterHintStats {
  const counts: ProjectAdapterHintStats = { spanFull: 0, floated: 0, kept: 0, breakBefore: 0, breakAfter: 0, policyAugmented: 0 };
  for (const block of blocks) {
    const hints = block.hints ?? {};
    if (hints.span === "full") counts.spanFull += 1;
    if (hints.float && hints.float !== "none") counts.floated += 1;
    if (hints.keep && hints.keep !== "auto") counts.kept += 1;
    if (hints.breakBefore && hints.breakBefore !== "auto") counts.breakBefore += 1;
    if (hints.breakAfter && hints.breakAfter !== "auto") counts.breakAfter += 1;
    if (augmentedIds.has(block.id)) counts.policyAugmented += 1;
  }
  return counts;
}

function richStats(block: Block): { blocks: number; runs: number } {
  if (!block.rich) return { blocks: 0, runs: 0 };
  const values = Object.values(block.rich);
  if (values.length === 0) return { blocks: 0, runs: 0 };
  return { blocks: 1, runs: values.reduce((total, runs) => total + runs.length, 0) };
}

function emptyKindCounts(): Record<LayoutBlockKind, number> {
  const counts = {} as Record<LayoutBlockKind, number>;
  for (const kind of Object.keys(FALLBACK_BLOCK_HEIGHTS) as LayoutBlockKind[]) counts[kind] = 0;
  return counts;
}

/**
 * Deterministic id for an adapter-synthetic block.
 *
 * @param chapterId Source chapter/section id.
 * @param reason Synthetic block kind.
 * @returns `<chapterId>::<reason>` (the adapter may append `-2`, … on collision).
 */
export function syntheticBlockId(chapterId: string, reason: SyntheticBlockReason): string {
  return `${chapterId}${SYNTHETIC_ID_SEPARATOR}${reason}`;
}

const SYNTHETIC_BLOCK_REASONS: readonly SyntheticBlockReason[] = ["chapter-heading", "opening-image", "front-matter-heading"];

/**
 * Parse the synthetic reason out of a layout block id.
 *
 * Accepts the deterministic id from {@link syntheticBlockId} and the adapter's
 * collision suffix (`-2`, …). Returns `null` for authored blocks.
 *
 * @param blockId Layout block id.
 * @returns Synthetic reason or null.
 */
export function syntheticBlockReason(blockId: string): SyntheticBlockReason | null {
  const index = blockId.lastIndexOf(SYNTHETIC_ID_SEPARATOR);
  if (index < 0) return null;
  const raw = blockId.slice(index + SYNTHETIC_ID_SEPARATOR.length);
  const direct = SYNTHETIC_BLOCK_REASONS.find((reason) => reason === raw);
  if (direct) return direct;
  const collision = /^(.+)-\d+$/.exec(raw);
  if (!collision) return null;
  return SYNTHETIC_BLOCK_REASONS.find((reason) => reason === collision[1]) ?? null;
}

function syntheticId(chapterId: string, reason: SyntheticBlockReason, taken: Set<string>): string {
  const base = syntheticBlockId(chapterId, reason);
  if (!taken.has(base)) {
    taken.add(base);
    return base;
  }
  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;
  const id = `${base}-${suffix}`;
  taken.add(id);
  return id;
}

/**
 * Adapt a project to the backend-neutral layout document plus measurement and
 * rendering metadata for the synthetic blocks.
 *
 * @param project Project to adapt.
 * @param options Adapter options; defaults include chapter headings and opening images.
 * @returns Document, template, synthetic blocks, statistics and warnings.
 */
export function adaptProjectForLayout(project: Project, options: ProjectAdapterOptions = {}): ProjectAdapterResult {
  const resolved = resolveOptions(options);
  const warnings: string[] = [];
  const synthetic: SyntheticLayoutBlock[] = [];
  const stats: ProjectAdapterStats = {
    sections: project.chapters.length,
    sectionKinds: { frontMatter: 0, chapter: 0, appendix: 0 },
    blocks: 0,
    realBlocks: 0,
    syntheticBlocks: 0,
    blocksByKind: emptyKindCounts(),
    hints: { spanFull: 0, floated: 0, kept: 0, breakBefore: 0, breakAfter: 0, policyAugmented: 0 },
    legacyMappedBlocks: 0,
    richBlocks: 0,
    richRuns: 0,
    tocBlocks: 0,
    pageBreakBlocks: 0,
    chapterHeadings: 0,
    frontMatterHeadings: 0,
    openingImages: 0,
  };
  if (project.settings.layoutMode === "source-positioned") {
    warnings.push("项目使用 source-positioned 布局；适配器输出 flow 文档，源页面坐标不会进入 PagePlan。");
  }
  const takenIds = new Set(project.chapters.flatMap((chapter) => chapter.blocks.map((block) => block.id)));
  const augmentedIds = new Set<string>();
  const allBlocks: LayoutBlock[] = [];
  const assetIds = new Set(project.assets.map((asset) => asset.id));

  const sections = project.chapters.map((chapter): ProjectLayoutSection => {
    const kind = chapterKind(chapter);
    stats.sectionKinds[kind] += 1;
    const blocks: LayoutBlock[] = [];
    if (chapter.blocks.length === 0) warnings.push(`章节“${chapter.id}”没有内容块。`);
    if (resolved.includeFrontMatterHeading && kind === "frontMatter") {
      const id = syntheticId(chapter.id, "front-matter-heading", takenIds);
      blocks.push({ id, kind: "heading" });
      synthetic.push({ id, sectionId: chapter.id, kind: "heading", reason: "front-matter-heading", fallbackHeightPt: SYNTHETIC_FALLBACK_HEIGHTS_PT["front-matter-heading"] });
      stats.frontMatterHeadings += 1;
    } else if (resolved.includeChapterHeadings && kind !== "frontMatter") {
      const id = syntheticId(chapter.id, "chapter-heading", takenIds);
      blocks.push({ id, kind: "heading", hints: { keep: "with-next" } });
      synthetic.push({ id, sectionId: chapter.id, kind: "heading", reason: "chapter-heading", fallbackHeightPt: SYNTHETIC_FALLBACK_HEIGHTS_PT["chapter-heading"] });
      stats.chapterHeadings += 1;
    }
    if (resolved.includeOpeningImages && chapter.openingImageAssetId) {
      if (!assetIds.has(chapter.openingImageAssetId)) {
        warnings.push(`章节“${chapter.id}”的章首图资源不存在：${chapter.openingImageAssetId}`);
      }
      const id = syntheticId(chapter.id, "opening-image", takenIds);
      blocks.push({ id, kind: "image", hints: { span: "full" } });
      synthetic.push({
        id,
        sectionId: chapter.id,
        kind: "image",
        reason: "opening-image",
        assetId: chapter.openingImageAssetId,
        fallbackHeightPt: SYNTHETIC_FALLBACK_HEIGHTS_PT["opening-image"],
      });
      stats.openingImages += 1;
    }
    for (const chapterBlock of chapter.blocks) {
      const { block: adapted, augmented } = adaptBlockWithMeta(chapterBlock, resolved);
      blocks.push(adapted);
      stats.realBlocks += 1;
      if (chapterBlock.type === "toc") stats.tocBlocks += 1;
      if (chapterBlock.type === "pageBreak") stats.pageBreakBlocks += 1;
      const rich = richStats(chapterBlock);
      stats.richBlocks += rich.blocks;
      stats.richRuns += rich.runs;
      if (hasLegacyLayoutFields(chapterBlock) && !chapterBlock.layoutHints) stats.legacyMappedBlocks += 1;
      if (augmented) augmentedIds.add(adapted.id);
      if (chapterBlock.type === "toc" && kind !== "frontMatter") warnings.push(`目录块“${chapterBlock.id}”不在 frontMatter 章节中，分页可能不符合渲染器行为。`);
    }
    allBlocks.push(...blocks);
    return {
      id: chapter.id,
      chapterId: chapter.id,
      chapterKind: kind,
      kind,
      title: chapter.title,
      ...(chapter.english ? { english: chapter.english } : {}),
      ...(chapter.openingImageAssetId ? { openingImageAssetId: chapter.openingImageAssetId } : {}),
      blocks,
    };
  });

  for (const block of allBlocks) stats.blocksByKind[block.kind] += 1;
  stats.blocks = allBlocks.length;
  stats.syntheticBlocks = synthetic.length;
  stats.hints = countHints(allBlocks, augmentedIds);

  if (stats.blocks === 0) warnings.push("项目没有任何可布局的内容块。");
  return {
    document: { sections },
    template: projectToLayoutTemplate(project, resolved.policies),
    synthetic,
    stats,
    warnings,
  };
}

/**
 * Convenience wrapper returning only the layout document.
 *
 * @param project Project to adapt.
 * @param options Adapter options.
 * @returns Layout document accepted by the composer and backends.
 */
export function projectToLayoutDocument(project: Project, options: ProjectAdapterOptions = {}): LayoutDocument {
  return adaptProjectForLayout(project, options).document;
}

/**
 * Render adaptation statistics as one human-readable line.
 *
 * @param stats Statistics returned by {@link adaptProjectForLayout}.
 * @returns Compact Chinese summary used by reports and tests.
 */
export function formatAdapterStats(stats: ProjectAdapterStats): string {
  const kinds = stats.sectionKinds;
  return [
    `节 ${stats.sections}（frontMatter ${kinds.frontMatter} / chapter ${kinds.chapter} / appendix ${kinds.appendix}）`,
    `块 ${stats.blocks}（真实 ${stats.realBlocks} + synthetic ${stats.syntheticBlocks}）`,
    `full-width ${stats.hints.spanFull}`,
    `float ${stats.hints.floated}`,
    `keep ${stats.hints.kept}`,
    `break ${stats.hints.breakBefore}/${stats.hints.breakAfter}`,
    `legacy ${stats.legacyMappedBlocks}`,
    `rich ${stats.richBlocks} 块/${stats.richRuns} runs`,
    `toc ${stats.tocBlocks}`,
    `pageBreak ${stats.pageBreakBlocks}`,
    `chapterHeading ${stats.chapterHeadings}`,
    `openingImage ${stats.openingImages}`,
  ].join("；");
}
