import { describe, expect, it } from "vitest";
import {
  applyInlineFormatting, blockIndentMm, blockRichFieldPaths, canDeleteChapter, canMoveChapter, chapterHeadingTitle, chapterKind,
  chapterTocEntryTitle, createAppendixChapter, createBlankProject, createBodyChapter, createChapterTemplate, createFrontMatterChapter,
  createImageBlock, defaultProjectMetadata, duplicateChapter, ensureRequiredMetadata, headingUnderlineDefaults, headingUnderlineRuleGapPt, insertChapterInKindOrder,
  migrateHeadingLevelScheme, moveChapter, normalizeChapters, normalizeRuns, plainToRuns, pruneRichFields, resolveHeadingUnderline,
  richFieldPlain, richFieldRuns, runsAfterTextEdit, runsArePlain, runsToPlain, sampleImageAsset, setRichField, setRichFieldPlain,
  setRichFieldRuns, starterProject, withBlockIndent, withLayoutHints, resolveLayoutHints, withSampleImageAsset,
} from "../model";
import type { Block, HeadingBlock } from "../model";
import { validateProject } from "../validation";

/** Add the mandatory “序” to a fixture that predates it, as migration does. */
function withFrontMatter<T extends { chapters: ReturnType<typeof createFrontMatterChapter>[] }>(project: T): T {
  return { ...project, chapters: normalizeChapters(project.chapters) };
}

describe("chapter ordering", () => {
  it("moves both ways without mutating history or changing chapter contents", () => {
    const chapters = structuredClone(starterProject.chapters);
    const snapshot = structuredClone(chapters);
    const moved = moveChapter(chapters, chapters[0].id, 1);
    expect(moved.map(chapter => chapter.id)).toEqual([...chapters].reverse().map(chapter => chapter.id));
    expect(moved[1]).toBe(chapters[0]);
    expect(chapters).toEqual(snapshot);
    expect(moveChapter(moved, chapters[0].id, -1)).toEqual(chapters);
  });

  it("ignores boundaries, missing chapters, and empty projects", () => {
    const chapters = starterProject.chapters;
    expect(moveChapter(chapters, chapters[0].id, -1)).toBe(chapters);
    expect(moveChapter(chapters, chapters.at(-1)!.id, 1)).toBe(chapters);
    expect(moveChapter(chapters, "missing", 1)).toBe(chapters);
    const empty: typeof chapters = [];
    expect(moveChapter(empty, "missing", -1)).toBe(empty);
    const single = [chapters[0]];
    expect(moveChapter(single, single[0].id, 1)).toBe(single);
  });
});

describe("chapter duplication", () => {
  it("copies content while generating unique chapter and block ids", () => {
    const original = starterProject.chapters[0];
    const copy = duplicateChapter(original);

    expect(copy.id).not.toBe(original.id);
    expect(copy.title).toBe(`${original.title}（副本）`);
    expect(copy.blocks).toHaveLength(original.blocks.length);
    expect(copy.blocks.map((block) => block.id)).not.toEqual(original.blocks.map((block) => block.id));
    expect(copy.blocks.map((block) => block.type)).toEqual(original.blocks.map((block) => block.type));
    expect(copy.blocks[0]).not.toBe(original.blocks[0]);
    const ids = [original.id, copy.id, ...original.blocks.map(block => block.id), ...copy.blocks.map(block => block.id)];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps nested content independent and preserves shared image references", () => {
    const project = withFrontMatter(structuredClone(starterProject));
    const original = project.chapters[1];
    original.english = "Tide Beneath the Lighthouse";
    project.assets.push({ id: "art", name: "art.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" });
    original.openingImageAssetId = "art";
    original.blocks.push(createImageBlock("art", "场景插画"));
    const snapshot = structuredClone(original);
    const copy = duplicateChapter(original);
    project.chapters.push(copy);
    expect(validateProject(project)).toEqual([]);
    expect(copy.openingImageAssetId).toBe("art");
    expect(copy.english).toBe(original.english);
    expect(copy.blocks.at(-1)).toMatchObject({ type: "image", assetId: "art" });
    const table = copy.blocks.find(block => block.type === "table");
    if (!table || table.type !== "table") throw new Error("Missing table fixture");
    table.rows[0][0] = "副本中的新线索";
    table.headers[0] = "副本表头";
    expect(original).toEqual(snapshot);
  });

  it("supports copying an empty chapter", () => {
    const copy = duplicateChapter({ id: "empty", title: "空章节", blocks: [] });
    expect(copy.blocks).toEqual([]);
    expect(copy.id).not.toBe("empty");  });

  it("uses and copies a short table-of-contents label", () => {
    const chapter = { ...starterProject.chapters[0], tocTitle: "灯塔潮声" };
    expect(chapterTocEntryTitle([chapter], chapter)).toBe("灯塔潮声");
    expect(chapterTocEntryTitle([chapter], chapter, true)).toBe("灯塔潮声");
    expect(duplicateChapter(chapter).tocTitle).toBe("灯塔潮声（副本）");
  });
});

describe("chapter protection flags", () => {
  it("keeps the 序 template unlocked and unprotected", () => {
    const frontMatter = createFrontMatterChapter();
    expect(frontMatter.locked).toBeUndefined();
    expect(frontMatter.deleteProtected).toBeUndefined();
  });

  it("reports which chapters may be deleted", () => {
    const preface = createFrontMatterChapter();
    const body = createBodyChapter([]);
    const appendix = createAppendixChapter([]);
    // The 序 is always undeletable; other chapters are deletable unless protected.
    expect(canDeleteChapter(preface)).toBe(false);
    expect(canDeleteChapter(body)).toBe(true);
    expect(canDeleteChapter({ ...body, deleteProtected: true })).toBe(false);
    expect(canDeleteChapter(appendix)).toBe(true);
  });

  it("clears lock and deletion protection on a duplicate", () => {
    const source = { ...createBodyChapter([]), locked: true, deleteProtected: true };
    const copy = duplicateChapter(source);
    expect(copy.locked).toBeUndefined();
    expect(copy.deleteProtected).toBeUndefined();
  });

  it("preserves protection flags while normalizing chapters", () => {
    const frontMatter = createFrontMatterChapter();
    const body = { ...createBodyChapter([frontMatter]), locked: true, deleteProtected: true };
    const normalized = normalizeChapters([frontMatter, body]);
    expect(normalized[1].locked).toBe(true);
    expect(normalized[1].deleteProtected).toBe(true);
  });
});

describe("chapter kinds and visible titles", () => {
  it("treats legacy chapters without a kind as body chapters", () => {
    expect(chapterKind(starterProject.chapters[0])).toBe("chapter");
    expect(chapterKind({ kind: "frontMatter" })).toBe("frontMatter");
    expect(chapterKind({ kind: "appendix" })).toBe("appendix");
  });

  it("shows authored titles verbatim with no ordinal or kind prefix", () => {
    const frontMatter = createFrontMatterChapter();
    const first = { ...createBodyChapter([]), title: "第一章：标题与正文基线" };
    const appendix = { ...createAppendixChapter([]), title: "附录：常用术语", tocTitle: "术语表" };
    const chapters = [frontMatter, first, appendix];

    // The legacy `numbered` flag is accepted but must not add "1. ".
    expect(chapterHeadingTitle(chapters, frontMatter, true)).toBe("序");
    expect(chapterHeadingTitle(chapters, first, false)).toBe("第一章：标题与正文基线");
    expect(chapterHeadingTitle(chapters, first, true)).toBe("第一章：标题与正文基线");
    // Appendices keep the authored title; no automatic "附录A：" prefix is added.
    expect(chapterHeadingTitle(chapters, appendix, true)).toBe("附录：常用术语");
    // The contents label prefers the short tocTitle, still verbatim.
    expect(chapterTocEntryTitle(chapters, first, true)).toBe("第一章：标题与正文基线");
    expect(chapterTocEntryTitle(chapters, appendix, true)).toBe("术语表");
    // A tocTitle is optional; without it the authored title is used.
    expect(chapterTocEntryTitle(chapters, { ...first, tocTitle: undefined })).toBe("第一章：标题与正文基线");
  });
});

describe("chapter templates", () => {
  it("builds a complete 序 template with four level-one sections, level-three subsections and a final contents block", () => {
    const frontMatter = createFrontMatterChapter();
    expect(frontMatter.kind).toBe("frontMatter");
    expect(frontMatter.title).toBe("序");
    expect(frontMatter.blocks.at(-1)?.type).toBe("toc");
    expect(frontMatter.blocks.filter((block) => block.type === "toc")).toHaveLength(1);
    const headings = frontMatter.blocks.filter((block): block is HeadingBlock => block.type === "heading");
    expect(headings.filter((block) => block.type === "heading" && block.level === 1).map((block) => block.text)).toEqual(["概述", "开始", "世界观", "冒险背景"]);
    // Every level-one heading is followed by at least one level-three heading and explanation paragraph.
    for (const top of ["概述", "开始", "世界观", "冒险背景"]) {
      const start = headings.findIndex((block) => block.type === "heading" && block.text === top && block.level === 1);
      const nextTop = headings.findIndex((block, index) => index > start && block.type === "heading" && block.level === 1);
      const section = frontMatter.blocks.slice(start, nextTop < 0 ? frontMatter.blocks.length : nextTop);
      expect(section.some((block) => block.type === "heading" && block.level === 3)).toBe(true);
      expect(section.some((block) => block.type === "paragraph" && block.text.trim().length > 20)).toBe(true);
    }
    // The template explains what to write; it never pre-fills a story.
    const paragraphs = frontMatter.blocks.filter((block) => block.type === "paragraph");
    expect(paragraphs.length).toBeGreaterThanOrEqual(8);
    expect(paragraphs.every((block) => block.type === "paragraph" && block.text.startsWith("这里填写"))).toBe(true);
    expect(paragraphs.every((block) => block.type === "paragraph" && !/守潮人|潮痕湾|灰烬/.test(block.text))).toBe(true);
  });

  it("builds a one-page body chapter sample with 节/条/款 headings and a balanced component mix", () => {
    const body = createBodyChapter([], [sampleImageAsset]);
    const headings = body.blocks.filter((block): block is HeadingBlock => block.type === "heading");
    const sections = headings.filter((block) => block.type === "heading" && block.level === 2);
    const subsections = headings.filter((block) => block.type === "heading" && block.level === 3);
    const details = headings.filter((block) => block.type === "heading" && block.level === 4);
    expect(body.kind).toBe("chapter");
    expect(body.title).toBe("未命名章节");
    // The rich scheme reserves level 1 for a chapter title, so a body chapter
    // template starts at 节 (level 2): two 节, two 条 and two 款 headings.
    expect(sections).toHaveLength(2);
    expect(subsections).toHaveLength(2);
    expect(details).toHaveLength(2);
    // Each 节 heading owns exactly one 条 heading.
    for (const section of sections) {
      const index = body.blocks.indexOf(section);
      const next = body.blocks.slice(index + 1).find((block) => block.type === "heading" && block.level === 2);
      const segment = body.blocks.slice(index, next ? body.blocks.indexOf(next) : body.blocks.length);
      expect(segment.filter((block) => block.type === "heading" && block.level === 3)).toHaveLength(1);
    }
    // The first 条 heading is followed by the two 款 headings.
    const firstSubsection = body.blocks.findIndex((block) => block.type === "heading" && block.level === 3);
    const secondSection = body.blocks.findIndex((block, index) => index > firstSubsection && block.type === "heading" && block.level === 2);
    expect(body.blocks.slice(firstSubsection, secondSection).filter((block) => block.type === "heading" && block.level === 4)).toHaveLength(2);
    // Paragraphs, a callout, a table and an image example are all present.
    expect(body.blocks.some((block) => block.type === "paragraph")).toBe(true);
    expect(body.blocks.some((block) => block.type === "callout")).toBe(true);
    expect(body.blocks.some((block) => block.type === "table")).toBe(true);
    expect(body.blocks.find((block) => block.type === "image")).toMatchObject({ type: "image", assetId: sampleImageAsset.id });
    expect(body.blocks.length).toBeLessThanOrEqual(14);
  });

  it("builds a complete appendix with a filled creature stat block and a filled magic-item table", () => {
    const appendix = createAppendixChapter([]);
    expect(appendix.kind).toBe("appendix");
    const stat = appendix.blocks.find((block) => block.type === "statBlock");
    if (!stat || stat.type !== "statBlock") throw new Error("Missing stat block fixture");
    expect(stat.name.trim().length).toBeGreaterThan(0);
    expect(stat.creatureType?.trim().length).toBeGreaterThan(0);
    expect(stat.lines.length).toBeGreaterThanOrEqual(6);
    expect(stat.lines.every((line) => line.label.trim() && line.value.trim())).toBe(true);
    expect(stat.abilities).toHaveLength(6);
    expect(stat.abilities?.every((ability) => ability.label.trim() && ability.value.trim())).toBe(true);
    expect(new Set(stat.actions.map((action) => action.kind))).toEqual(new Set(["trait", "action", "reaction", "legendary"]));
    expect(stat.actions.every((action) => action.name.trim() && action.text.trim())).toBe(true);
    const table = appendix.blocks.find((block) => block.type === "table");
    if (!table || table.type !== "table") throw new Error("Missing table fixture");
    expect(table.caption?.trim()).toBeTruthy();
    expect(table.headers).toHaveLength(4);
    expect(table.rows.length).toBeGreaterThanOrEqual(3);
    for (const row of table.rows) {
      expect(row).toHaveLength(table.headers.length);
      expect(row.every((cell) => cell.trim())).toBe(true);
    }
  });

  it("builds a valid project from the front matter, body and appendix templates", () => {
    const frontMatter = createFrontMatterChapter();
    const body = createBodyChapter([frontMatter], [sampleImageAsset]);
    const appendix = createAppendixChapter([frontMatter, body]);
    const project = { ...withFrontMatter(structuredClone(starterProject)), chapters: [frontMatter, body, appendix], assets: [sampleImageAsset] };
    expect(validateProject(project)).toEqual([]);
    expect(createChapterTemplate("chapter", project.chapters, project.assets).blocks.some((block) => block.type === "image")).toBe(true);
  });

  it("creates a blank project with exactly one 序 and one deletable body chapter", () => {
    const project = createBlankProject();
    expect(project.chapters.map((chapter) => chapterKind(chapter))).toEqual(["frontMatter", "chapter"]);
    expect(project.chapters[0].title).toBe("序");
    expect(project.chapters[0].blocks.at(-1)?.type).toBe("toc");
    expect(project.chapters[1].blocks.some((block) => block.type === "image")).toBe(true);
    expect(project.assets).toContainEqual(sampleImageAsset);
    expect(validateProject(project)).toEqual([]);
    expect(project.title).toBe(defaultProjectMetadata.title);
    expect(project.subtitle).toBe(defaultProjectMetadata.subtitle);
    expect(project.author).toBe(defaultProjectMetadata.author);
    expect(project.version).toBe(defaultProjectMetadata.version);
  });

  it("keeps exactly one automatic contents block when duplicating the 序 fixture", () => {
    const copy = duplicateChapter(createFrontMatterChapter());
    expect(copy.kind).toBe("frontMatter");
    expect(copy.blocks.filter((block) => block.type === "toc")).toHaveLength(1);
  });
});

describe("chapter normalization and migration helpers", () => {
  it("adds a default 序 as the first chapter of a legacy project", () => {
    const normalized = normalizeChapters(structuredClone(starterProject.chapters));
    expect(normalized.map((chapter) => chapterKind(chapter))).toEqual(["frontMatter", "chapter", "chapter"]);
    expect(normalized[0].title).toBe("序");
    expect(normalized[0].blocks.at(-1)?.type).toBe("toc");
    // The original body chapters keep their identity and order.
    expect(normalized.slice(1).map((chapter) => chapter.id)).toEqual(starterProject.chapters.map((chapter) => chapter.id));
    expect(normalizeChapters(normalized)).toEqual(normalized);
  });

  it("repairs the contents block and demotes duplicate front matter chapters", () => {
    const first = createFrontMatterChapter();
    const second = createFrontMatterChapter();
    const body = createBodyChapter([]);
    const repaired = normalizeChapters([body, first, second]);
    expect(repaired.map((chapter) => chapterKind(chapter))).toEqual(["frontMatter", "chapter", "chapter"]);
    expect(repaired[0].id).toBe(first.id);
    expect(repaired[1].blocks.some((block) => block.type === "toc")).toBe(false);
    expect(repaired[0].blocks.at(-1)?.type).toBe("toc");
  });

  it("fills blank required metadata with neutral defaults", () => {
    const project = ensureRequiredMetadata({ ...createBlankProject(), title: " ", subtitle: "", author: undefined, version: "  " });
    expect(project.title).toBe(defaultProjectMetadata.title);
    expect(project.subtitle).toBe(defaultProjectMetadata.subtitle);
    expect(project.author).toBe(defaultProjectMetadata.author);
    expect(project.version).toBe(defaultProjectMetadata.version);
  });

  it("returns image assets unchanged and adds the sample illustration only when needed", () => {
    const existing = { id: "art", name: "art.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" };
    expect(withSampleImageAsset([existing])).toEqual([existing]);
    expect(withSampleImageAsset([])).toContainEqual(sampleImageAsset);
  });
});

describe("chapter ordering constraints", () => {
  it("moves chapters only within their own kind group", () => {
    const frontMatter = createFrontMatterChapter();
    const first = createBodyChapter([frontMatter]);
    const second = createBodyChapter([frontMatter, first]);
    const appendix = createAppendixChapter([frontMatter, first, second]);
    const chapters = [frontMatter, first, second, appendix];
    expect(canMoveChapter(chapters, frontMatter.id, 1)).toBe(false);
    expect(canMoveChapter(chapters, first.id, -1)).toBe(false);
    expect(canMoveChapter(chapters, first.id, 1)).toBe(true);
    expect(canMoveChapter(chapters, second.id, 1)).toBe(false);
    expect(canMoveChapter(chapters, appendix.id, -1)).toBe(false);
    expect(moveChapter(chapters, frontMatter.id, 1)).toBe(chapters);
    expect(moveChapter(chapters, second.id, 1)).toBe(chapters);
    expect(moveChapter(chapters, first.id, 1).map((chapter) => chapter.id)).toEqual([frontMatter.id, second.id, first.id, appendix.id]);
  });

  it("inserts each new chapter where its kind belongs", () => {
    const frontMatter = createFrontMatterChapter();
    const body = createBodyChapter([]);
    const appendix = createAppendixChapter([]);
    const withFrontMatter = insertChapterInKindOrder([body], frontMatter);
    expect(withFrontMatter.map((chapter) => chapterKind(chapter))).toEqual(["frontMatter", "chapter"]);
    const withAppendix = insertChapterInKindOrder(withFrontMatter, appendix);
    expect(withAppendix.map((chapter) => chapterKind(chapter))).toEqual(["frontMatter", "chapter", "appendix"]);
    const secondBody = createBodyChapter(withAppendix);
    expect(insertChapterInKindOrder(withAppendix, secondBody).map((chapter) => chapterKind(chapter))).toEqual(["frontMatter", "chapter", "chapter", "appendix"]);
  });
});

describe("inline rich text runs", () => {
  it("round-trips plain text and normalizes adjacent runs", () => {
    expect(plainToRuns("")).toEqual([]);
    expect(runsToPlain(plainToRuns("潮声"))).toBe("潮声");
    expect(normalizeRuns([{ text: "A", marks: ["italic", "bold"] }, { text: "B", marks: ["bold", "italic"] }, { text: "C" }]))
      .toEqual([{ text: "AB", marks: ["bold", "italic"] }, { text: "C" }]);
    expect(runsArePlain(plainToRuns("纯文本"))).toBe(true);
    expect(runsArePlain([{ text: "粗", marks: ["bold"] }])).toBe(false);
    expect(runsArePlain([{ text: "默认", size: "md" }])).toBe(true);
  });

  it("toggles marks and sets colour/size over a selection", () => {
    const runs = plainToRuns("灯塔下的潮声");
    const bold = applyInlineFormatting(runs, 0, 2, { mark: "bold" });
    expect(runsToPlain(bold)).toBe("灯塔下的潮声");
    expect(bold).toEqual([{ text: "灯塔", marks: ["bold"] }, { text: "下的潮声" }]);
    // Toggling the same mark removes it again.
    expect(applyInlineFormatting(bold, 0, 2, { mark: "bold" })).toEqual(runs);
    const colored = applyInlineFormatting(bold, 2, 4, { color: "wine" });
    expect(colored).toEqual([{ text: "灯塔", marks: ["bold"] }, { text: "下的", color: "wine" }, { text: "潮声" }]);
    const sized = applyInlineFormatting(colored, 0, 5, { size: "lg" });
    // Marks survive a later size change, and clearing colour/size removes the overrides.
    expect(sized[0].marks).toEqual(["bold"]);
    const cleared = applyInlineFormatting(sized, 0, 5, { size: "md", color: null });
    expect(cleared.every((run) => !run.color && !run.size)).toBe(true);
  });

  it("keeps formatting around an edit and inherits style at the insertion point", () => {
    const runs: ReturnType<typeof plainToRuns> = [{ text: "潮声", marks: ["bold"] }, { text: "与灯塔" }];
    const inserted = runsAfterTextEdit(runs, "潮声与灯塔", "潮声与旧灯塔");
    expect(runsToPlain(inserted.runs)).toBe("潮声与旧灯塔");
    expect(inserted.insertedStart).toBe(3);
    expect(inserted.insertedEnd).toBe(4);
    expect(inserted.runs[0]).toMatchObject({ text: "潮声", marks: ["bold"] });
    // Deleting text keeps the remaining marks.
    const deleted = runsAfterTextEdit(runs, "潮声与灯塔", "潮声灯塔");
    expect(runsToPlain(deleted.runs)).toBe("潮声灯塔");
    expect(deleted.runs[0]).toMatchObject({ text: "潮声", marks: ["bold"] });
  });
});

describe("rich text field paths", () => {
  it("reads and writes plain values through field paths", () => {
    const paragraph: Block = { id: "p", type: "paragraph", text: "正文" };
    expect(blockRichFieldPaths(paragraph)).toEqual(["text"]);
    expect(richFieldPlain(paragraph, "text")).toBe("正文");
    expect(richFieldPlain(paragraph, "title")).toBeUndefined();
    expect(setRichFieldPlain(paragraph, "text", "新正文")).toMatchObject({ text: "新正文" });

    const list: Block = { id: "l", type: "list", ordered: false, items: ["一", "二"] };
    expect(setRichFieldPlain(list, "items[1]", "第二项")).toMatchObject({ items: ["一", "第二项"] });

    const table: Block = { id: "t", type: "table", headers: ["A"], rows: [["a"]], span: "column", caption: "表" };
    expect(setRichFieldPlain(table, "headers[0]", "B")).toMatchObject({ headers: ["B"] });
    expect(setRichFieldPlain(table, "rows[0][0]", "b")).toMatchObject({ rows: [["b"]] });
    expect(setRichFieldPlain(table, "caption", "新表题")).toMatchObject({ caption: "新表题" });

    const stat: Block = { id: "s", type: "statBlock", name: "龙", english: "Dragon", creatureType: "龙类", lines: [{ label: "护甲", value: "13" }], actions: [{ name: "咬", text: "攻击" }], span: "column" };
    expect(richFieldPlain(stat, "name")).toBe("龙");
    expect(richFieldPlain(stat, "lines[0].value")).toBe("13");
    expect(setRichFieldPlain(stat, "actions[0].name", "抓")).toMatchObject({ actions: [{ name: "抓", text: "攻击" }] });

    const image: Block = { id: "i", type: "image", assetId: "a", layout: "column-inline", placement: "here", width: "column", fit: "contain", alignment: "center", caption: "图", altText: "", edgeStyle: "none" };
    expect(richFieldPlain(image, "caption")).toBe("图");
  });

  it("stores overlays only for formatted fields and resolves them back", () => {
    const paragraph: Extract<Block, { type: "paragraph" }> = { id: "p", type: "paragraph", text: "潮声与灯塔" };
    const runs = applyInlineFormatting(plainToRuns(paragraph.text), 0, 2, { mark: "bold" });
    const formatted = setRichField(paragraph, "text", paragraph.text, runs);
    expect(formatted.rich?.text).toEqual([{ text: "潮声", marks: ["bold"] }, { text: "与灯塔" }]);
    expect(richFieldRuns(formatted, "text")).toEqual(formatted.rich!.text);
    // Plain formatting is not stored at all.
    expect(setRichFieldRuns(formatted, "text", plainToRuns("潮声与灯塔")).rich).toBeUndefined();
    // A stale overlay that no longer matches the plain value falls back to text.
    const stale: Extract<Block, { type: "paragraph" }> = { ...paragraph, text: "改过的文本", rich: formatted.rich };
    expect(richFieldRuns(stale, "text")).toEqual(plainToRuns("改过的文本"));
  });

  it("drops overlays for removed fields or out-of-sync values", () => {
    const list: Block = { id: "l", type: "list", ordered: false, items: ["一", "二"] };
    const formatted = setRichFieldRuns(list, "items[1]", [{ text: "二", marks: ["bold"] }]);
    expect(formatted.rich).toBeTruthy();
    const removed = { ...list, items: ["一"] };
    expect(pruneRichFields({ ...removed, rich: formatted.rich }).rich).toBeUndefined();
    const changed: Block = { ...list, items: ["一", "改动"] };
    expect(pruneRichFields({ ...changed, rich: formatted.rich }).rich).toBeUndefined();
  });
});

describe("heading scheme migration and underline defaults", () => {
  it("shifts legacy body headings once and leaves the 序 hierarchy alone", () => {
    const legacy = structuredClone(starterProject);
    legacy.chapters.unshift(createFrontMatterChapter());
    const migrated = migrateHeadingLevelScheme(legacy);
    expect(migrated.settings.headingLevelScheme).toBe(2);
    const levels = (chapterIndex: number) => migrated.chapters[chapterIndex].blocks.filter((block) => block.type === "heading").map((block) => block.type === "heading" ? block.level : null);
    expect(levels(0)).toEqual([1, 3, 3, 1, 3, 3, 1, 3, 3, 1, 3, 3]);
    expect(levels(1)).toEqual([2, 3]);
    expect(levels(2)).toEqual([2]);
    // Idempotent: the marker prevents a second shift.
    expect(migrateHeadingLevelScheme(migrated)).toBe(migrated);
  });

  it("does not shift source-positioned replica headings", () => {
    const legacy = structuredClone(starterProject);
    legacy.settings.layoutMode = "source-positioned";
    const migrated = migrateHeadingLevelScheme(legacy);
    expect(migrated.settings.headingLevelScheme).toBe(2);
    expect(migrated.chapters[0].blocks.find((block) => block.type === "heading")).toMatchObject({ level: 1 });
  });

  it("resolves per-level underline defaults and overrides", () => {
    // Theme-measured defaults: only 条 (H3) carries the long golden rule.
    expect(resolveHeadingUnderline({ level: 0 })).toEqual(headingUnderlineDefaults[0]);
    expect([0, 1, 2, 4].every((level) => !resolveHeadingUnderline({ level: level as 0 | 1 | 2 | 4 }).enabled)).toBe(true);
    expect(resolveHeadingUnderline({ level: 3 })).toMatchObject({ enabled: true, thicknessPt: 1, color: "gold", style: "solid" });
    expect(headingUnderlineRuleGapPt).toBeCloseTo(1.9);
    expect(resolveHeadingUnderline({ level: 3, underline: { enabled: false, thicknessPt: 1.2, style: "dashed" } }))
      .toMatchObject({ enabled: false, thicknessPt: 1.2, color: "gold", style: "dashed" });
  });

  it("bounds block indentation and clears it at zero", () => {
    const paragraph: Block = { id: "p", type: "paragraph", text: "" };
    expect(blockIndentMm(paragraph)).toBe(0);
    expect(withBlockIndent(paragraph, 5)).toMatchObject({ indentMm: 5 });
    expect(withBlockIndent(paragraph, 0)).not.toHaveProperty("indentMm");
    expect(blockIndentMm(withBlockIndent(paragraph, -3))).toBe(0);
    expect(blockIndentMm(withBlockIndent(paragraph, 1000))).toBe(100);
  });
});

describe("layout span hints", () => {
  it("keeps an explicit column span when that value is also the natural default", () => {
    const stat: Block = { id: "s", type: "statBlock", name: "测试", lines: [], actions: [], span: "full", abilities: [] };
    const column = withLayoutHints(stat, { span: "column" });
    expect(column.type).toBe("statBlock");
    if (column.type === "statBlock") expect(column.span).toBe("column");
    expect(resolveLayoutHints(column).span).toBe("column");
  });
});
