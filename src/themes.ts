import type { Project, ThemeName } from "./model";

/**
 * A selectable visual theme. The LaTeX style file is the single source of the
 * compiled-PDF appearance; `previewAttribute` selects the matching preview
 * stylesheet rules in the editor.
 */
export interface ThemeDefinition {
  id: ThemeName;
  /** Product-facing theme name used by the settings UI. */
  name: string;
  /** One-line description shown next to the theme choice. */
  description: string;
  /** Bundled LaTeX style file, relative to the repository root. */
  styleFile: string;
  /** Bundled font directory staged beside the style file, when the theme has one. */
  bundledFontDir?: string;
  /** Value of the `data-theme` attribute on the paper preview. */
  previewAttribute: string;
}

export const themeDefinitions: readonly ThemeDefinition[] = [
  {
    id: "storm-isle",
    name: "D&D5版中文版式",
    description: "面向中文 D&D 第五版模组的排版：酒红标题、蓝绿提示框与米色资料块。",
    styleFile: "themes/storm-isle/dnd-module.sty",
    previewAttribute: "storm-isle",
  },
  {
    id: "official-5e",
    name: "official-5e",
    description: "源自 rpgtex/DND-5e-LaTeX-Template（MIT 许可，针对 D&D 第五版）的排版；不是 WotC 官方产品，也不代表其背书。",
    styleFile: "themes/official-5e/dnd-module.sty",
    bundledFontDir: "themes/official-5e/fonts",
    previewAttribute: "official-5e",
  },
];

/** Theme used by new projects and by projects migrated from older files. */
export const defaultTheme: ThemeName = "storm-isle";

export function isThemeName(value: unknown): value is ThemeName {
  return typeof value === "string" && themeDefinitions.some((theme) => theme.id === value);
}

/**
 * Look up a theme definition by id.
 *
 * @param id A validated theme name.
 * @returns The matching definition.
 * @throws When the registry has no definition for the id; the registry and the
 * `ThemeName` union must stay in sync.
 */
export function themeDefinition(id: ThemeName): ThemeDefinition {
  const definition = themeDefinitions.find((theme) => theme.id === id);
  if (!definition) throw new Error(`未知主题：${String(id)}`);
  return definition;
}

/**
 * The theme actually used to render and compile a project.
 *
 * The imported tutorial replica is a source-positioned fidelity fixture: its
 * output must keep the reference style regardless of the project setting, so
 * the theme selector cannot silently change its diagnostics.
 *
 * @param project Project whose settings select the theme.
 * @returns The reference theme for source-positioned replicas, otherwise the
 * project's selected theme.
 */
export function projectTheme(project: Pick<Project, "settings">): ThemeName {
  return project.settings.layoutMode === "source-positioned" ? "storm-isle" : project.settings.theme;
}
