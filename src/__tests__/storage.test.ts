import { describe, expect, it } from "vitest";
import { exportProject, importProject, migrateProject, projectNeedsMigration } from "../storage";
import { assetFileName, chapterKind, createAppendixChapter, createBlankProject, createBodyChapter, createFrontMatterChapter, createImageBlock, defaultProjectMetadata, normalizeChapters, starterProject } from "../model";
import type { Project } from "../model";
import { validateProject } from "../validation";
import JSZip from "jszip";

/** Add the mandatory “序” to a legacy fixture, matching what migration does. */
function withFrontMatter(project: Project): Project {
  return { ...project, chapters: normalizeChapters(project.chapters) };
}

describe("project package roundtrip", () => {
  it("preserves resource IDs, names and bytes even when sanitized filenames collide", async () => {
    const project = withFrontMatter(structuredClone(starterProject));
    project.assets = [
      { id: "grid.sample-v1", name: "原始图.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AQID" },
      { id: "grid-sample-v1", name: "另一张图.png", mimeType: "image/png", dataUrl: "data:image/png;base64,BAUG" },
    ];
    project.chapters[1].blocks.push(...project.assets.map(asset => createImageBlock(asset.id, asset.name)));
    const blob = await exportProject(project);
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    expect(Object.keys(zip.files).filter(path => path.startsWith("assets/") && !zip.files[path].dir).sort()).toEqual(["assets/asset-0.png", "assets/asset-1.png"]);
    const restored = await importProject(new File([await blob.arrayBuffer()], "roundtrip.dndproj"));
    expect(restored).toEqual(project);
  });
  it("keeps Unicode IDs and same image names distinct across rendering and archives", async () => {
    const project = withFrontMatter(structuredClone(starterProject));
    project.assets = [
      { id: "海港甲", name: "same.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AQID" },
      { id: "海港乙", name: "same.png", mimeType: "image/png", dataUrl: "data:image/png;base64,BAUG" },
      { id: "海港乙.svg", name: "same.svg", mimeType: "image/svg+xml", dataUrl: "data:image/svg+xml;base64,BwgJ" },
    ];
    expect(project.assets.map((asset, index) => assetFileName(asset, index))).toEqual(["asset-0.png", "asset-1.png", "asset-2.svg"]);
    const blob = await exportProject(project);
    const restored = await importProject(new File([await blob.arrayBuffer()], "unicode.dndproj"));
    expect(restored.assets).toEqual(project.assets);
  });
  it("rejects duplicate resource IDs before writing a package", async () => {
    const project = withFrontMatter(structuredClone(starterProject));
    project.assets = [{ id: "same", name: "a.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AQID" }, { id: "same", name: "b.png", mimeType: "image/png", dataUrl: "data:image/png;base64,BAUG" }];
    await expect(exportProject(project)).rejects.toThrow("重复图片资源 ID");
  });
  it("roundtrips 1000 chapters in numeric order", async () => {
    const project = createBlankProject();
    const template = project.chapters[1];
    project.chapters = [project.chapters[0], ...Array.from({ length: 1000 }, (_, index) => ({ ...template, id: `chapter-${index + 1}`, title: `Chapter ${index + 1}`, blocks: [] }))];
    const blob = await exportProject(project);
    const restored = await importProject(new File([await blob.arrayBuffer()], "thousand.dndproj"));
    for (const number of [99, 100, 101, 999, 1000]) expect(restored.chapters[number].id).toBe(`chapter-${number}`);
    expect(restored.chapters.map(chapter => chapter.id)).toEqual(project.chapters.map(chapter => chapter.id));
  });
  it("still opens old packages without a resource manifest and adds the default 序", async () => {
    const zip = new JSZip();
    zip.file("project.json", JSON.stringify({ ...starterProject, chapters: undefined, assets: undefined }));
    zip.file("chapters/001.json", JSON.stringify(starterProject.chapters[0]));
    zip.file("assets/old-id.png", "AQID", { base64: true });
    const bytes = await zip.generateAsync({ type: "arraybuffer" });
    const restored = await importProject(new File([bytes], "old.dndproj"));
    expect(restored.assets[0]).toEqual({ id: "old-id", name: "old-id.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AQID" });
    expect(chapterKind(restored.chapters[0])).toBe("frontMatter");
    expect(restored.chapters[0].blocks.at(-1)?.type).toBe("toc");
    expect(validateProject(restored)).toEqual([]);
  });
  it("rejects missing resources in a package instead of silently losing them", async () => {
    const zip = new JSZip();
    zip.file("project.json", JSON.stringify({ ...starterProject, assetManifest: [{ id: "a", name: "lost.png", mimeType: "image/png", path: "assets/a.png" }] }));
    const bytes = await zip.generateAsync({ type: "arraybuffer" });
    await expect(importProject(new File([bytes], "missing.dndproj"))).rejects.toThrow("缺少图片资源");
  });
});

describe("project migration", () => {
  it("fills defaults and adds a default 序 for a legacy project", () => {
    const migrated = migrateProject({ id: "legacy", title: "旧项目", chapters: [{ id: "c1", title: "章节" }] });
    expect(migrated.id).toBe("legacy");
    expect(migrated.schemaVersion).toBe(1);
    expect(migrated.settings.pageSize).toBe("A4");
    expect(migrated.chapters.map((chapter) => chapterKind(chapter))).toEqual(["frontMatter", "chapter"]);
    expect(migrated.chapters[0].title).toBe("序");
    expect(migrated.chapters[1].id).toBe("c1");
    expect(migrated.chapters[1].blocks).toEqual([]);
    expect(migrated.assets).toEqual([]);
    expect(migrated.subtitle).toBe(defaultProjectMetadata.subtitle);
    expect(migrated.author).toBe(defaultProjectMetadata.author);
    expect(migrated.version).toBe(defaultProjectMetadata.version);
    expect(validateProject(migrated)).toEqual([]);
  });

  it("preserves author and version metadata through a project package", async () => {
    const project = withFrontMatter(structuredClone(starterProject));
    project.author = "潮汐工作室";
    project.version = "0.3-beta";
    const blob = await exportProject(project);
    const restored = await importProject(new File([await blob.arrayBuffer()], "metadata.dndproj"));
    expect(restored.author).toBe("潮汐工作室");
    expect(restored.version).toBe("0.3-beta");
  });

  it("preserves chapter lock and deletion protection through a project package and migration", async () => {
    const project = withFrontMatter(structuredClone(starterProject));
    project.chapters[1].locked = true;
    project.chapters[2].deleteProtected = true;
    const blob = await exportProject(project);
    const restored = await importProject(new File([await blob.arrayBuffer()], "protection.dndproj"));
    expect(restored.chapters[1].locked).toBe(true);
    expect(restored.chapters[2].deleteProtected).toBe(true);
    // Migration keeps the flags instead of silently dropping protection.
    const migrated = migrateProject(JSON.parse(JSON.stringify(project)));
    expect(migrated.chapters[1].locked).toBe(true);
    expect(migrated.chapters[2].deleteProtected).toBe(true);
  });
  it("preserves chapter navigation metadata and document settings through a project package", async () => {
    const project = withFrontMatter(structuredClone(starterProject));
    project.settings.includeTableOfContents = true;
    project.settings.includeHeadingEntries = true;
    project.settings.headingNumbering = true;
    const [frontMatter, first, second] = project.chapters;
    first.english = "Tide Beneath the Lighthouse";
    first.tocTitle = "灯塔潮声";
    // Reordering the body chapters keeps the 序 first; the package preserves it.
    project.chapters = [frontMatter, second, first];
    const blob = await exportProject(project);
    const restored = await importProject(new File([await blob.arrayBuffer()], "chapters.dndproj"));
    expect(restored.settings.includeTableOfContents).toBe(true);
    expect(restored.settings.includeHeadingEntries).toBe(true);
    // The legacy flag round-trips even though titles are never numbered now.
    expect(restored.settings.headingNumbering).toBe(true);
    expect(restored.chapters.map((chapter) => chapter.id)).toEqual(project.chapters.map((chapter) => chapter.id));
    expect(chapterKind(restored.chapters[0])).toBe("frontMatter");
    expect(restored.chapters[2].english).toBe("Tide Beneath the Lighthouse");
    expect(restored.chapters[2].tocTitle).toBe("灯塔潮声");
  });

  it("rejects a project from a newer schema", () => {
    expect(() => migrateProject({ schemaVersion: 2 })).toThrow("高于当前编辑器支持的版本");
  });

  it("defaults projects without a theme to the reference theme", () => {
    const migrated = migrateProject({ id: "legacy", title: "旧项目", chapters: [{ id: "c1", title: "章节" }] });
    expect(migrated.settings.theme).toBe("storm-isle");
  });

  it("preserves a supported theme and rejects an unknown one", () => {
    const project = structuredClone(starterProject);
    project.settings.theme = "official-5e";
    expect(migrateProject(JSON.parse(JSON.stringify(project))).settings.theme).toBe("official-5e");
    expect(() => migrateProject({ ...project, settings: { ...project.settings, theme: "official-6e" } })).toThrow("项目主题不受支持");
  });

  it("preserves and validates the official layout mode", () => {
    const project = structuredClone(starterProject);
    project.settings.theme = "official-5e";
    project.settings.officialLayout = "strict";
    expect(migrateProject(JSON.parse(JSON.stringify(project))).settings.officialLayout).toBe("strict");
    expect(() => migrateProject({ ...project, settings: { ...project.settings, officialLayout: "loose" } })).toThrow("项目主题布局不受支持");
  });

  it("identifies legacy files without a schema version", () => {
    expect(projectNeedsMigration({ title: "旧项目" })).toBe(true);
    expect(projectNeedsMigration({ schemaVersion: 1 })).toBe(false);
  });
});

describe("chapter kinds through project packages", () => {
  it("migrates chapters without a kind as body chapters and adds the default 序", () => {
    const migrated = migrateProject({ id: "legacy", title: "旧项目", chapters: [{ id: "c1", title: "章节", blocks: [] }] });
    expect(chapterKind(migrated.chapters[0])).toBe("frontMatter");
    expect(migrated.chapters[0].title).toBe("序");
    expect(chapterKind(migrated.chapters[1])).toBe("chapter");
    expect("kind" in migrated.chapters[1]).toBe(false);
    expect(migrated.chapters).toHaveLength(2);
    expect(validateProject(migrated)).toEqual([]);
  });

  it("preserves chapter kinds, the automatic contents block and table captions", async () => {
    const frontMatter = createFrontMatterChapter();
    const body = createBodyChapter([frontMatter]);
    const appendix = createAppendixChapter([frontMatter, body]);
    const table = body.blocks.find((block) => block.type === "table");
    if (!table || table.type !== "table") throw new Error("Missing table fixture");
    table.caption = "线索一览";
    const project = { ...structuredClone(starterProject), chapters: [frontMatter, body, appendix] };
    const blob = await exportProject(project);
    const restored = await importProject(new File([await blob.arrayBuffer()], "kinds.dndproj"));
    expect(restored.chapters.map((chapter) => chapterKind(chapter))).toEqual(["frontMatter", "chapter", "appendix"]);
    expect(restored.chapters[0].blocks.at(-1)?.type).toBe("toc");
    const restoredTable = restored.chapters[1].blocks.find((block) => block.type === "table");
    expect(restoredTable?.type === "table" ? restoredTable.caption : undefined).toBe("线索一览");
    expect(validateProject(restored)).toEqual([]);
  });

  it("repairs a front matter chapter that lost its automatic contents block", () => {
    const frontMatter = createFrontMatterChapter();
    frontMatter.blocks = frontMatter.blocks.filter((block) => block.type !== "toc");
    const migrated = migrateProject({ ...structuredClone(starterProject), chapters: [frontMatter, createBodyChapter([frontMatter])] });
    expect(migrated.chapters[0].blocks.filter((block) => block.type === "toc")).toHaveLength(1);
    expect(migrated.chapters[0].blocks.at(-1)?.type).toBe("toc");
  });

  it("keeps a new project unchanged through a package roundtrip", async () => {
    const project = createBlankProject();
    const blob = await exportProject(project);
    const restored = await importProject(new File([await blob.arrayBuffer()], "blank.dndproj"));
    expect(restored).toEqual(project);
    expect(validateProject(restored)).toEqual([]);
  });

  it("preserves rich runs, heading overrides, indents and the heading-level scheme", async () => {
    const project = createBlankProject();
    project.settings.headingLevelScheme = 2;
    const body = project.chapters[1];
    body.blocks = [
      {
        id: "rich-paragraph",
        type: "paragraph",
        text: "粗体与颜色",
        indentMm: 6,
        rich: { text: [{ text: "粗体", marks: ["bold", "underline"] }, { text: "与", color: "wine" }, { text: "颜色", size: "lg" }] },
      },
      { id: "rich-heading", type: "heading", level: 3, text: "带下划线的条", underline: { enabled: false, thicknessPt: 1.2, color: "blue", style: "dotted" } },
      { id: "rich-table", type: "table", headers: ["列"], rows: [["格"]], span: "column", caption: "表题", rich: { "rows[0][0]": [{ text: "格", marks: ["strike"] }] } },
    ];
    const blob = await exportProject(project);
    const restored = await importProject(new File([await blob.arrayBuffer()], "rich.dndproj"));
    expect(restored.settings.headingLevelScheme).toBe(2);
    expect(restored.chapters[1].blocks[0]).toMatchObject({
      indentMm: 6,
      rich: { text: [{ text: "粗体", marks: ["bold", "underline"] }, { text: "与", color: "wine" }, { text: "颜色", size: "lg" }] },
    });
    expect(restored.chapters[1].blocks[1]).toMatchObject({ level: 3, underline: { enabled: false, thicknessPt: 1.2, color: "blue", style: "dotted" } });
    expect(restored.chapters[1].blocks[2]).toMatchObject({ rich: { "rows[0][0]": [{ text: "格", marks: ["strike"] }] } });
    expect(validateProject(restored)).toEqual([]);
  });
});
