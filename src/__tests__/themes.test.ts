import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defaultTheme, isThemeName, projectTheme, themeDefinition, themeDefinitions } from "../themes";
import { validateProject } from "../validation";
import { starterProject, normalizeChapters } from "../model";
import type { Project } from "../model";

describe("theme registry", () => {
  it("exposes every selectable theme exactly once", () => {
    const ids = themeDefinitions.map((theme) => theme.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(["storm-isle", "official-5e"]);
    expect(ids).toContain(defaultTheme);
    for (const theme of themeDefinitions) {
      expect(theme.name.trim()).not.toBe("");
      expect(theme.description.trim()).not.toBe("");
      expect(theme.styleFile).toMatch(/^themes\/.+\/dnd-module\.sty$/);
      expect(theme.previewAttribute).toBe(theme.id);
    }
  });

  it("resolves definitions by id and rejects unknown ids", () => {
    expect(themeDefinition("storm-isle").name).toBe("D&D5版中文版式");
    expect(themeDefinition("official-5e").name).toBe("official-5e");
    expect(themeDefinition("official-5e").styleFile).toBe("themes/official-5e/dnd-module.sty");
    // The official-style theme names its upstream project and disclaims WotC affiliation.
    const officialDescription = themeDefinition("official-5e").description;
    expect(officialDescription).toContain("rpgtex/DND-5e-LaTeX-Template");
    expect(officialDescription).toContain("MIT");
    expect(officialDescription).toContain("第五版");
    expect(officialDescription).toContain("WotC");
    expect(() => themeDefinition("missing" as never)).toThrow("未知主题");
  });

  it("recognizes only registered theme names", () => {
    expect(isThemeName("storm-isle")).toBe(true);
    expect(isThemeName("official-5e")).toBe(true);
    expect(isThemeName("other")).toBe(false);
    expect(isThemeName(undefined)).toBe(false);
  });

  it("locks the source-positioned replica to the reference theme", () => {
    const project = structuredClone(starterProject);
    project.settings.theme = "official-5e";
    expect(projectTheme(project)).toBe("official-5e");
    project.settings.layoutMode = "source-positioned";
    expect(projectTheme(project)).toBe("storm-isle");
  });
});

describe("theme assets", () => {
  it("keeps the storm-isle DengXian fallback effects while skipping only absent optional config", () => {
    const style = readFileSync(resolve(process.cwd(), "themes/storm-isle/dnd-module.sty"), "utf8");
    expect(style).toContain("\IfFileExists{DengXian.fontspec}");
    expect(style).toContain("\setmainfont{DengXian}[IgnoreFontspecFile]");
    expect(style).toContain("\setCJKmainfont{DengXian}[IgnoreFontspecFile,AutoFakeSlant=0.2]");
    expect(style).toContain("\setCJKmainfont{DengXian}[AutoFakeSlant=0.2]");
    expect(style).toContain("Microsoft YaHei");
    expect(style).toContain("NotoSansSC");
  });

  it.each(themeDefinitions.map((theme) => [theme.id, theme] as const))("ships the LaTeX interface for %s", (_id, theme) => {
    const style = readFileSync(resolve(process.cwd(), theme.styleFile), "utf8");
    for (const color of ["dndwine", "dndblue", "dndbluebg", "dndgreenbg", "dndsand", "dndstatbg", "dndgold", "dndink", "dndcalloutink"]) {
      expect(style).toContain(`\\definecolor{${color}}`);
    }
    for (const macro of ["DNDTitle", "DNDTitleTimes", "DNDChapter", "DNDChapterWithToc", "DNDChapterNoPage", "DNDHeading", "DNDCallout", "DNDStatBegin", "DNDStatActionsBegin", "DNDStatEnd", "DNDCreatureType", "DNDStatField", "DNDStatSection", "DNDStatAction", "DNDDivider", "DNDKeepIfFits", "DNDBottomColumnStart", "DNDBottomColumnEnd", "DNDBottomPageBlock", "DNDBottomFullPageBlock", "DNDAbilityRow", "DNDSourceText", "DNDBodySetup", "DNDTableSetup", "DNDTableHeaderStart", "DNDTableHeaderCell", "DNDTableHeaderEnd", "DNDTableTail", "DNDTableRowShade", "DNDLongTableSetup", "DNDLongTableHeaderStart", "DNDLongTableHeaderCell", "DNDLongTableFirstHeadEnd", "DNDLongTableHeaderEnd", "DNDLongTableTail", "DNDLongTableEnd"]) {
      expect(style).toContain(`\\${macro}`);
    }
    for (const environment of ["dndreadbox", "dndnotebox", "dndimportantbox", "dndwarningbox", "dndstorybox"]) {
      expect(style).toContain(`{${environment}}`);
    }
    for (const marker of ["dnd-marker-none", "dnd-marker-circle-filled", "dnd-marker-circle-outline", "dnd-marker-square-filled", "dnd-marker-square-outline", "dnd-marker-triangle-filled", "dnd-marker-triangle-outline"]) {
      expect(style).toContain(marker);
    }
    const tokens = JSON.parse(readFileSync(resolve(process.cwd(), "themes", theme.id, "theme.json"), "utf8")) as { id: string; colors: Record<string, string> };
    expect(tokens.id).toBe(theme.id);
    expect(tokens.colors.wine).toMatch(/^#[0-9A-F]{6}$/i);
  });

  it("ships the bundled official-5e fonts and their license", () => {
    const official = themeDefinition("official-5e");
    expect(official.bundledFontDir).toBe("themes/official-5e/fonts");
    const directory = resolve(process.cwd(), official.bundledFontDir!);
    for (const file of ["Bookinsanity.otf", "BookinsanityBold.otf", "MrEavesSmallCaps.otf", "NodestoCapsCondensed.otf", "ScalySans.otf", "ScalySansCaps.otf", "LICENSE", "README.md"]) {
      expect(existsSync(resolve(directory, file)), file).toBe(true);
    }
  });
});

describe("theme validation", () => {
  it("accepts both registered themes", () => {
    for (const theme of ["storm-isle", "official-5e"] as const) {
      // The starter fixture predates the mandatory 序; normalize it as migration does.
      const project: Project = { ...structuredClone(starterProject), chapters: normalizeChapters(starterProject.chapters), settings: { ...starterProject.settings, theme } };
      expect(validateProject(project)).toEqual([]);
    }
  });

  it("reports an unsupported theme instead of silently compiling it", () => {
    const project = { ...structuredClone(starterProject), settings: { ...starterProject.settings, theme: "official-6e" } } as unknown as Project;
    expect(validateProject(project)).toContain("项目主题不受支持。");
  });
});
