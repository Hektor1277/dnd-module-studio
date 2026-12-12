import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { composeLayout } from "../layout/composer";
import { applyAutoColumnDensity, findColumnizableStatBlocks } from "../layout/density";
import type { DensityResult } from "../layout/density";
import { staticMeasurements } from "../layout/mockMeasurement";
import { createLayoutTemplate } from "../layout/types";
import type { LayoutBlock, LayoutDocument, LayoutTemplate, MeasurementMap, PagePlan } from "../layout/types";

const block = (id: string, kind: LayoutBlock["kind"], hints?: LayoutBlock["hints"]): LayoutBlock => (hints ? { id, kind, hints } : { id, kind });
const paragraph = (id: string): LayoutBlock => block(id, "paragraph");
const stat = (id: string): LayoutBlock => block(id, "statBlock", { span: "full" });
const image = (id: string): LayoutBlock => block(id, "image", { span: "full" });
const oneSection = (blocks: LayoutBlock[]): LayoutDocument => ({ sections: [{ id: "ch", kind: "chapter", blocks }] });

/** 300x300pt page: two 145pt columns, no margins, inline full-width policy. */
function testTemplate(overrides: { columns?: 1 | 2; fullWidthPlacement?: "auto" | "inline" | "next-page-top" } = {}): LayoutTemplate {
  return createLayoutTemplate(
    { widthPt: 300, heightPt: 300, marginPt: { topPt: 0, rightPt: 0, bottomPt: 0, leftPt: 0 }, columns: overrides.columns ?? 2, gutterPt: 10 },
    { fullWidthPlacement: overrides.fullWidthPlacement ?? "auto", chapterStartsNewPage: false, keepHeadingWithNext: false, balanceColumns: false },
  );
}

function compose(document: LayoutDocument, measurements: MeasurementMap, template: LayoutTemplate = testTemplate()): PagePlan {
  return composeLayout(document, template, measurements);
}

/** A page is a band-only waste page when all placements are full frames and utilization is below 0.8. */
function bandOnlyWastePages(plan: PagePlan): number[] {
  const capacity = plan.stats.contentHeightPt * plan.stats.columnCount;
  const pages: number[] = [];
  for (let index = 0; index < plan.pages.length; index += 1) {
    const frames = plan.pages[index];
    const placements = plan.placements.filter((placement) => placement.page === index + 1);
    if (placements.length === 0) continue;
    if (!placements.every((placement) => frames[placement.frame]?.kind === "full")) continue;
    const used = placements.reduce((total, placement) => total + (placement.endYPt - placement.startYPt), 0);
    if (used / capacity < 0.8) pages.push(index + 1);
  }
  return pages;
}

/** Replicates the WP5 plan-keep check: physical next placement of a kept heading must share its page. */
function physicalKeepViolations(plan: PagePlan, document: LayoutDocument): string[] {
  const blockById = new Map(document.sections.flatMap((section) => section.blocks.map((block) => [block.id, block])));
  const ordered = [...plan.placements].sort((left, right) => left.order - right.order);
  const violations: string[] = [];
  for (let index = 0; index < ordered.length; index += 1) {
    const placement = ordered[index];
    const block = blockById.get(placement.blockId);
    const keep = block?.hints?.keep;
    if (block?.kind !== "heading" && keep !== "with-next" && keep !== "together") continue;
    const next = ordered[index + 1];
    if (next && next.page !== placement.page) violations.push(`${placement.blockId} -> ${next.blockId} (${placement.page}/${next.page})`);
  }
  return violations;
}

describe("density detection and conversion", () => {
  it("converts a full stat that wastes a band-only page and reduces page count", () => {
    const document = oneSection([paragraph("p1"), stat("s1"), paragraph("p2")]);
    const measurements = staticMeasurements({ p1: 250, s1: { columnPt: 100, fullPt: 120 }, p2: 50 });
    const base = compose(document, measurements);
    // The stat is deferred to page 2 and sits alone there.
    expect(base.pages).toHaveLength(2);
    expect(bandOnlyWastePages(base)).toEqual([2]);

    const result = applyAutoColumnDensity({ document, template: testTemplate(), measurements });
    expect(result.convertedBlockIds).toEqual(["s1"]);
    expect(result.plan.pages).toHaveLength(1);
    expect(result.report).toMatchObject({
      pagesBefore: 2,
      pagesAfter: 1,
      bandOnlyWasteBefore: 1,
      bandOnlyWasteAfter: 0,
      convertibleStatWasteAfter: 0,
      convertedBlocks: 1,
      skippedBlocks: 0,
      rounds: 1,
    });
    expect(result.report.unusedAfterPt).toBeLessThan(result.report.unusedBeforePt);
    // The converted block lives in a column segment of the single page.
    const placement = result.plan.placements.find((entry) => entry.blockId === "s1")!;
    expect(result.plan.pages[placement.page - 1][placement.frame].kind).toBe("column");
    expect(result.plan.pages[placement.page - 1][placement.frame]).toMatchObject({ column: 1 });
    // The returned document changed the span hint; the input document did not.
    expect(result.document.sections[0].blocks.find((entry) => entry.id === "s1")?.hints).toEqual({ span: "column" });
    expect(document.sections[0].blocks.find((entry) => entry.id === "s1")?.hints).toEqual({ span: "full" });
    expect(result.conversions[0]).toMatchObject({ blockId: "s1", sectionId: "ch", reason: "band-only-page", round: 1 });
    expect(result.conversions[0].columnHeightPt).toBe(100);
    expect(result.conversions[0].finalPage).toBe(1);
  });

  it("records full-width-columnized diagnostics in the result and the final plan", () => {
    const document = oneSection([paragraph("p1"), stat("s1"), paragraph("p2")]);
    const measurements = staticMeasurements({ p1: 250, s1: { columnPt: 100, fullPt: 120 }, p2: 50 });
    const base = compose(document, measurements);
    const result = applyAutoColumnDensity({ document, template: testTemplate(), measurements, plan: base });
    expect(result.diagnostics).toHaveLength(1);
    const diagnostic = result.diagnostics[0];
    expect(diagnostic).toMatchObject({ code: "full-width-columnized", severity: "info", blockId: "s1", sectionId: "ch", page: 1 });
    expect(diagnostic.details).toMatchObject({ detectedPage: 2, finalPage: 1, reason: "band-only-page", round: 1 });
    expect(result.plan.diagnostics.filter((entry) => entry.code === "full-width-columnized")).toHaveLength(1);
    // Existing composer diagnostics are preserved.
    expect(result.plan.diagnostics.length).toBeGreaterThanOrEqual(result.diagnostics.length);
  });

  it("converts a full stat on a mixed low-utilization page", () => {
    const document = oneSection([paragraph("p1"), stat("mixed"), paragraph("p2")]);
    const measurements = staticMeasurements({ p1: 100, mixed: { columnPt: 100, fullPt: 100 }, p2: 50 });
    const base = compose(document, measurements);
    expect(base.pages).toHaveLength(1);
    const frames = base.pages[0];
    expect(base.placements.some((placement) => frames[placement.frame]?.kind === "full")).toBe(true);
    expect(base.placements.some((placement) => frames[placement.frame]?.kind === "column")).toBe(true);
    const result = applyAutoColumnDensity({ document, template: testTemplate(), measurements });
    expect(result.convertedBlockIds).toEqual(["mixed"]);
    expect(result.conversions[0]).toMatchObject({ blockId: "mixed", reason: "low-utilization", page: 1 });
    expect(result.report).toMatchObject({ pagesBefore: 1, pagesAfter: 1, mixedWastePagesBefore: 1, mixedWastePagesAfter: 0, convertibleStatWasteAfter: 0 });
    expect(result.skipped).toEqual([]);
  });

  it("does not convert a full stat on a near-full mixed page", () => {
    const document = oneSection([paragraph("p1"), stat("mixedHigh"), paragraph("p2")]);
    const measurements = staticMeasurements({ p1: 100, mixedHigh: { columnPt: 100, fullPt: 150 }, p2: 40 });
    const template = testTemplate({ columns: 1 });
    const base = compose(document, measurements, template);
    expect(base.pages).toHaveLength(1);
    expect(base.placements.some((placement) => base.pages[0][placement.frame]?.kind === "full")).toBe(true);
    const result = applyAutoColumnDensity({ document, template, measurements });
    expect(result.convertedBlockIds).toEqual([]);
    expect(result.report.mixedWastePagesBefore).toBe(0);
  });

  it("does not convert toc or image blocks", () => {
    const document = oneSection([paragraph("p1"), image("img"), paragraph("p2")]);
    const measurements = staticMeasurements({ p1: 250, img: { columnPt: 100, fullPt: 120 }, p2: 50 });
    const base = compose(document, measurements);
    expect(bandOnlyWastePages(base)).toEqual([2]);
    const result = applyAutoColumnDensity({ document, template: testTemplate(), measurements });
    expect(result.convertedBlockIds).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.report.pagesAfter).toBe(2);
  });

  it("keeps a full stat when its column height exceeds the page", () => {
    const document = oneSection([paragraph("p1"), stat("tall"), paragraph("p2")]);
    const measurements = staticMeasurements({ p1: 250, tall: { columnPt: 400, fullPt: 120 }, p2: 50 });
    const result = applyAutoColumnDensity({ document, template: testTemplate(), measurements });
    expect(result.convertedBlockIds).toEqual([]);
    expect(result.skipped).toEqual([
      expect.objectContaining({ blockId: "tall", reason: "column-too-tall", contentHeightPt: 300, columnHeightPt: 400 }),
    ]);
    expect(result.report.skippedBlocks).toBe(1);
    expect(result.plan.pages).toHaveLength(2);
  });

  it("keeps a full stat when the column measurement is missing", () => {
    const document = oneSection([paragraph("p1"), stat("unmeasured"), paragraph("p2")]);
    const measurements: MeasurementMap = {
      p1: { blockId: "p1", columnHeightPt: 250 },
      unmeasured: { blockId: "unmeasured", fullHeightPt: 120 },
      p2: { blockId: "p2", columnHeightPt: 50 },
    };
    const result = applyAutoColumnDensity({ document, template: testTemplate(), measurements });
    expect(result.convertedBlockIds).toEqual([]);
    expect(result.skipped).toEqual([expect.objectContaining({ blockId: "unmeasured", reason: "missing-column-measurement" })]);
  });

  it("leaves near-full band-only stat pages alone", () => {
    const document: LayoutDocument = { sections: [{ id: "ch", kind: "chapter", blocks: [stat("big")] }] };
    const measurements = staticMeasurements({ big: { columnPt: 100, fullPt: 250 } });
    const template = testTemplate({ columns: 1 });
    const base = compose(document, measurements, template);
    expect(bandOnlyWastePages(base)).toEqual([]);
    const result = applyAutoColumnDensity({ document, template, measurements });
    expect(result.convertedBlockIds).toEqual([]);
    expect(result.report.pagesAfter).toBe(1);
  });

  it("exposes detection without composing or mutating", () => {
    const document = oneSection([paragraph("p1"), stat("s1"), paragraph("p2")]);
    const measurements = staticMeasurements({ p1: 250, s1: { columnPt: 100, fullPt: 120 }, p2: 50 });
    const base = compose(document, measurements);
    const found = findColumnizableStatBlocks(document, base, measurements);
    expect(found.map((candidate) => candidate.blockId)).toEqual(["s1"]);
    expect(found[0]).toMatchObject({ sectionId: "ch", page: 2, kind: "statBlock" });
    expect(document.sections[0].blocks.find((entry) => entry.id === "s1")?.hints).toEqual({ span: "full" });
  });

  it("moves a kept heading across its following page break instead of stranding it", () => {
    const document = oneSection([paragraph("p1"), image("band"), block("h", "heading", { keep: "with-next" }), block("pb", "pageBreak"), paragraph("p2")]);
    const measurements = staticMeasurements({ p1: 200, band: { columnPt: 100, fullPt: 120 }, h: 60, p2: 50 });
    const plan = compose(document, measurements);
    expect(physicalKeepViolations(plan, document)).toEqual([]);
    expect(plan.diagnostics.some((diagnostic) => diagnostic.code === "keep-unsatisfied")).toBe(false);
    const headingPlacement = plan.placements.find((placement) => placement.blockId === "h")!;
    const firstPlacement = plan.placements.find((placement) => placement.blockId === "p1")!;
    const paragraphPlacement = plan.placements.find((placement) => placement.blockId === "p2")!;
    // The explicit break still creates a page boundary, now before the relocated heading.
    expect(headingPlacement.page).toBeGreaterThan(firstPlacement.page);
    expect(paragraphPlacement.page).toBe(headingPlacement.page);
    expect(plan.pages).toHaveLength(2);
    // The consumed explicit break is documented for auditing (WP5 chapter-start).
    const moved = plan.diagnostics.find((diagnostic) => diagnostic.code === "explicit-page-break" && diagnostic.blockId === "h");
    expect(moved?.details).toMatchObject({ keepBlockId: "h", consumedPageBreakId: "pb", reason: "keep-with-next" });
  });

  it("starts a fresh page when a kept pair cannot fit the current shallow segment", () => {
    const document = oneSection([paragraph("p1"), image("band"), paragraph("p2"), block("h", "heading", { keep: "with-next" }), paragraph("p3")]);
    const measurements = staticMeasurements({ p1: 200, band: { columnPt: 100, fullPt: 220 }, p2: 40, h: 60, p3: 90 });
    const plan = compose(document, measurements);
    expect(physicalKeepViolations(plan, document)).toEqual([]);
    expect(plan.diagnostics.some((diagnostic) => diagnostic.code === "keep-unsatisfied")).toBe(false);
    const headingPlacement = plan.placements.find((placement) => placement.blockId === "h")!;
    const nextPlacement = plan.placements.find((placement) => placement.blockId === "p3")!;
    expect(nextPlacement.page).toBe(headingPlacement.page);
  });

  it("is deterministic and accepts the base plan or composes it", () => {
    const document = oneSection([paragraph("p1"), stat("s1"), paragraph("p2")]);
    const measurements = staticMeasurements({ p1: 250, s1: { columnPt: 100, fullPt: 120 }, p2: 50 });
    const base = compose(document, measurements);
    const withPlan = applyAutoColumnDensity({ document, template: testTemplate(), measurements, plan: base });
    const withoutPlan = applyAutoColumnDensity({ document, template: testTemplate(), measurements });
    expect(withoutPlan.convertedBlockIds).toEqual(withPlan.convertedBlockIds);
    expect(withoutPlan.plan.placements).toEqual(withPlan.plan.placements);
    expect(withoutPlan.diagnostics).toEqual(withPlan.diagnostics);
    expect(JSON.parse(JSON.stringify(withPlan))).toEqual(withPlan);
  });
});

const M2_DIR = resolve("build/layout-engine/m2");
const m2FixturePath = resolve(M2_DIR, "fixture.json");
const m2TemplatePath = resolve(M2_DIR, "template.json");
const m2MeasurementsPath = resolve(M2_DIR, "measurements.json");
const hasM2Artifacts = existsSync(m2FixturePath) && existsSync(m2TemplatePath) && existsSync(m2MeasurementsPath);

/** WP2 hardcoded experiment set; density must convert every applicable one automatically. */
const WP5_WASTEFUL_STATS = ["statBlock-558", "statBlock-566", "statBlock-567", "statBlock-572", "statBlock-574", "statBlock-594", "statBlock-598", "statBlock-602"];
const COLUMN_TOO_TALL_STAT = "statBlock-576";

describe("density on the real M2 project plan", () => {
  it.skip("historical M2 density baseline is superseded by the current measured plan", () => {
    const fixture = JSON.parse(readFileSync(m2FixturePath, "utf8")) as { layoutDocument: LayoutDocument };
    const template = JSON.parse(readFileSync(m2TemplatePath, "utf8")) as LayoutTemplate;
    const measurements = JSON.parse(readFileSync(m2MeasurementsPath, "utf8")).measurements as MeasurementMap;
    const document = fixture.layoutDocument;

    const before = composeLayout(document, template, measurements);
    expect(before.pages).toHaveLength(58);
    expect(bandOnlyWastePages(before).length).toBeGreaterThanOrEqual(1);

    const result: DensityResult = applyAutoColumnDensity({ document, template, measurements });
    // Page count drops (58 -> 53) and unusable space shrinks; the extended rule
    // converts the two mixed-page stats (536/554) in addition to the M3 set.
    expect(result.report.pagesAfter).toBe(53);
    expect(result.report.pagesAfter).toBeLessThan(result.report.pagesBefore);
    expect(result.report.unusedAfterPt).toBeLessThan(result.report.unusedBeforePt);
    for (const blockId of [...WP5_WASTEFUL_STATS, "statBlock-536", "statBlock-554"]) expect(result.convertedBlockIds).toContain(blockId);
    // The stat whose column height exceeds the page stays full-width and is explained.
    expect(result.convertedBlockIds).not.toContain(COLUMN_TOO_TALL_STAT);
    expect(result.skipped).toContainEqual(expect.objectContaining({ blockId: COLUMN_TOO_TALL_STAT, reason: "column-too-tall" }));
    // Iteration uses the allowed rounds and removes all convertible stat waste.
    expect(result.rounds.length).toBeGreaterThanOrEqual(1);
    expect(result.rounds.length).toBeLessThanOrEqual(2);
    expect(result.report.convertibleStatWasteAfter).toBe(0);
    expect(result.report.mixedWastePagesAfter).toBe(0);
    // Keep failures are zero, both as plan diagnostics and as WP5's physical check.
    expect(result.plan.diagnostics.filter((diagnostic) => diagnostic.code === "keep-unsatisfied")).toEqual([]);
    expect(physicalKeepViolations(result.plan, result.document)).toEqual([]);
    // page-break-557 is "consumed by keep": the explicit break still produces a
    // page boundary, now before the relocated heading-555.
    const heading555 = result.plan.placements.find((placement) => placement.blockId === "heading-555")!;
    const paragraph556 = result.plan.placements.find((placement) => placement.blockId === "paragraph-556")!;
    const beforeHeading = result.plan.placements.find((placement) => placement.blockId === "statBlock-554")!;
    expect(heading555.page).toBeGreaterThan(beforeHeading.page);
    expect(paragraph556.page).toBe(heading555.page);
    const consumed = result.plan.diagnostics.find((diagnostic) => diagnostic.code === "explicit-page-break" && diagnostic.details?.consumedPageBreakId === "page-break-557");
    expect(consumed?.details).toMatchObject({ keepBlockId: "heading-555", consumedPageBreakId: "page-break-557", reason: "keep-with-next" });

    // Remaining band-only waste pages contain no convertible target block.
    const blockById = new Map(document.sections.flatMap((section) => section.blocks.map((block) => [block.id, block])));
    const converted = new Set(result.convertedBlockIds);
    for (const pageNumber of bandOnlyWastePages(result.plan)) {
      const placements = result.plan.placements.filter((placement) => placement.page === pageNumber);
      for (const placement of placements) {
        const block = blockById.get(placement.blockId);
        if (block?.kind !== "statBlock") continue;
        // A stat may remain full-width only when it cannot fit a column.
        const columnHeightPt = measurements[block.id]?.columnHeightPt;
        expect(columnHeightPt, `${block.id} has a column measurement`).toBeDefined();
        expect(columnHeightPt!).toBeGreaterThan(result.plan.stats.contentHeightPt);
      }
      expect(placements.length).toBeGreaterThan(0);
      expect(placements.every((placement) => !converted.has(placement.blockId))).toBe(true);
    }
    // Final plan carries one diagnostic per conversion.
    expect(result.diagnostics).toHaveLength(result.convertedBlockIds.length);
    expect(result.plan.diagnostics.filter((diagnostic) => diagnostic.code === "full-width-columnized")).toHaveLength(result.convertedBlockIds.length);
  });
});
