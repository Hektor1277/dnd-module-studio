import { describe, expect, it } from "vitest";
import { createAppendixChapter, createBlankProject, createBodyChapter, createFrontMatterChapter, createTocBlock, ensureRequiredMetadata, normalizeChapters, starterProject } from "../model";
import type { Chapter, Project } from "../model";
import { missingRequiredProjectFields, validateChapterStructure, validateProject } from "../validation";

function projectWith(chapters: Chapter[]): Project {
  return { ...createBlankProject(), chapters };
}

describe("project validation", () => {
  it("accepts a valid new project and a migrated legacy project", () => {
    expect(validateProject(createBlankProject())).toEqual([]);
    const migrated = ensureRequiredMetadata({ ...structuredClone(starterProject), chapters: normalizeChapters(starterProject.chapters) });
    expect(validateProject(migrated)).toEqual([]);
  });

  it("reports broken table rows and missing image assets", () => {
    const project = createBlankProject();
    project.chapters[1].blocks.push({ id: "bad-table", type: "table", headers: ["A", "B"], rows: [["only one"]], span: "column" });
    project.chapters[1].blocks.push({ id: "bad-image", type: "image", assetId: "missing", layout: "column-inline", placement: "here", width: "column", fit: "contain", alignment: "center", caption: "", altText: "", edgeStyle: "none" });
    expect(validateProject(project).join("\n")).toContain("列数不匹配");
    expect(validateProject(project).join("\n")).toContain("资源不存在");
  });

  it("requires title, subtitle, author and version", () => {
    const project = { ...createBlankProject(), title: " ", subtitle: "", author: undefined, version: "" };
    expect(missingRequiredProjectFields(project)).toEqual(["title", "subtitle", "author", "version"]);
    const errors = validateProject(project).join("\n");
    expect(errors).toContain("项目标题不能为空。");
    expect(errors).toContain("项目副标题不能为空。");
    expect(errors).toContain("作者或制作组不能为空。");
    expect(errors).toContain("版本号不能为空。");
  });
});

describe("chapter structure validation", () => {
  it("accepts a 序 followed by body chapters and appendices", () => {
    const frontMatter = createFrontMatterChapter();
    const body = createBodyChapter([frontMatter]);
    expect(validateProject(projectWith([frontMatter, body, createAppendixChapter([frontMatter, body])]))).toEqual([]);
    expect(validateChapterStructure(projectWith([frontMatter, body]))).toEqual([]);
  });

  it("requires exactly one 序 at the front", () => {
    const missing = validateProject(projectWith([createBodyChapter([])])).join("\n");
    expect(missing).toContain("项目必须包含一个“序”。");

    const notFirst = validateProject(projectWith([createBodyChapter([]), createFrontMatterChapter()])).join("\n");
    expect(notFirst).toContain("“序”必须位于全文最前");

    const duplicated = validateProject(projectWith([createFrontMatterChapter(), createFrontMatterChapter()])).join("\n");
    expect(duplicated).toContain("项目只能有一个“序”。");
  });

  it("rejects appendices before body chapters and appendices without a body chapter", () => {
    const appendix = createAppendixChapter([]);
    expect(validateProject(projectWith([createFrontMatterChapter(), appendix, createBodyChapter([])])).join("\n")).toContain("章节顺序无效");
    expect(validateProject(projectWith([createFrontMatterChapter(), appendix])).join("\n")).toContain("附录必须位于正文章节之后");
  });

  it("requires exactly one contents block as the last 序 block and nowhere else", () => {
    const missing = createFrontMatterChapter();
    missing.blocks = missing.blocks.filter((block) => block.type !== "toc");
    expect(validateProject(projectWith([missing, createBodyChapter([])])).join("\n")).toContain("“序”缺少自动目录组件。");

    const misplaced = createFrontMatterChapter();
    misplaced.blocks = [{ ...createTocBlock(), id: "toc-first" }, ...misplaced.blocks.filter((block) => block.type !== "toc")];
    expect(validateProject(projectWith([misplaced, createBodyChapter([])])).join("\n")).toContain("目录必须位于“序”的末尾");

    const duplicated = createFrontMatterChapter();
    duplicated.blocks = [...duplicated.blocks, { ...createTocBlock(), id: "toc-extra" }];
    expect(validateProject(projectWith([duplicated, createBodyChapter([])])).join("\n")).toContain("“序”只能包含一个目录组件。");

    const body = createBodyChapter([]);
    body.blocks = [...body.blocks, { ...createTocBlock(), id: "toc-in-body" }];
    expect(validateProject(projectWith([createFrontMatterChapter(), body])).join("\n")).toContain("目录组件只能出现在“序”中");
  });
});
