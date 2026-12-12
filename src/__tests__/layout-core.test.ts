import { describe, expect, it } from "vitest";
import { FALLBACK_BLOCK_HEIGHTS, composeLayout, composerGeometry, resolveLayoutHints } from "../layout/composer";
import { DEFAULT_MOCK_KIND_HEIGHTS, mockMeasure, staticMeasurements } from "../layout/mockMeasurement";
import { naturalFlowBlockHints, naturalFlowBlockMarkers, naturalFlowBlockText, naturalFlowDocument, naturalFlowFixture, naturalFlowMeasurements, naturalFlowTemplate } from "../layout/fixtures/naturalFlow";
import { createA4Template, createLayoutTemplate, DEFAULT_LAYOUT_POLICIES } from "../layout/types";
import type { LayoutBlock, LayoutBlockKind, LayoutDocument, LayoutHints, LayoutTemplate, MeasurementMap, PagePlan } from "../layout/types";

/** A document section used by the small synthetic fixtures. */
interface LayoutDocumentSectionLike {
  id: string;
  kind: "frontMatter" | "chapter" | "appendix";
  blocks: LayoutBlock[];
}

const block = (id: string, kind: LayoutBlockKind = "paragraph", hints?: LayoutHints): LayoutBlock => (hints ? { id, kind, hints } : { id, kind });

/** One-section document with the given blocks. */
function oneSection(blocks: LayoutBlock[]): LayoutDocument {
  return { sections: [{ id: "section", kind: "chapter", blocks }] };
}

/** 300×300pt page, no margins, two 145pt columns and a 10pt gutter by default. */
function testTemplate(overrides: { columns?: 1 | 2 | 3; fullWidthPlacement?: "inline" | "next-page-top" | "current-page-top" | "auto"; keepHeadingWithNext?: boolean; chapterStartsNewPage?: boolean; balanceColumns?: boolean } = {}): LayoutTemplate {
  return createLayoutTemplate(
    { widthPt: 300, heightPt: 300, marginPt: { topPt: 0, rightPt: 0, bottomPt: 0, leftPt: 0 }, columns: overrides.columns ?? 2, gutterPt: 10 },
    {
      fullWidthPlacement: overrides.fullWidthPlacement ?? "next-page-top",
      keepHeadingWithNext: overrides.keepHeadingWithNext ?? false,
      chapterStartsNewPage: overrides.chapterStartsNewPage ?? false,
      balanceColumns: overrides.balanceColumns ?? false,
    },
  );
}

function compose(blocks: LayoutBlock[], heights: Record<string, number | { columnPt?: number; fullPt?: number }>, template: LayoutTemplate = testTemplate()): PagePlan {
  return composeLayout(oneSection(blocks), template, staticMeasurements(heights));
}

/** Section page ranges must not overlap: a chapter starts on a fresh page. */
function sectionPageRanges(plan: PagePlan, document: LayoutDocument): Map<string, { min: number; max: number }> {
  const ranges = new Map<string, { min: number; max: number }>();
  for (const placement of plan.placements) {
    const current = ranges.get(placement.sectionId);
    if (!current) ranges.set(placement.sectionId, { min: placement.page, max: placement.page });
    else ranges.set(placement.sectionId, { min: Math.min(current.min, placement.page), max: Math.max(current.max, placement.page) });
  }
  void document;
  return ranges;
}

/** Contract invariants that every plan must satisfy. */
function expectPlanInvariants(plan: PagePlan): void {
  expect(plan.schemaVersion).toBe(1);
  expect(plan.stats.pageCount).toBe(plan.pages.length);
  expect(plan.placements.map((placement) => placement.order)).toEqual(plan.placements.map((_placement, index) => index));
  // readingOrder numbers placeable blocks only and stays a 0..n-1 permutation.
  expect([...plan.placements].map((placement) => placement.readingOrder).sort((left, right) => left - right)).toEqual(
    plan.placements.map((_placement, index) => index),
  );
  // No empty pages: each page has at least one frame and one placement.
  plan.pages.forEach((frames, index) => {
    expect(frames.length, `page ${index + 1} has frames`).toBeGreaterThan(0);
    expect(plan.placements.some((placement) => placement.page === index + 1), `page ${index + 1} has placements`).toBe(true);
  });
  // Every placement points at an existing frame and fits inside it vertically.
  for (const placement of plan.placements) {
    expect(placement.page).toBeGreaterThanOrEqual(1);
    expect(placement.page).toBeLessThanOrEqual(plan.pages.length);
    const frames = plan.pages[placement.page - 1];
    const frame = frames[placement.frame];
    expect(frame, `frame ${placement.frame} exists on page ${placement.page}`).toBeDefined();
    expect(frame.id).toBe(placement.frameId);
    expect(placement.startYPt).toBeGreaterThanOrEqual(frame.yPt - 0.01);
    expect(placement.endYPt).toBeGreaterThan(placement.startYPt - 0.01);
  }
  // Placements in the same frame never overlap or go backwards.
  const byFrame = new Map<string, typeof plan.placements>();
  for (const placement of plan.placements) {
    const list = byFrame.get(placement.frameId) ?? [];
    list.push(placement);
    byFrame.set(placement.frameId, list);
  }
  for (const placements of byFrame.values()) {
    const ordered = [...placements].sort((left, right) => left.startYPt - right.startYPt);
    for (let index = 1; index < ordered.length; index += 1) {
      expect(ordered[index].startYPt).toBeGreaterThanOrEqual(ordered[index - 1].endYPt - 0.01);
    }
  }
  // A full-width placement always starts at its band's top.
  for (const placement of plan.placements) {
    const frame = plan.pages[placement.page - 1][placement.frame];
    if (frame.kind === "full") expect(placement.startYPt).toBe(frame.yPt);
    expect(placement.endYPt).toBeLessThanOrEqual(frame.yPt + frame.heightPt + 0.01);
  }
  // Frames on one page form a non-overlapping vertical stack.
  for (const frames of plan.pages) {
    for (let left = 0; left < frames.length; left += 1) {
      for (let right = left + 1; right < frames.length; right += 1) {
        const a = frames[left];
        const b = frames[right];
        const overlapX = Math.min(a.xPt + a.widthPt, b.xPt + b.widthPt) - Math.max(a.xPt, b.xPt);
        const overlapY = Math.min(a.yPt + a.heightPt, b.yPt + b.heightPt) - Math.max(a.yPt, b.yPt);
        expect(overlapX <= 0.01 || overlapY <= 0.01, `frames ${a.id}/${b.id} overlap`).toBe(true);
      }
    }
  }
  // Frame ids are unique on the whole plan.
  const frameIds = plan.pages.flatMap((frames) => frames.map((frame) => frame.id));
  expect(new Set(frameIds).size).toBe(frameIds.length);
  // The plan is plain JSON.
  expect(JSON.parse(JSON.stringify(plan))).toEqual(plan);
}

describe("layout geometry and hints", () => {
  it("derives A4 two-column geometry with 54pt margins", () => {
    const geometry = composerGeometry(createA4Template());
    expect(geometry.contentWidthPt).toBeCloseTo(487.28, 1);
    expect(geometry.contentHeightPt).toBeCloseTo(733.89, 1);
    expect(geometry.columnWidthPt).toBeCloseTo((487.28 - 21) / 2, 1);
    expect(geometry.columns).toBe(2);
  });

  it("supports one and three column grids", () => {
    const single = composerGeometry(createA4Template({}, { columns: 1 }));
    expect(single.columnWidthPt).toBeCloseTo(single.contentWidthPt, 5);
    const three = composerGeometry(createLayoutTemplate({ widthPt: 300, heightPt: 300, marginPt: { topPt: 0, rightPt: 0, bottomPt: 0, leftPt: 0 }, columns: 3, gutterPt: 10 }));
    expect(three.columnWidthPt).toBeCloseTo((300 - 20) / 3, 5);
  });

  it("applies template keep policy and explicit hints over it", () => {
    const heading = block("h", "heading");
    const keepByPolicy = resolveLayoutHints(heading, createLayoutTemplate({ widthPt: 100, heightPt: 100 }, { keepHeadingWithNext: true }));
    expect(keepByPolicy.keep).toBe("with-next");
    const noKeepByPolicy = resolveLayoutHints(heading, createLayoutTemplate({ widthPt: 100, heightPt: 100 }, { keepHeadingWithNext: false }));
    expect(noKeepByPolicy.keep).toBe("auto");
    const explicit = resolveLayoutHints(block("h", "heading", { keep: "together", span: "full", float: "next-page", breakBefore: "page", breakAfter: "page" }), createLayoutTemplate({ widthPt: 100, heightPt: 100 }, { keepHeadingWithNext: true }));
    expect(explicit).toEqual({ span: "full", float: "next-page", keep: "together", breakBefore: "page", breakAfter: "page" });
  });
});

describe("column filling", () => {
  it("fills the first column, then the second, then starts a new page", () => {
    const plan = compose([block("a"), block("b"), block("c")], { a: 200, b: 200, c: 200 });
    expect(plan.pages).toHaveLength(2);
    const placements = plan.placements.map((placement) => [placement.blockId, placement.page, placement.frame]);
    expect(placements).toEqual([["a", 1, 0], ["b", 1, 1], ["c", 2, 0]]);
    // Column frames share the page height and are offset by the gutter.
    const [firstPage] = plan.pages;
    expect(firstPage.map((frame) => [frame.kind, frame.column, frame.xPt, frame.yPt, frame.widthPt, frame.heightPt])).toEqual([
      ["column", 0, 0, 0, 145, 300],
      ["column", 1, 155, 0, 145, 300],
    ]);
    expectPlanInvariants(plan);
  });

  it("uses the full width for a single-column template", () => {
    const plan = compose([block("a"), block("b")], { a: 200, b: 200 }, testTemplate({ columns: 1 }));
    expect(plan.pages).toHaveLength(2);
    expect(plan.pages[0][0]).toMatchObject({ kind: "column", column: 0, widthPt: 300, heightPt: 300 });
    expect(plan.placements.map((placement) => placement.page)).toEqual([1, 2]);
    expectPlanInvariants(plan);
  });

  it("counts a full-width band once when computing unused space", () => {
    // One page, two columns, content height 300: capacity is 600 column-points.
    const plan = compose([block("wide", "image", { span: "full" })], { wide: { columnPt: 120, fullPt: 100 } });
    expect(plan.stats.usedHeightPt).toBe(100);
    expect(plan.stats.unusedHeightPt).toBe(500);
    expectPlanInvariants(plan);
  });

  it("starts a fresh page when the last column has no room", () => {
    const plan = compose([block("a"), block("b"), block("c")], { a: 280, b: 280, c: 280 }, testTemplate({ columns: 1 }));
    expect(plan.pages).toHaveLength(3);
    expectPlanInvariants(plan);
  });
});

describe("keep rules", () => {
  it("moves a heading to the next column so it stays with its following block", () => {
    const plan = compose(
      [block("lead"), block("h", "heading"), block("next")],
      { lead: 200, h: 40, next: 100 },
      testTemplate({ keepHeadingWithNext: true }),
    );
    const heading = plan.placements.find((placement) => placement.blockId === "h");
    const next = plan.placements.find((placement) => placement.blockId === "next");
    expect(heading).toMatchObject({ page: 1, frame: 1, startYPt: 0 });
    expect(next).toMatchObject({ page: 1, frame: 1 });
    expect(plan.diagnostics.some((diagnostic) => diagnostic.code === "keep-unsatisfied")).toBe(false);
    expectPlanInvariants(plan);
  });

  it("reports a heading whose pair cannot fit on one page", () => {
    const plan = compose(
      [block("lead"), block("h", "heading"), block("next")],
      { lead: 250, h: 100, next: 300 },
      testTemplate({ keepHeadingWithNext: true }),
    );
    const keepWarning = plan.diagnostics.find((diagnostic) => diagnostic.code === "keep-unsatisfied");
    expect(keepWarning).toMatchObject({ blockId: "h", severity: "warning", page: 1 });
    expectPlanInvariants(plan);
  });

  it("does not move a heading when it is the first block of the column", () => {
    const plan = compose([block("h", "heading"), block("next")], { h: 200, next: 200 }, testTemplate({ keepHeadingWithNext: true }));
    expect(plan.placements.find((placement) => placement.blockId === "h")).toMatchObject({ page: 1, frame: 0 });
    expectPlanInvariants(plan);
  });
});

describe("full-width blocks", () => {
  it("places a full-width block at the top of the current page when the page is empty", () => {
    const plan = compose([block("map", "image", { span: "full" }), block("body")], { map: { columnPt: 120, fullPt: 100 }, body: 120 });
    expect(plan.pages).toHaveLength(1);
    const frames = plan.pages[0];
    expect(frames[0]).toMatchObject({ kind: "full", column: -1, xPt: 0, yPt: 0, widthPt: 300, heightPt: 100 });
    expect(frames[1]).toMatchObject({ kind: "column", column: 0, yPt: 100, heightPt: 200 });
    expect(plan.placements.find((placement) => placement.blockId === "map")).toMatchObject({ page: 1, frame: 0, startYPt: 0, endYPt: 100 });
    expect(plan.diagnostics.some((diagnostic) => diagnostic.code === "full-width-moved")).toBe(false);
    expectPlanInvariants(plan);
  });

  it("places a full-width block inline, truncating the columns above and continuing below", () => {
    const tallPage = createLayoutTemplate(
      { widthPt: 300, heightPt: 400, marginPt: { topPt: 0, rightPt: 0, bottomPt: 0, leftPt: 0 }, columns: 2, gutterPt: 10 },
      { fullWidthPlacement: "inline", chapterStartsNewPage: false, keepHeadingWithNext: false, balanceColumns: false },
    );
    const plan = compose(
      [block("before"), block("wide", "image", { span: "full" }), block("after")],
      { before: 200, wide: { columnPt: 120, fullPt: 100 }, after: 100 },
      tallPage,
    );
    // One compact page: columns above the band, the band, then a fresh column segment below.
    expect(plan.pages).toHaveLength(1);
    expect(plan.pages[0].map((frame) => [frame.kind, frame.column, frame.yPt, frame.heightPt])).toEqual([
      ["column", 0, 0, 200],
      ["full", -1, 200, 100],
      ["column", 0, 300, 100],
    ]);
    expect(plan.placements.map((placement) => [placement.blockId, placement.frame, placement.startYPt, placement.endYPt])).toEqual([
      ["before", 0, 0, 200],
      ["wide", 1, 200, 300],
      ["after", 2, 300, 400],
    ]);
    expect(plan.placements.every((placement) => placement.order === placement.readingOrder)).toBe(true);
    // The columns above the band were truncated to their used height.
    expect(plan.pages[0][0].heightPt).toBe(200);
    expect(plan.stats.unusedHeightPt).toBe(400);
    expect(plan.diagnostics.some((diagnostic) => diagnostic.code === "full-width-moved")).toBe(false);
    expectPlanInvariants(plan);
  });

  it("keeps the full line: an inline policy falls back to the next page when the band does not fit", () => {
    const plan = compose(
      [block("before"), block("wide", "table", { span: "full" })],
      { before: 250, wide: { columnPt: 160, fullPt: 160 } },
      testTemplate({ fullWidthPlacement: "inline" }),
    );
    expect(plan.pages).toHaveLength(2);
    expect(plan.diagnostics.find((diagnostic) => diagnostic.code === "full-width-moved")).toMatchObject({ blockId: "wide", severity: "warning", page: 1 });
    const moved = plan.diagnostics.find((diagnostic) => diagnostic.code === "full-width-moved");
    expect((moved?.details as { unusedHeightPt: number }).unusedHeightPt).toBe(350);
    expect(plan.pages[1][0]).toMatchObject({ kind: "full", yPt: 0, heightPt: 160 });
    // page 1: 600 - 250 unused; page 2: 600 - 160 unused.
    expect(plan.stats.unusedHeightPt).toBe(350 + 440);
    expectPlanInvariants(plan);
  });

  it("moves a full-width block after content to the next page top and records exact unused space", () => {
    const plan = compose([block("before"), block("wide", "table", { span: "full" }), block("after")], { before: 200, wide: { columnPt: 96, fullPt: 100 }, after: 100 });
    expect(plan.pages).toHaveLength(2);
    const moved = plan.diagnostics.find((diagnostic) => diagnostic.code === "full-width-moved");
    expect(moved).toMatchObject({ blockId: "wide", severity: "warning", page: 1 });
    expect((moved?.details as { unusedHeightPt: number }).unusedHeightPt).toBe(400);
    const unused = plan.diagnostics.find((diagnostic) => diagnostic.code === "full-width-unused-space");
    expect((unused?.details as { unusedHeightPt: number }).unusedHeightPt).toBe(400);
    // Total unused: page 1 = 600 - 200, page 2 = 600 - (full band 100 + after 100).
    expect(plan.stats.unusedHeightPt).toBe(800);
    expect(plan.stats.movedFullWidthBlocks).toBe(1);
    // Page two: full band first, then the column content below it.
    expect(plan.pages[1][0]).toMatchObject({ kind: "full", yPt: 0, heightPt: 100 });
    expect(plan.pages[1][1]).toMatchObject({ kind: "column", yPt: 100, heightPt: 200 });
    expect(plan.placements.find((placement) => placement.blockId === "after")).toMatchObject({ page: 2, frame: 1, startYPt: 100 });
    expectPlanInvariants(plan);
  });

  it("defers and backfills under the auto policy, exposing order vs readingOrder", () => {
    // 250 + 160 pt cannot be placed inline in a 300pt column area, so the band
    // is deferred and the remaining page is backfilled.
    const plan = compose(
      [block("p1"), block("wide", "image", { span: "full" }), block("p2"), block("p3")],
      { p1: 250, wide: { columnPt: 160, fullPt: 160 }, p2: 50, p3: 50 },
      testTemplate({ fullWidthPlacement: "auto" }),
    );
    expect(plan.pages).toHaveLength(2);
    const wide = plan.placements.find((placement) => placement.blockId === "wide");
    expect(wide).toMatchObject({ page: 2, startYPt: 0, readingOrder: 1, order: 3 });
    expect(plan.placements.map((placement) => placement.blockId)).toEqual(["p1", "p2", "p3", "wide"]);
    // Backfilled block order in the placements array differs from reading order.
    expect(plan.placements.find((placement) => placement.blockId === "p2")).toMatchObject({ readingOrder: 2, order: 1 });
    expect(plan.stats.deferredFullWidthBlocks).toBe(1);
    expect(plan.stats.backfilledBlocks).toBe(2);
    const codes = plan.diagnostics.map((diagnostic) => diagnostic.code);
    expect(codes).toContain("full-width-deferred");
    expect(codes).toContain("full-width-floated");
    const floated = plan.diagnostics.find((diagnostic) => diagnostic.code === "full-width-floated");
    expect((floated?.details as { backfilledBlocks: number }).backfilledBlocks).toBe(2);
    expectPlanInvariants(plan);
  });

  it("does not defer when the page is still empty", () => {
    const plan = compose([block("wide", "image", { span: "full" }), block("body")], { wide: { columnPt: 120, fullPt: 100 }, body: 100 }, testTemplate({ fullWidthPlacement: "auto" }));
    expect(plan.stats.deferredFullWidthBlocks).toBe(0);
    expect(plan.pages[0][0]).toMatchObject({ kind: "full" });
    expectPlanInvariants(plan);
  });

  it("diagnoses a full-width block taller than the page", () => {
    const plan = compose([block("huge", "image", { span: "full" })], { huge: { columnPt: 400, fullPt: 400 } });
    expect(plan.diagnostics.find((diagnostic) => diagnostic.code === "block-overflow")).toMatchObject({ blockId: "huge", severity: "error", page: 1 });
    expect(plan.placements[0]).toMatchObject({ page: 1, startYPt: 0, endYPt: 400 });
    expect(plan.pages).toHaveLength(1);
  });

  it("stacks consecutive full-width blocks as top bands and fills columns below", () => {
    const plan = compose(
      [block("a", "image", { span: "full" }), block("b", "table", { span: "full" }), block("c")],
      { a: { columnPt: 100, fullPt: 80 }, b: { columnPt: 96, fullPt: 60 }, c: 100 },
    );
    expect(plan.pages[0].map((frame) => [frame.kind, frame.yPt, frame.heightPt])).toEqual([
      ["full", 0, 80],
      ["full", 80, 60],
      ["column", 140, 160],
    ]);
    expect(plan.placements.map((placement) => [placement.blockId, placement.frame, placement.startYPt])).toEqual([
      ["a", 0, 0],
      ["b", 1, 80],
      ["c", 2, 140],
    ]);
    expectPlanInvariants(plan);
  });

  it("records an unsupported bottom float instead of silently ignoring it", () => {
    const plan = compose([block("bottom", "table", { span: "full", float: "bottom" })], { bottom: { columnPt: 96, fullPt: 100 } });
    expect(plan.diagnostics.find((diagnostic) => diagnostic.code === "full-width-bottom-unsupported")).toMatchObject({ blockId: "bottom", severity: "info" });
    expectPlanInvariants(plan);
  });
});

describe("explicit and section breaks", () => {
  it("turns a pageBreak block into a page boundary without placing the marker", () => {
    const plan = compose([block("a"), block("break", "pageBreak"), block("b")], { a: 100, b: 100 });
    expect(plan.pages).toHaveLength(2);
    expect(plan.placements.map((placement) => placement.blockId)).toEqual(["a", "b"]);
    expect(plan.diagnostics.filter((diagnostic) => diagnostic.code === "explicit-page-break")).toHaveLength(1);
    expectPlanInvariants(plan);
  });

  it("never emits a blank page for trailing or repeated page breaks", () => {
    const trailing = compose([block("a"), block("break", "pageBreak")], { a: 100 });
    expect(trailing.pages).toHaveLength(1);
    expectPlanInvariants(trailing);

    const repeated = compose([block("a"), block("b1", "pageBreak"), block("b2", "pageBreak"), block("b")], { a: 100, b: 100 });
    expect(repeated.pages).toHaveLength(2);
    expect(repeated.diagnostics.some((diagnostic) => diagnostic.code === "page-break-ignored")).toBe(true);
    expectPlanInvariants(repeated);
  });

  it("honours breakBefore page/column and breakAfter page", () => {
    const beforePage = compose([block("a"), block("b", "paragraph", { breakBefore: "page" })], { a: 100, b: 100 });
    expect(beforePage.placements.map((placement) => placement.page)).toEqual([1, 2]);

    const beforeColumn = compose([block("a"), block("b", "paragraph", { breakBefore: "column" })], { a: 200, b: 200 });
    expect(beforeColumn.placements.map((placement) => [placement.page, placement.frame])).toEqual([[1, 0], [1, 1]]);

    const afterPage = compose([block("a", "paragraph", { breakAfter: "page" }), block("b")], { a: 100, b: 100 });
    expect(afterPage.placements.map((placement) => placement.page)).toEqual([1, 2]);
    expectPlanInvariants(beforePage);
    expectPlanInvariants(beforeColumn);
    expectPlanInvariants(afterPage);
  });

  it("starts chapters on a fresh page when the template asks for it", () => {
    const document: LayoutDocument = {
      sections: [
        { id: "one", kind: "chapter", blocks: [block("a")] },
        { id: "two", kind: "chapter", blocks: [block("b")] },
      ],
    };
    const heights = staticMeasurements({ a: 100, b: 100 });
    const withBreak = composeLayout(document, testTemplate({ chapterStartsNewPage: true }), heights);
    expect(withBreak.pages).toHaveLength(2);
    // The first section opens the document; only the second starts a new page.
    expect(withBreak.diagnostics.filter((diagnostic) => diagnostic.code === "chapter-start")).toHaveLength(1);
    expectPlanInvariants(withBreak);

    const withoutBreak = composeLayout(document, testTemplate({ chapterStartsNewPage: false }), heights);
    expect(withoutBreak.pages).toHaveLength(1);
    expect(withoutBreak.diagnostics.some((diagnostic) => diagnostic.code === "chapter-start")).toBe(false);
  });

  it("starts a new section page after deferred full-width bands, never sharing a page", () => {
    const document: LayoutDocument = {
      sections: [
        { id: "chapter-1", kind: "chapter", blocks: [block("a"), block("wide", "image", { span: "full" }), block("a2")] },
        { id: "chapter-2", kind: "chapter", blocks: [block("b"), block("b2")] },
      ],
    };
    const plan = composeLayout(
      document,
      testTemplate({ chapterStartsNewPage: true, fullWidthPlacement: "auto" }),
      staticMeasurements({ a: 250, wide: { columnPt: 160, fullPt: 160 }, a2: 50, b: 100, b2: 100 }),
    );
    // chapter-1: page 1 content, page 2 its deferred full-width band;
    // chapter-2 must start on page 3, not below the band.
    expect(plan.pages.length).toBeGreaterThanOrEqual(3);
    const first = plan.placements.find((placement) => placement.sectionId === "chapter-2");
    expect(first).toBeDefined();
    const ranges = sectionPageRanges(plan, document);
    expect(ranges.get("chapter-1")!.max).toBeLessThan(ranges.get("chapter-2")!.min);
    // The chapter-1 band has a page of its own (page 2), and chapter-2 starts at a page top.
    const band = plan.placements.find((placement) => placement.blockId === "wide");
    expect(band?.page).toBe(2);
    expect(first!.page).toBe(3);
    const firstFrame = plan.pages[first!.page - 1][first!.frame];
    expect(first!.startYPt).toBe(firstFrame.yPt);
    expect(firstFrame.kind).toBe("column");
    expectPlanInvariants(plan);
  });

  it("ignores a column break at the top of an empty column", () => {
    const plan = compose([block("a", "paragraph", { breakBefore: "column" }), block("b")], { a: 100, b: 100 });
    expect(plan.placements.map((placement) => [placement.page, placement.frame])).toEqual([[1, 0], [1, 0]]);
    expectPlanInvariants(plan);
  });
});

describe("fallbacks and diagnostics", () => {
  it("uses fallback heights and warns when measurements are missing", () => {
    const plan = composeLayout(oneSection([block("p")]), testTemplate(), {});
    const fallback = FALLBACK_BLOCK_HEIGHTS.paragraph;
    expect(plan.diagnostics.find((diagnostic) => diagnostic.code === "measurement-missing")).toMatchObject({ blockId: "p", severity: "warning" });
    expect(plan.placements[0]).toMatchObject({ startYPt: 0, endYPt: fallback });
    expectPlanInvariants(plan);
  });

  it("keeps an over-tall atomic block on one page and reports the overflow", () => {
    const plan = compose([block("tall")], { tall: 900 });
    expect(plan.placements[0]).toMatchObject({ page: 1, startYPt: 0, endYPt: 900 });
    expect(plan.diagnostics.find((diagnostic) => diagnostic.code === "block-overflow")).toMatchObject({ blockId: "tall", severity: "error" });
    expect(plan.pages).toHaveLength(1);
    expect(plan.stats.unusedHeightPt).toBe(0);
  });

  it("ignores non-finite measurements and never leaks NaN into the JSON plan", () => {
    const plan = composeLayout(oneSection([block("bad")]), testTemplate(), {
      bad: { blockId: "bad", columnHeightPt: Number.NaN, fullHeightPt: Number.POSITIVE_INFINITY },
    });
    expect(plan.placements[0]).toMatchObject({ startYPt: 0, endYPt: FALLBACK_BLOCK_HEIGHTS.paragraph });
    // JSON.stringify would turn NaN/Infinity into null.
    expect(JSON.stringify(plan)).not.toContain(":null");
    expectPlanInvariants(plan);
  });

  it("notes that M1 does not balance columns", () => {
    const plan = compose([block("a")], { a: 100 }, testTemplate({ balanceColumns: true }));
    expect(plan.diagnostics.some((diagnostic) => diagnostic.code === "column-balance-not-implemented")).toBe(true);
  });

  it("supports templates without any policy overrides", () => {
    expect(DEFAULT_LAYOUT_POLICIES).toMatchObject({ fullWidthPlacement: "next-page-top", chapterStartsNewPage: true, keepHeadingWithNext: true });
    expect(DEFAULT_LAYOUT_POLICIES.balanceColumns).toBe(false);
  });
});

describe("natural-flow fixture", () => {
  it("composes every block into non-empty pages and exposes full-width placements", () => {
    const { template, document, measurements } = naturalFlowFixture;
    const plan = composeLayout(document, template, measurements);
    // Inline full-width placement keeps the planned pages compact: one page per
    // preface/chapter start, two for chapter 2, one for the appendix.
    expect(plan.pages).toHaveLength(5);
    expect(plan.stats.pageCount).toBeLessThanOrEqual(6);
    expectPlanInvariants(plan);

    // Section page ranges never overlap, and every section starts at a page top.
    const ranges = sectionPageRanges(plan, document);
    const orderedSections = document.sections.map((section) => section.id);
    for (let index = 1; index < orderedSections.length; index += 1) {
      const previous = ranges.get(orderedSections[index - 1])!;
      const current = ranges.get(orderedSections[index])!;
      expect(current.min, `${orderedSections[index]} starts after ${orderedSections[index - 1]}`).toBeGreaterThan(previous.max);
      const first = plan.placements.filter((placement) => placement.sectionId === orderedSections[index]).sort((left, right) => left.readingOrder - right.readingOrder)[0];
      const frame = plan.pages[first.page - 1][first.frame];
      expect(first.startYPt).toBe(frame.yPt);
      expect(frame.kind).toBe("column");
    }

    // stats are independently recomputable: unused = pages*columns*contentHeight - used.
    expect(plan.stats.usedHeightPt).toBe(2270);
    expect(plan.stats.unusedHeightPt).toBeCloseTo(5 * 2 * 733.89 - 2270, 2);

    const allBlocks = document.sections.flatMap((section) => section.blocks);
    const placeable = allBlocks.filter((candidate) => candidate.kind !== "pageBreak");
    const placedIds = plan.placements.map((placement) => placement.blockId).sort();
    expect(placedIds).toEqual(placeable.map((candidate) => candidate.id).sort());
    expect(plan.placements).toHaveLength(placeable.length);

    // Full-width blocks lead their page and their placement starts at the band top.
    for (const placement of plan.placements.filter((entry) => entry.kind === "image" || entry.kind === "table" || entry.kind === "statBlock")) {
      const frame = plan.pages[placement.page - 1][placement.frame];
      if (frame.kind !== "full") continue;
      expect(placement.startYPt).toBe(frame.yPt);
      expect(frame.xPt).toBe((naturalFlowTemplate.page.marginPt?.leftPt ?? 54));
      expect(frame.widthPt).toBeCloseTo(plan.stats.contentWidthPt, 1);
    }

    // The auto policy placed full-width blocks inline: no deferred band-only pages.
    expect(plan.stats.deferredFullWidthBlocks).toBe(0);
    expect(plan.stats.backfilledBlocks).toBe(0);
    expect(plan.diagnostics.some((diagnostic) => diagnostic.code === "full-width-deferred")).toBe(false);
    expect(plan.diagnostics.some((diagnostic) => diagnostic.code === "full-width-floated")).toBe(false);
    // At least one full-width frame sits mid-page (inline), not only at page tops.
    const topMargin = naturalFlowTemplate.page.marginPt.topPt;
    const inlineBands = plan.pages.flatMap((frames) => frames.filter((frame) => frame.kind === "full" && frame.yPt > topMargin + 0.5));
    expect(inlineBands.length).toBeGreaterThan(0);
    // No page is a band-only page: every page carries at least one column placement.
    plan.pages.forEach((frames, index) => {
      const pageNumber = index + 1;
      const columnPlacements = plan.placements.filter((placement) => placement.page === pageNumber && frames[placement.frame]?.kind === "column");
      expect(columnPlacements.length, `page ${pageNumber} has column content`).toBeGreaterThan(0);
    });
    // Inline placement keeps reading order equal to physical order for this fixture.
    expect(plan.placements.every((placement) => placement.order === placement.readingOrder)).toBe(true);

    // Full-width frames are leading frames on every page.
    plan.pages.forEach((frames, index) => {
      const firstColumn = frames.findIndex((frame) => frame.kind === "column");
      if (firstColumn > 0) expect(frames.slice(0, firstColumn).every((frame) => frame.kind === "full"), `page ${index + 1}`).toBe(true);
    });

    expect(plan.stats.forcedPageBreaks).toBeGreaterThanOrEqual(3);
    expect(plan.diagnostics.filter((diagnostic) => diagnostic.code === "chapter-start").length).toBeGreaterThanOrEqual(3);

    // WP2/WP5 can map plan placements to a real project through these tokens.
    for (const blockId of plan.placements.map((placement) => placement.blockId)) {
      expect(naturalFlowBlockText[blockId], `text for ${blockId}`).toBeTruthy();
      expect(naturalFlowBlockMarkers[blockId]).toBe(`NF-${blockId}`);
    }
    expect(Object.keys(naturalFlowBlockText).sort()).toEqual(allBlocks.filter((candidate) => candidate.kind !== "pageBreak").map((candidate) => candidate.id).sort());
    // Hints are exposed so a backend can map the semantic document without re-deriving them.
    expect(naturalFlowBlockHints["ch1-fullmap"]).toEqual({ span: "full" });
    expect(naturalFlowBlockHints["ch1-fulltable"]).toEqual({ span: "full" });
  });

  it("is deterministic and JSON round-trips", () => {
    const first = composeLayout(naturalFlowDocument, naturalFlowTemplate, naturalFlowMeasurements);
    const second = composeLayout(naturalFlowDocument, naturalFlowTemplate, naturalFlowMeasurements);
    expect(second).toEqual(first);
    expect(JSON.parse(JSON.stringify(first))).toEqual(first);
  });
});

describe("mock measurement helpers", () => {
  it("builds deterministic kind heights and supports overrides and scaling", () => {
    const document = oneSection([block("h", "heading"), block("p"), block("t", "table")]);
    const template = testTemplate();
    const base = mockMeasure(document, template);
    expect(base.h.columnHeightPt).toBe(DEFAULT_MOCK_KIND_HEIGHTS.heading.columnPt);
    expect(base.p.fullHeightPt).toBe(DEFAULT_MOCK_KIND_HEIGHTS.paragraph.fullPt);
    expect(base.t.columnHeightPt).toBe(DEFAULT_MOCK_KIND_HEIGHTS.table.columnPt);

    const scaled = mockMeasure(document, template, { scale: 2 });
    expect(scaled.h.columnHeightPt).toBe(DEFAULT_MOCK_KIND_HEIGHTS.heading.columnPt * 2);

    const overridden = mockMeasure(document, template, { byId: { p: { columnPt: 10 } }, byKind: { table: { fullPt: 11 } } });
    expect(overridden.p).toMatchObject({ columnHeightPt: 10, fullHeightPt: 76 });
    expect(overridden.t).toMatchObject({ columnHeightPt: 96, fullHeightPt: 11 });
  });

  it("builds exact static measurements from numbers or width objects", () => {
    const measurements = staticMeasurements({ a: 40, b: { columnPt: 50, fullPt: 60 }, c: { columnPt: 70 } }) as MeasurementMap;
    expect(measurements.a).toMatchObject({ columnHeightPt: 40, fullHeightPt: 40 });
    expect(measurements.b).toMatchObject({ columnHeightPt: 50, fullHeightPt: 60 });
    expect(measurements.c).toMatchObject({ columnHeightPt: 70, fullHeightPt: 70 });
  });
});
