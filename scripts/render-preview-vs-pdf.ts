// Render the SAME project through both presentation paths so the divergence
// between the HTML preview and the compiled PDF can be seen and measured:
//   * preview.html — the real PreviewDocument component with the real stylesheet
//   * main.tex     — the real LaTeX renderer, compiled with latexmk
// Fixture only; writes under outputs/ and build/.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PreviewDocument } from "../src/App";
import { renderProject } from "../src/renderer";
import type { Project, Block } from "../src/model";

const root = resolve(import.meta.dirname, "..");
const out = join(root, "outputs", "ui-smoke", "preview-vs-pdf");
mkdirSync(out, { recursive: true });
const texDir = join(root, "build", "preview-vs-pdf");
mkdirSync(texDir, { recursive: true });

const paragraph =
  "冒险从一座被海雾包围的灯塔开始。疲惫的旅人来到这里寻找补给，也带来了一个不能被潮汐带走的秘密。守塔人已经失踪三天，只有一张被海水浸透的地图留在桌上。";
const longParagraph = paragraph + paragraph;

const blocks: Block[] = [
  { id: "h1", type: "heading", level: 1, text: "灯塔下的潮声" },
  { id: "p1", type: "paragraph", text: paragraph },
  { id: "p2", type: "paragraph", text: longParagraph },
  {
    id: "c1",
    type: "callout",
    variant: "dmNote",
    title: "DM 提示",
    text: "如果队伍忽略地图，可以让海鸥叼来一枚刻着同样符号的铜片。",
    span: "column",
    placement: "here",
  },
  {
    id: "c2",
    type: "callout",
    variant: "readAloud",
    title: "朗读文本",
    text: "潮水退去后，石阶尽头露出一扇刻着蓝色火花的门。门后传来低沉的潮声。",
    span: "column",
    placement: "here",
  },
  { id: "h2", type: "heading", level: 2, text: "失踪的守塔人" },
  { id: "p3", type: "paragraph", text: longParagraph },
  {
    id: "t1",
    type: "table",
    headers: ["线索", "发现方式"],
    rows: [
      ["潮湿的地图", "调查守塔人的房间"],
      ["铜制徽记", "与港口居民交谈"],
      ["蓝色火花", "在旧码头进行察觉检定"],
    ],
    span: "column",
  },
  { id: "p4", type: "paragraph", text: paragraph },
];

const project: Project = {
  title: "预览与构建差异核对",
  subtitle: "Preview vs PDF",
  author: "D&D Module Studio",
  version: "1.0",
  settings: {
    pageSize: "A4",
    theme: "storm-isle",
    twoColumn: true,
    headingNumbering: false,
    includeTableOfContents: false,
    includeHeadingEntries: false,
    showPageNumbers: true,
    fontScale: 1,
  },
  chapters: [{ id: "ch1", title: "灯塔下的潮声", english: "", blocks }],
  assets: [],
} as Project;

// ---- PDF path -----------------------------------------------------------------
writeFileSync(join(texDir, "main.tex"), renderProject(project));
writeFileSync(join(texDir, "dnd-module.sty"), readFileSync(join(root, "themes", "storm-isle", "dnd-module.sty")));
const compiled = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "main.tex"], {
  cwd: texDir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
});
if (compiled.status !== 0) {
  process.stdout.write(compiled.stdout ?? "");
  process.stderr.write(compiled.stderr ?? "");
  console.error("latexmk failed");
  process.exit(compiled.status ?? 1);
}
const log = readFileSync(join(texDir, "main.log"), "utf8");
console.log(`PDF: overfull=${(log.match(/Overfull \\vbox/g) ?? []).length} errors=${(log.match(/^! /gm) ?? []).length}`);

// ---- HTML preview path --------------------------------------------------------
const css = readFileSync(join(root, "src", "styles.css"), "utf8");
const markup = renderToStaticMarkup(
  React.createElement(PreviewDocument, { chapter: project.chapters[0], project, selectChapter: () => {} }),
);
writeFileSync(
  join(out, "preview.html"),
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>HTML preview</title>
<style>${css}
  body { margin: 0; padding: 24px; background: #dce3e6; }
  .preview-pane { width: 760px; min-width: 0; padding: 0; border: 0; background: transparent; }
  .paper-preview { box-shadow: none; }
  .paper-frame { width: 760px !important; }
</style></head><body>
<div class="preview-pane"><div class="preview-document">${markup}</div></div>
</body></html>`,
);
console.log(join(out, "preview.html"));
