import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Layout guards.
 *
 * These assert the CSS rules that keep the editor usable on a normal screen. A
 * regression here is invisible to the component tests but makes toolbar buttons
 * and the preview unreachable, so the rules are pinned directly.
 *
 * The geometry itself was measured in a real browser engine across viewports from
 * 668px to 1888px wide: with these rules there is no horizontal overflow and the
 * toolbar's compile button stays inside the viewport at every width. See
 * `scripts/render-layout-probe.ts` and `outputs/ui-smoke/layout/`.
 */
const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

/** Read the last declaration of `property` for `selector`, i.e. the winning one. */
function effectiveDeclaration(selector: string, property: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const blocks = [...css.matchAll(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "g"))].map((m) => m[1]);
  for (const block of blocks.reverse()) {
    const declaration = [...block.matchAll(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, "g"))].pop();
    if (declaration) return declaration[1].trim();
  }
  return null;
}

describe("editor layout guards", () => {
  it("lets the editor column shrink so the toolbar cannot overflow the viewport", () => {
    expect(effectiveDeclaration(".editor-pane", "min-width")).toBe("0");
  });

  it("lets the topbar and toolbar groups wrap instead of pushing buttons out of reach", () => {
    expect(effectiveDeclaration(".topbar-actions", "flex-wrap")).toBe("wrap");
    expect(effectiveDeclaration(".editor-toolbar", "flex-wrap")).toBe("wrap");
    expect(effectiveDeclaration(".toolbar-group", "flex-wrap")).toBe("wrap");
  });

  it("keeps the preview inside the layout at narrow widths", () => {
    const minWidth = effectiveDeclaration(".preview-pane", "min-width");
    expect(minWidth).not.toBeNull();
    expect(Number.parseInt(minWidth ?? "9999", 10)).toBeLessThanOrEqual(320);
  });

  /**
   * Corner markers. These rules were wrong in three separate ways before
   * (a percentage translate that moved each shape by its own size, an offset that
   * pointed outward instead of inward, and a leftover duplicate rule that
   * silently overrode the intended one), so the geometry is pinned here.
   */
  it("anchors every corner marker to its own corner of the frame", () => {
    // The four corners, in DOM order: top-left, top-right, bottom-left, bottom-right.
    expect(effectiveDeclaration('.callout-markers i:nth-child(1)', "top")).not.toBeNull();
    expect(effectiveDeclaration('.callout-markers i:nth-child(1)', "left")).not.toBeNull();
    expect(effectiveDeclaration('.callout-markers i:nth-child(2)', "right")).not.toBeNull();
    expect(effectiveDeclaration('.callout-markers i:nth-child(3)', "bottom")).not.toBeNull();
    expect(effectiveDeclaration('.callout-markers i:nth-child(4)', "bottom")).not.toBeNull();
    expect(effectiveDeclaration('.callout-markers i:nth-child(4)', "right")).not.toBeNull();
  });

  it("never offsets a corner marker by a percentage of its own size", () => {
    // A percentage translate displaces the shape by its own width, which put the
    // squares wholly outside the frame.
    const markerRules = [...css.matchAll(/\.marker-(square|triangle|circle)[^{]*\{([^}]*)\}/g)].map((m) => m[2]);
    expect(markerRules.length).toBeGreaterThan(0);
    for (const rule of markerRules) {
      expect(rule).not.toMatch(/translate\(\s*-?\d+(\.\d+)?%/);
    }
  });

  it("draws triangles with borders so the chamfer cannot be mirrored", () => {
    const base = [...css.matchAll(/\.marker-triangle-filled i[^{]*\{([^}]*)\}/g)].map((m) => m[1]).join(";");
    expect(base).toMatch(/width:\s*0/);
    // The transparent sides are what form the hypotenuse.
    expect(base).toMatch(/border:\s*7px solid transparent/);
    // Each corner colours the two sides that are its legs.
    const legs = [...css.matchAll(/\.marker-triangle-filled i:nth-child\((\d)\)[^{]*\{([^}]*)\}/g)]
      .map((m) => [m[1], m[2]] as const);
    expect(legs.length).toBe(4);
    for (const [, body] of legs) {
      expect(body.match(/border-(top|bottom|left|right)-color/g)?.length).toBe(2);
    }
  });

  it("draws the content preview as separate paper sheets with page numbers", () => {
    // The preview remains one continuous scroll area, but each virtual page is its
    // own white sheet with a gap and a page number (a front-end approximation).
    expect(effectiveDeclaration(".paper-page", "background")).toBe("#fff");
    expect(effectiveDeclaration(".paper-page", "position")).toBe("relative");
    expect(effectiveDeclaration(".paper-page-number", "position")).toBe("absolute");
    expect(effectiveDeclaration(".paper-preview.is-paginated", "background")).toBe("transparent");
    expect(css).toContain(".paper-content.paper-paginated { padding: 0; }");
    expect(css).toContain(".paper-page + .paper-page");
    expect(css).toContain(".paper-measure {");
  });
  it("defines each marker rule exactly once, so no stale rule can override it", () => {
    // A duplicated selector silently wins by source order; that is how the
    // triangle outline lost its inset.
    for (const selector of [
      ".marker-square-filled i", ".marker-square-outline i",
      ".marker-triangle-filled i", ".marker-triangle-outline i",
    ]) {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const matches = [...css.matchAll(new RegExp(`^${escaped}\\s*\\{`, "gm"))];
      expect(matches.length).toBeLessThanOrEqual(1);
    }
  });
});
