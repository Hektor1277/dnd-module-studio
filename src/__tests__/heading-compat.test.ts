import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { headingUnderlineDefaults, inlineColors } from "../model";
import type { Block, Chapter, HeadingBlock } from "../model";
import { migrateProject } from "../storage";
import { fallbackHeadingLevel, safeHeadingLevel, safeHeadingLevelLabel, safeHeadingUnderline } from "../components/headingSafety";

/** Legacy source-positioned imports stored only `headingLevel` (no modern `level`). */
const privateProjectPath = resolve(process.cwd(), "examples/stormwreck-replica/private/reference-project.json");

function headingBlocks(chapters: Chapter[]): HeadingBlock[] {
  return chapters.flatMap((chapter) => chapter.blocks.filter((block): block is HeadingBlock => block.type === "heading"));
}

describe("safe heading level helpers", () => {
  it("coerces legacy, missing and out-of-range levels", () => {
    expect(safeHeadingLevel(0)).toBe(0);
    expect(safeHeadingLevel(3)).toBe(3);
    expect(safeHeadingLevel(2.6)).toBe(3);
    expect(safeHeadingLevel(undefined)).toBe(fallbackHeadingLevel);
    expect(safeHeadingLevel(null)).toBe(fallbackHeadingLevel);
    expect(safeHeadingLevel(Number.NaN)).toBe(fallbackHeadingLevel);
    expect(safeHeadingLevel(-1)).toBe(fallbackHeadingLevel);
    expect(safeHeadingLevel(9)).toBe(fallbackHeadingLevel);
    expect(safeHeadingLevelLabel(undefined)).toBe("款标题");
  });

  it("resolves a complete underline for a legacy block without a level", () => {
    const legacy = { type: "heading", text: "旧版标题", underline: { enabled: true } } as unknown as HeadingBlock;
    const underline = safeHeadingUnderline(legacy);
    expect(typeof underline.enabled).toBe("boolean");
    expect(underline.enabled).toBe(true);
    expect(Number.isFinite(underline.thicknessPt)).toBe(true);
    expect(inlineColors[underline.color]).toBeTruthy();
    expect(["solid", "dashed", "dotted"]).toContain(underline.style);
    // A level-less block falls back to the 款 level defaults.
    expect(underline.style).toBe(headingUnderlineDefaults[fallbackHeadingLevel].style);
  });

  it("keeps valid custom underlines while replacing unknown colours", () => {
    const block = { type: "heading", level: 3, text: "标题", underline: { enabled: true, color: "missing-color", style: "dashed", thicknessPt: 2 } } as unknown as HeadingBlock;
    const underline = safeHeadingUnderline(block);
    expect(underline.color).toBe(inlineColors[headingUnderlineDefaults[3].color].hex ? headingUnderlineDefaults[3].color : "gold");
    expect(underline.style).toBe("dashed");
    expect(underline.thicknessPt).toBe(2);
  });
});

describe("legacy heading migration", () => {
  it("maps headingLevel-only blocks to the modern 0..4 level during migration", () => {
    const migrated = migrateProject({
      id: "legacy-headings",
      title: "旧项目",
      chapters: [{
        id: "legacy-chapter",
        title: "旧章节",
        blocks: [
          { id: "h0", type: "heading", headingLevel: 0, text: "模块标题", sourcePage: 1 },
          { id: "h2", type: "heading", headingLevel: 2, text: "节标题" },
          { id: "h4", type: "heading", headingLevel: 4, text: "款标题", sourceBox: { x: 54, y: 100, width: 200, height: 20, unit: "pt" } },
          { id: "hx", type: "heading", text: "无层级标题" },
          { id: "p1", type: "paragraph", text: "正文" },
        ],
      }],
    });
    const chapter = migrated.chapters.find((entry) => entry.id === "legacy-chapter");
    if (!chapter) throw new Error("legacy chapter missing after migration");
    const headings = headingBlocks([chapter]);
    expect(headings.map((block) => block.level)).toEqual([0, 2, 4, fallbackHeadingLevel]);
    // Source-positioned metadata stays available for the fidelity renderer.
    expect((headings[2] as unknown as { sourceBox?: unknown }).sourceBox).toBeTruthy();
    for (const block of headings) {
      expect(() => safeHeadingUnderline(block)).not.toThrow();
      expect(inlineColors[safeHeadingUnderline(block).color]).toBeTruthy();
    }
    expect(headings.map((block) => block.level).every((level) => level >= 0 && level <= 4)).toBe(true);
  });

  it("keeps a heading block with an explicit undefined level usable", () => {
    const migrated = migrateProject({
      id: "explicit-undefined",
      title: "旧项目",
      chapters: [{ id: "c1", title: "章节", blocks: [{ id: "h", type: "heading", level: undefined, headingLevel: 1, text: "标题" }] }],
    });
    const chapter = migrated.chapters.find((entry) => entry.id === "c1");
    if (!chapter) throw new Error("chapter missing after migration");
    expect(headingBlocks([chapter])[0].level).toBe(1);
  });
});

describe("private reference project headings", () => {
  it.skipIf(!existsSync(privateProjectPath))("normalizes every legacy heading so opening an inspector cannot crash", () => {
    const migrated = migrateProject(JSON.parse(readFileSync(privateProjectPath, "utf8")));
    const headings = headingBlocks(migrated.chapters);
    expect(headings.length).toBeGreaterThan(100);
    for (const block of headings) {
      expect(typeof block.level).toBe("number");
      expect(block.level).toBeGreaterThanOrEqual(0);
      expect(block.level).toBeLessThanOrEqual(4);
      // These are exactly the dereferences HeadingInspector/preview perform.
      const underline = safeHeadingUnderline(block);
      expect(typeof underline.enabled).toBe("boolean");
      expect(inlineColors[underline.color]).toBeTruthy();
      expect(["solid", "dashed", "dotted"]).toContain(underline.style);
    }
    expect(migrated.settings.layoutMode).toBe("source-positioned");
    // Every block type the private fixture carries must still render in preview code paths.
    const blockTypes = new Set(migrated.chapters.flatMap((chapter) => chapter.blocks.map((block: Block) => block.type)));
    for (const type of ["heading", "paragraph", "image", "pageBreak"] as const) expect(blockTypes.has(type)).toBe(true);
  }, 60_000);
});
