import { describe, expect, it } from "vitest";
import { paginatePaperUnits, paperGeometry } from "../components/PaperPagination";
import type { PaperFlowUnit, PaperPage, PaperPageSegment } from "../components/PaperPagination";

const column = (id: string, height: number, extra: Partial<PaperFlowUnit> = {}): PaperFlowUnit => ({ id, height, span: "column", ...extra });
const full = (id: string, height: number, extra: Partial<PaperFlowUnit> = {}): PaperFlowUnit => ({ id, height, span: "full", ...extra });

/** Unit ids in reading order across all segments and pages. */
function flowIds(pages: PaperPage[]): string[] {
  return pages.flatMap((page) => page.segments.flatMap((segment: PaperPageSegment) => segment.kind === "columns" ? segment.columns.flat().map((unit) => unit.id) : [segment.unit.id]));
}

describe("paper geometry", () => {
  it("derives A4 and Letter content boxes from the 54pt margins", () => {
    const a4 = paperGeometry("A4");
    expect(a4.pageWidth).toBeCloseTo(595.28, 1);
    expect(a4.pageHeight).toBeCloseTo(841.89, 1);
    expect(a4.contentWidth).toBeCloseTo(a4.pageWidth - 108, 5);
    expect(a4.contentHeight).toBeCloseTo(a4.pageHeight - 108, 5);
    const letter = paperGeometry("letter");
    expect(letter.pageWidth).toBeCloseTo(612, 3);
    expect(letter.pageHeight).toBeCloseTo(792, 3);
  });
});

describe("virtual page assignment", () => {
  it("fills one column at a time and starts a new sheet when the column is full", () => {
    const pages = paginatePaperUnits([column("a", 40), column("b", 40), column("c", 40)], { contentHeight: 100, columnCount: 1 });
    expect(pages).toHaveLength(2);
    expect(flowIds(pages)).toEqual(["a", "b", "c"]);
    expect(pages[0].segments).toHaveLength(1);
  });

  it("fills the first column, then the second, then starts a new sheet", () => {
    const pages = paginatePaperUnits([column("a", 60), column("b", 60), column("c", 60)], { contentHeight: 100, columnCount: 2 });
    expect(pages).toHaveLength(2);
    expect(flowIds(pages)).toEqual(["a", "b", "c"]);
    const first = pages[0].segments[0];
    expect(first.kind).toBe("columns");
    if (first.kind !== "columns") throw new Error("expected a column segment");
    expect(first.columns.map((items) => items.map((unit) => unit.id))).toEqual([["a"], ["b"]]);
  });

  it("gives full-width blocks their own full segment and continues columns after them", () => {
    const pages = paginatePaperUnits([column("a", 30), full("wide", 20), column("b", 30)], { contentHeight: 100, columnCount: 2 });
    expect(pages).toHaveLength(1);
    expect(pages[0].segments.map((segment) => segment.kind)).toEqual(["columns", "full", "columns"]);
    expect(flowIds(pages)).toEqual(["a", "wide", "b"]);
  });

  it("moves a full-width block to the next sheet when the current page has no room", () => {
    const pages = paginatePaperUnits([column("filler", 90), full("wide", 30), column("tail", 10)], { contentHeight: 100, columnCount: 2 });
    expect(flowIds(pages)).toEqual(["filler", "wide", "tail"]);
    expect(pages.length).toBeGreaterThanOrEqual(2);
    // The headerless page carries the wide block at the top of a fresh sheet.
    const widePage = pages.find((page) => page.segments.some((segment) => segment.kind === "full" && segment.unit.id === "wide"));
    expect(widePage?.segments[0]).toMatchObject({ kind: "full" });
  });

  it("starts a node-bearing break-before unit on a new sheet and skips marker-only breaks", () => {
    const pages = paginatePaperUnits([
      column("before", 20),
      full("toc", 50, { breakBefore: true, renders: true }),
      full("page-break-marker", 0, { breakBefore: true, renders: false }),
      column("after", 20),
    ], { contentHeight: 100, columnCount: 2 });
    expect(pages).toHaveLength(3);
    expect(flowIds(pages)).toEqual(["before", "toc", "after"]);
  });

  it("reserves the header height on page one and moves a too-tall block to page two", () => {
    const pages = paginatePaperUnits([column("big", 80), column("small", 10)], { contentHeight: 100, columnCount: 2, headerHeight: 30 });
    expect(pages).toHaveLength(2);
    expect(pages[0].hasHeader).toBe(true);
    expect(pages[0].segments).toHaveLength(0);
    expect(flowIds(pages)).toEqual(["big", "small"]);
    expect(pages[1].hasHeader).toBe(false);
  });

  it("gives a header taller than the page its own page", () => {
    const pages = paginatePaperUnits([column("body", 10)], { contentHeight: 100, columnCount: 1, headerHeight: 120 });
    expect(pages).toHaveLength(2);
    expect(pages[0].hasHeader).toBe(true);
    expect(flowIds(pages)).toEqual(["body"]);
  });

  it("never clips a block taller than a page: it gets an oversized owned page", () => {
    const pages = paginatePaperUnits([column("tall", 250), column("tail", 10)], { contentHeight: 100, columnCount: 2 });
    expect(pages).toHaveLength(2);
    expect(pages[0].oversized).toBe(true);
    expect(flowIds(pages)).toEqual(["tall", "tail"]);
  });

  it("keeps every unit on one page when heights are not measurable yet", () => {
    // jsdom and the first pre-measurement frame report zero heights; nothing may
    // disappear from the preview in that state.
    const pages = paginatePaperUnits([column("a", 0), column("b", 0), full("c", 0)], { contentHeight: 100, columnCount: 2 });
    expect(pages).toHaveLength(1);
    expect(flowIds(pages)).toEqual(["a", "b", "c"]);
    expect(pages[0].hasHeader).toBe(true);
  });

  it("always returns at least one page for an empty chapter", () => {
    const pages = paginatePaperUnits([], { contentHeight: 100, columnCount: 2 });
    expect(pages).toHaveLength(1);
    expect(pages[0].segments).toHaveLength(0);
  });
});
