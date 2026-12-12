import type { BlockMeasurement, LayoutBlockKind, LayoutDocument, LayoutTemplate, MeasurementMap } from "./types";

/**
 * Deterministic mock heights by block kind, in points.
 *
 * These are deliberately stable rather than realistic: tests, mock plans and
 * backend wiring need a measurement source that does not depend on fonts or a
 * TeX run. Real measurements arrive from the backend's measurement adapter.
 */
export const DEFAULT_MOCK_KIND_HEIGHTS: Readonly<Record<LayoutBlockKind, { columnPt: number; fullPt: number }>> = {
  heading: { columnPt: 22, fullPt: 26 },
  paragraph: { columnPt: 52, fullPt: 76 },
  callout: { columnPt: 64, fullPt: 88 },
  table: { columnPt: 96, fullPt: 120 },
  image: { columnPt: 120, fullPt: 180 },
  statBlock: { columnPt: 210, fullPt: 240 },
  list: { columnPt: 40, fullPt: 48 },
  divider: { columnPt: 12, fullPt: 12 },
  pageBreak: { columnPt: 0, fullPt: 0 },
  toc: { columnPt: 60, fullPt: 80 },
};

/** Overrides for the mock measurement pass. */
export interface MockMeasureOptions {
  /** Multiplier applied to the kind defaults, for longer/shorter test documents. */
  scale?: number;
  /** Per-block overrides in points. */
  byId?: Readonly<Record<string, { columnPt?: number; fullPt?: number }>>;
  /** Per-kind overrides in points. */
  byKind?: Partial<Record<LayoutBlockKind, { columnPt?: number; fullPt?: number }>>;
}

/**
 * Build a deterministic measurement map for a layout document.
 *
 * The template is accepted so backends and mock plans share one call shape; the
 * mock itself does not depend on page size (a real adapter scales with width).
 *
 * @param document Semantic document to measure.
 * @param template Template the document will be composed with (shape compatibility only).
 * @param options Scale and per-kind/per-block overrides.
 * @returns Measurement map keyed by block id, in points.
 */
export function mockMeasure(document: LayoutDocument, template: LayoutTemplate, options: MockMeasureOptions = {}): MeasurementMap {
  void template;
  const scale = options.scale ?? 1;
  const map: Record<string, BlockMeasurement> = {};
  document.sections.forEach((section) => {
    section.blocks.forEach((block) => {
      const kindBase = DEFAULT_MOCK_KIND_HEIGHTS[block.kind];
      const kindOverride = options.byKind?.[block.kind];
      const blockOverride = options.byId?.[block.id];
      const columnPt = blockOverride?.columnPt ?? kindOverride?.columnPt ?? kindBase.columnPt;
      const fullPt = blockOverride?.fullPt ?? kindOverride?.fullPt ?? kindBase.fullPt;
      map[block.id] = {
        blockId: block.id,
        columnHeightPt: Math.max(0, columnPt * scale),
        fullHeightPt: Math.max(0, fullPt * scale),
        splittable: false,
      };
    });
  });
  return map;
}

/** One explicit measurement: a single number means the column height and derives the full width. */
export type StaticMeasurementEntry = number | { columnPt?: number; fullPt?: number };

/**
 * Build an exact measurement map for tests and fixtures.
 *
 * A bare number is used as both widths, which keeps simple fixtures readable.
 *
 * @param entries Heights per block id, in points.
 * @returns Measurement map keyed by block id.
 */
export function staticMeasurements(entries: Readonly<Record<string, StaticMeasurementEntry>>): MeasurementMap {
  const map: Record<string, BlockMeasurement> = {};
  for (const [blockId, entry] of Object.entries(entries)) {
    const columnPt = typeof entry === "number" ? entry : entry.columnPt ?? entry.fullPt ?? 0;
    const fullPt = typeof entry === "number" ? entry : entry.fullPt ?? entry.columnPt ?? 0;
    map[blockId] = { blockId, columnHeightPt: columnPt, fullHeightPt: fullPt, splittable: false };
  }
  return map;
}
