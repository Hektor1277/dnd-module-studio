import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { composeLayout } from "../layout/composer";
import { mockMeasure } from "../layout/mockMeasurement";
import {
  adaptBlockForLayout,
  adaptProjectForLayout,
  formatAdapterStats,
  isSyntheticLayoutBlockId,
  syntheticBlockId,
  syntheticBlockReason,
  projectToLayoutDocument,
  projectToLayoutTemplate,
  SYNTHETIC_FALLBACK_HEIGHTS_PT,
} from "../layout/projectAdapter";
import type { ProjectAdapterResult } from "../layout/projectAdapter";
import { templateFromProject } from "../layout/backends/latex";
import { toLayoutBlock, toLayoutDocument } from "../model";
import type { Block, CalloutBlock, ImageBlock, ImageLayout, ParagraphBlock, Placement, Project, Span, TableBlock } from "../model";
import { importProjectData } from "../storage";

const REAL_PROJECT_PATH = resolve("examples/stormwreck-replica/private/风骸岛之龙-复刻版.dndproj");

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    schemaVersion: 1,
    id: "adapter-fixture",
    title: "适配器测试",
    subtitle: "",
    settings: { pageSize: "A4", language: "zh-CN", twoColumn: true, theme: "storm-isle" },
    chapters: [],
    assets: [],
    updatedAt: new Date(0).toISOString(),
    ...overrides,
  };
}

const paragraph = (id: string, text = "段落正文", extra: Partial<ParagraphBlock> = {}): Block => ({ id, type: "paragraph", text, ...extra });
const heading = (id: string, text = "标题", level: 1 | 2 | 3 | 4 = 1): Block => ({ id, type: "heading", level, text });
const callout = (id: string, span: Span = "column", placement: Placement = "here"): CalloutBlock => ({ id, type: "callout", variant: "dmNote", title: "提示", text: "说明", span, placement });
const table = (id: string, span: Span = "column"): TableBlock => ({ id, type: "table", headers: ["A"], rows: [["1"]], span });
const stat = (id: string, span: Span = "column"): Block => ({ id, type: "statBlock", name: "生物", lines: [], actions: [], span });
const image = (id: string, layout: ImageLayout = "column-inline", placement: Placement = "here"): ImageBlock => ({
  id,
  type: "image",
  assetId: "asset-1",
  layout,
  placement,
  width: "full",
  fit: "contain",
  alignment: "center",
  caption: "",
  altText: "",
  edgeStyle: "none",
});
const pageBreak = (id: string): Block => ({ id, type: "pageBreak" });
const toc = (id: string): Block => ({ id, type: "toc" });
const divider = (id: string): Block => ({ id, type: "divider" });
const list = (id: string): Block => ({ id, type: "list", ordered: false, items: ["一", "二"] });

function fixtureProject(): Project {
  return makeProject({
    assets: [{ id: "asset-1", name: "opening.png", mimeType: "image/png", dataUrl: "data:image/png;base64," }],
    chapters: [
      {
        id: "front",
        kind: "frontMatter",
        title: "序",
        blocks: [paragraph("p-front"), toc("toc-1")],
      },
      {
        id: "chapter-1",
        kind: "chapter",
        title: "第一章：潮声",
        english: "Chapter One",
        openingImageAssetId: "asset-1",
        blocks: [
          heading("h-1", "章节标题"),
          paragraph("p-1", "带格式段落", { keepTogether: true, rich: { text: [{ text: "带" }, { text: "格式", marks: ["bold"] }] } }),
          callout("c-full", "full", "top"),
          image("img-span", "span-inline", "here"),
          table("t-full", "full"),
          stat("s-col"),
          pageBreak("pb-1"),
          heading("h-2", "节标题", 2),
          divider("d-1"),
          list("l-1"),
        ],
      },
      { id: "app-1", kind: "appendix", title: "附录：资料", blocks: [paragraph("p-app")] },
    ],
  });
}

function expectSyntheticMetadata(result: ProjectAdapterResult): void {
  for (const entry of result.synthetic) {
    expect(entry.id.startsWith(`${entry.sectionId}::`)).toBe(true);
    expect(isSyntheticLayoutBlockId(entry.id)).toBe(true);
    const block = result.document.sections
      .find((section) => section.id === entry.sectionId)
      ?.blocks.find((candidate) => candidate.id === entry.id);
    expect(block, `synthetic block ${entry.id} exists`).toBeDefined();
    expect(entry.fallbackHeightPt).toBe(SYNTHETIC_FALLBACK_HEIGHTS_PT[entry.reason]);
  }
}

function expectPlanHasNoEmptyPages(pageCount: number, placements: readonly { page: number }[]): void {
  for (let page = 1; page <= pageCount; page += 1) {
    expect(placements.some((placement) => placement.page === page), `page ${page} has placements`).toBe(true);
  }
}

describe("project adapter structure", () => {
  it("adapts sections, synthetic blocks and statistics with defaults", () => {
    const project = fixtureProject();
    const result = adaptProjectForLayout(project);
    expect(result.document.sections.map((section) => [section.id, section.chapterKind, section.kind, section.title])).toEqual([
      ["front", "frontMatter", "frontMatter", "序"],
      ["chapter-1", "chapter", "chapter", "第一章：潮声"],
      ["app-1", "appendix", "appendix", "附录：资料"],
    ]);
    expect(result.document.sections[1]).toMatchObject({ chapterId: "chapter-1", english: "Chapter One", openingImageAssetId: "asset-1" });

    // Synthetic blocks: chapter title + opening image per content chapter, none for front matter.
    expect(result.synthetic.map((entry) => [entry.id, entry.reason, entry.kind])).toEqual([
      ["chapter-1::chapter-heading", "chapter-heading", "heading"],
      ["chapter-1::opening-image", "opening-image", "image"],
      ["app-1::chapter-heading", "chapter-heading", "heading"],
    ]);
    expectSyntheticMetadata(result);

    // Synthetic blocks lead their section in reading order.
    expect(result.document.sections[1].blocks.slice(0, 2).map((block) => block.id)).toEqual(["chapter-1::chapter-heading", "chapter-1::opening-image"]);
    expect(result.document.sections[1].blocks[0].hints).toEqual({ keep: "with-next" });
    expect(result.document.sections[1].blocks[1].hints).toEqual({ span: "full" });
    expect(result.document.sections[0].blocks.map((block) => block.id)).toEqual(["p-front", "toc-1"]);

    // Stats cover real + synthetic blocks, kinds, hints, legacy fields and rich runs.
    expect(result.stats.sections).toBe(3);
    expect(result.stats.sectionKinds).toEqual({ frontMatter: 1, chapter: 1, appendix: 1 });
    expect(result.stats.realBlocks).toBe(13);
    expect(result.stats.syntheticBlocks).toBe(3);
    expect(result.stats.blocks).toBe(16);
    expect(result.stats.chapterHeadings).toBe(2);
    expect(result.stats.openingImages).toBe(1);
    expect(result.stats.tocBlocks).toBe(1);
    expect(result.stats.pageBreakBlocks).toBe(1);
    expect(result.stats.richBlocks).toBe(1);
    expect(result.stats.richRuns).toBe(2);
    expect(result.stats.blocksByKind.heading).toBe(4);
    expect(result.stats.blocksByKind.image).toBe(2);
    expect(result.stats.hints.spanFull).toBeGreaterThanOrEqual(4);
    expect(result.stats.hints.kept).toBe(5);
    expect(result.stats.hints.breakBefore).toBeGreaterThanOrEqual(2);
    expect(result.stats.hints.breakAfter).toBe(1);
    expect(result.stats.hints.policyAugmented).toBe(3);
    // paragraph keepTogether, callout span/placement, image span layout, table span, pageBreak.
    expect(result.stats.legacyMappedBlocks).toBe(5);
    expect(result.warnings).toEqual([]);
    expect(formatAdapterStats(result.stats)).toContain("真实 13");
    expect(formatAdapterStats(result.stats)).toContain("synthetic 3");
  });

  it("honours structural options and leaves model mapping untouched", () => {
    const project = fixtureProject();
    const bare = adaptProjectForLayout(project, { includeChapterHeadings: false, includeOpeningImages: false });
    expect(bare.synthetic).toEqual([]);
    expect(bare.document.sections.flatMap((section) => section.blocks).filter((block) => isSyntheticLayoutBlockId(block.id))).toEqual([]);
    expect(bare.stats.syntheticBlocks).toBe(0);

    const frontHeading = adaptProjectForLayout(project, { includeFrontMatterHeading: true });
    expect(frontHeading.document.sections[0].blocks[0]).toMatchObject({ id: "front::front-matter-heading", kind: "heading" });
    expect(frontHeading.stats.frontMatterHeadings).toBe(1);

    const plain = adaptProjectForLayout(project, { keepHeadingsWithNext: false, tocOwnPage: false });
    const plainBlocks = new Map(plain.document.sections.flatMap((section) => section.blocks).map((block) => [block.id, block]));
    expect(plainBlocks.get("h-1")?.hints?.keep).toBeUndefined();
    expect(plainBlocks.get("toc-1")?.hints).toBeUndefined();

    const defaultBlocks = new Map(adaptProjectForLayout(project).document.sections.flatMap((section) => section.blocks).map((block) => [block.id, block]));
    expect(defaultBlocks.get("toc-1")?.hints).toEqual({ breakBefore: "page", breakAfter: "page" });
    expect(defaultBlocks.get("h-1")?.hints).toEqual({ keep: "with-next" });
  });

  it("delegates to the model mapping (no second hint semantics)", () => {
    const project = fixtureProject();
    const realBlocks = project.chapters.flatMap((chapter) => chapter.blocks);
    for (const block of realBlocks) {
      expect(adaptBlockForLayout(block, { keepHeadingsWithNext: false, tocOwnPage: false })).toEqual(toLayoutBlock(block));
    }
    const parityOptions = {
      includeChapterHeadings: false,
      includeOpeningImages: false,
      includeFrontMatterHeading: false,
      keepHeadingsWithNext: false,
      tocOwnPage: false,
    } as const;
    const neutral = adaptProjectForLayout(project, parityOptions);
    const normalized = neutral.document.sections.map((section) => ({ id: section.id, kind: section.kind, title: section.title, blocks: section.blocks }));
    expect(normalized).toEqual(toLayoutDocument(project).sections);
    expect(projectToLayoutDocument(project, parityOptions)).toEqual(neutral.document);
  });

  it("derives the same page geometry as the WP2 template adapter", () => {
    const cases: Array<Partial<Project["settings"]>> = [
      { pageSize: "A4", twoColumn: true },
      { pageSize: "letter", twoColumn: true },
      { pageSize: "A4", twoColumn: false },
    ];
    for (const settings of cases) {
      const project = makeProject({ settings: { ...makeProject().settings, ...settings } });
      expect(projectToLayoutTemplate(project)).toEqual(templateFromProject(project));
    }
  });

  it("warns about source-positioned projects and missing opening assets", () => {
    const project = fixtureProject();
    project.settings = { ...project.settings, layoutMode: "source-positioned" };
    project.chapters[1] = { ...project.chapters[1], openingImageAssetId: "missing-asset" };
    const result = adaptProjectForLayout(project);
    const text = result.warnings.join("\n");
    expect(text).toContain("source-positioned");
    expect(text).toContain("missing-asset");
    expect(result.warnings.length).toBeGreaterThanOrEqual(2);
  });

  it("keeps synthetic ids unique when an authored id collides", () => {
    const project = makeProject({
      chapters: [{ id: "ch", kind: "chapter", title: "章", blocks: [heading("ch::chapter-heading"), paragraph("p")] }],
    });
    const result = adaptProjectForLayout(project);
    const synthetic = result.synthetic.find((entry) => entry.sectionId === "ch" && entry.reason === "chapter-heading");
    expect(synthetic).toBeDefined();
    expect(synthetic!.id).toBe("ch::chapter-heading-2");
    const ids = result.document.sections.flatMap((section) => section.blocks.map((block) => block.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("marks synthetic ids", () => {
    expect(isSyntheticLayoutBlockId("chapter-1::chapter-heading")).toBe(true);
    expect(isSyntheticLayoutBlockId("chapter-1::opening-image")).toBe(true);
    expect(isSyntheticLayoutBlockId("chapter-1")).toBe(false);
    expect(isSyntheticLayoutBlockId("paragraph-1")).toBe(false);
    expect(syntheticBlockId("chapter-1", "chapter-heading")).toBe("chapter-1::chapter-heading");
    expect(syntheticBlockId("chapter-1", "opening-image")).toBe("chapter-1::opening-image");
    expect(syntheticBlockReason("chapter-1::chapter-heading")).toBe("chapter-heading");
    expect(syntheticBlockReason("chapter-1::opening-image")).toBe("opening-image");
    expect(syntheticBlockReason("chapter-1::chapter-heading-2")).toBe("chapter-heading");
    expect(syntheticBlockReason("chapter-1")).toBeNull();
    expect(syntheticBlockReason("paragraph-1")).toBeNull();
  });
});

describe("adapted document composes", () => {
  it("produces a complete PagePlan with synthetic blocks and TOC page ownership", () => {
    const project = fixtureProject();
    const result = adaptProjectForLayout(project);
    const measurements = mockMeasure(result.document, result.template);
    const plan = composeLayout(result.document, result.template, measurements);
    expect(plan.pages.length).toBeGreaterThan(0);
    const documentBlocks = result.document.sections.flatMap((section) => section.blocks);
    const placeable = documentBlocks.filter((block) => block.kind !== "pageBreak");
    expect(plan.placements.map((placement) => placement.blockId).sort()).toEqual(placeable.map((block) => block.id).sort());
    expectPlanHasNoEmptyPages(plan.pages.length, plan.placements);
    // Chapter title synthetic precedes the first real block of its section.
    const headingOrder = plan.placements.find((placement) => placement.blockId === "chapter-1::chapter-heading")!.readingOrder;
    const bodyOrder = plan.placements.find((placement) => placement.blockId === "h-1")!.readingOrder;
    expect(headingOrder).toBeLessThan(bodyOrder);
    // The TOC owns its page: a page break before it and after it.
    const tocPlacement = plan.placements.find((placement) => placement.blockId === "toc-1")!;
    const nextAfterToc = [...plan.placements].sort((left, right) => left.readingOrder - right.readingOrder)[tocPlacement.readingOrder + 1];
    expect(nextAfterToc.page).toBeGreaterThan(tocPlacement.page);
    // A TOC owns its page: one explicit break before it and one after it. They
    // are distinct page boundaries (not a redundant break), so both are reported.
    const explicitBreaks = plan.diagnostics.filter((diagnostic) => diagnostic.code === "explicit-page-break");
    const tocBreaks = explicitBreaks.filter((diagnostic) => diagnostic.blockId === "toc-1");
    expect(tocBreaks).toHaveLength(2);
    expect(tocBreaks.map((diagnostic) => diagnostic.page).sort((left, right) => (left ?? 0) - (right ?? 0))).toEqual([1, 2]);
    expect(explicitBreaks.filter((diagnostic) => diagnostic.blockId === "pb-1")).toHaveLength(1);
    expect(plan.diagnostics.some((diagnostic) => diagnostic.code === "redundant-break-after")).toBe(false);
  });

  it("adapts the real stormwreck project and composes it", async () => {
    if (!existsSync(REAL_PROJECT_PATH)) {
      expect(existsSync(REAL_PROJECT_PATH), `missing ${REAL_PROJECT_PATH}`).toBe(false);
      return;
    }
    const bytes = new Uint8Array(readFileSync(REAL_PROJECT_PATH));
    const project = await importProjectData("风骸岛之龙-复刻版.dndproj", bytes);
    const result = adaptProjectForLayout(project);
    expect(result.document.sections).toHaveLength(8);
    expect(result.stats.sections).toBe(8);
    expect(result.stats.sectionKinds).toEqual({ frontMatter: 1, chapter: 4, appendix: 3 });
    expect(result.stats.realBlocks).toBe(639);
    expect(result.stats.syntheticBlocks).toBe(11);
    expect(result.stats.blocks).toBe(650);
    expect(result.stats.chapterHeadings).toBe(7);
    expect(result.stats.openingImages).toBe(4);
    expect(result.stats.tocBlocks).toBe(1);
    expect(result.stats.pageBreakBlocks).toBe(0);
    expect(result.stats.richBlocks).toBe(249);
    expect(result.stats.richRuns).toBe(1058);
    expect(result.stats.legacyMappedBlocks).toBe(8);
    expect(result.stats.blocksByKind.heading).toBe(146);
    expect(result.stats.blocksByKind.image).toBe(27);
    expect(result.template.page.columns).toBe(2);
    expect(formatAdapterStats(result.stats)).toContain("真实 639");
    // Synthetic ids stay fixed and are all placed by the composer.
    expect(result.synthetic.every((entry) => entry.id === `${entry.sectionId}::${entry.reason}`)).toBe(true);
    // No second hint semantics: disabling adapter policies equals the model document.
    const parityOptions = {
      includeChapterHeadings: false,
      includeOpeningImages: false,
      includeFrontMatterHeading: false,
      keepHeadingsWithNext: false,
      tocOwnPage: false,
    } as const;
    const neutral = adaptProjectForLayout(project, parityOptions);
    const normalized = neutral.document.sections.map((section) => ({ id: section.id, kind: section.kind, title: section.title, blocks: section.blocks }));
    expect(normalized).toEqual(toLayoutDocument(project).sections);

    const measurements = mockMeasure(result.document, result.template);
    const plan = composeLayout(result.document, result.template, measurements);
    expect(plan.pages.length).toBeGreaterThan(0);
    const placeable = result.document.sections.flatMap((section) => section.blocks).filter((block) => block.kind !== "pageBreak");
    expect(plan.placements).toHaveLength(placeable.length);
    expectPlanHasNoEmptyPages(plan.pages.length, plan.placements);
    const placedIds = new Set(plan.placements.map((placement) => placement.blockId));
    for (const entry of result.synthetic) expect(placedIds.has(entry.id), `placed ${entry.id}`).toBe(true);
  });
});
