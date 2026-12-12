/**
 * Stage a theme's LaTeX style file (and its bundled fonts, when present) into a
 * compile working directory. The style file resolves `Path=fonts/` relative to
 * the LaTeX working directory, so fixtures and the desktop build must stage the
 * fonts next to `dnd-module.sty`.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ThemeName } from "../src/model";
import { themeDefinition } from "../src/themes";

/** Fonts shared by every theme (last-resort CJK fallback). */
export const sharedFontDir = "themes/fonts";

/**
 * Copy the selected theme into `outDir`.
 *
 * @param theme Theme whose style file should be staged.
 * @param outDir LaTeX working directory (receives `dnd-module.sty` and `fonts/`).
 * @param root Repository root; defaults to the parent of this script directory.
 * @returns The absolute path of the staged style file.
 */
export function stageTheme(theme: ThemeName, outDir: string, root = resolve(import.meta.dirname, "..")): string {
  const definition = themeDefinition(theme);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(outDir, "dnd-module.sty"), readFileSync(resolve(root, definition.styleFile)));
  if (definition.bundledFontDir) {
    const fonts = resolve(root, definition.bundledFontDir);
    if (existsSync(fonts)) cpSync(fonts, resolve(outDir, "fonts"), { recursive: true });
  }
  const shared = resolve(root, sharedFontDir);
  if (existsSync(shared)) {
    mkdirSync(resolve(outDir, "fonts"), { recursive: true });
    cpSync(shared, resolve(outDir, "fonts"), { recursive: true });
  }
  return resolve(outDir, "dnd-module.sty");
}
