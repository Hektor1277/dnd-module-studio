// Render the paper preview with a selected theme to static HTML and a headless
// Chrome screenshot. Fixture only: writes under outputs/ui-smoke/theme-preview/.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PreviewDocument } from "../src/App";
import { starterProject } from "../src/model";
import { isThemeName } from "../src/themes";

const themeName = process.argv[2] ?? "official-5e";
if (!isThemeName(themeName)) throw new Error(`未知主题：${themeName}`);

const root = resolve(import.meta.dirname, "..");
const fontDir = `${root.replace(/\\/g, "/")}/themes/official-5e/fonts/`;
const css = readFileSync(resolve(root, "src/styles.css"), "utf8")
  .replace(/url\("\.\.\/themes\/official-5e\/fonts\/([^"]+)"\)/g, (_match, file: string) => `url("file:///${fontDir}${file}")`);

const project = structuredClone(starterProject);
project.settings.theme = themeName;
project.settings.includeTableOfContents = false;

const markup = renderToStaticMarkup(
  React.createElement(PreviewDocument, {
    project,
    chapter: project.chapters[0],
    selectChapter: () => undefined,
  }),
);

const outDir = resolve(root, "outputs", "ui-smoke", "theme-preview");
mkdirSync(outDir, { recursive: true });
const htmlPath = resolve(outDir, `paper-preview-${themeName}.html`);
writeFileSync(htmlPath, `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>paper preview ${themeName}</title><style>${css}</style><style>body{margin:0;padding:24px;background:#dce3e6;}.preview-document{width:640px;}.paper-preview{box-shadow:0 8px 28px #26374133;}</style></head><body>${markup}</body></html>`);
console.log(`wrote ${htmlPath}`);
