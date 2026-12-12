import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { assetFileName, createImageBlock, starterProject } from "../src/model";
import type { ImageBlock } from "../src/model";
import { renderProject } from "../src/renderer";

const asset = { id: "grid", name: "grid.png", mimeType: "image/png", dataUrl: `data:image/png;base64,${readFileSync("scripts/fixtures/image-grid.png").toString("base64")}` };
const cases: [string, Partial<ImageBlock>][] = [
  ["单栏完整显示", { maxHeight: 30, edgeStyle: "line" }],
  ["单栏居中裁切", { maxHeight: 25, fit: "cover", edgeStyle: "line" }],
  ["跨栏裁切", { layout: "span-inline", width: "full", maxHeight: 35, fit: "cover", edgeStyle: "none" }],
  ["半页图缩放及偏移", { layout: "half-page", width: "full", scalePercent: 80, alignment: "right", offsetXmm: -3, offsetYmm: 4, maxHeight: 80, edgeStyle: "shadow" }],
  ["单栏透明插图预设", { layout: "character-inline", width: "narrow", alignment: "left", scalePercent: 80, edgeStyle: "none" }],
  ["页面定位", { positionMode: "absolute", pageXmm: 100, pageYmm: 95, widthMm: 80, heightMm: 40, fit: "cover" }],
  ["页面主图", { layout: "page-top", width: "full", placement: "newPage", maxHeight: 100, edgeStyle: "none" }],
];
for (const pageSize of ["A4", "letter"] as const) {
  const project = structuredClone(starterProject);
  project.title = "图片设置一致性验收";
  project.assets = [asset];
  project.settings.pageSize = pageSize;
  project.chapters = cases.map(([title, overrides], index) => ({ id: `case-${index}`, title, blocks: [
    { id: `intro-${index}`, type: "paragraph" as const, text: "网格应保持方形，中央圆形不应变成椭圆。红色和金色两端用于识别裁切范围。图片说明应保留。" },
    { ...createImageBlock(asset.id, title, overrides.layout), ...overrides, caption: title },
    { id: `after-${index}`, type: "paragraph" as const, text: "后续正文：本页用于检查图片尺寸和正文栏宽关系。页面定位图片不占用正文空间。" },
  ] }));
  const output = resolve(`build/image-consistency/${pageSize}`);
  mkdirSync(resolve(output, "assets"), { recursive: true });
  writeFileSync(resolve(output, "main.tex"), renderProject(project));
  writeFileSync(resolve(output, "project.json"), JSON.stringify(project, null, 2));
  writeFileSync(resolve(output, "dnd-module.sty"), readFileSync("themes/storm-isle/dnd-module.sty"));
  writeFileSync(resolve(output, "assets", assetFileName(asset, project.assets.indexOf(asset))), readFileSync("scripts/fixtures/image-grid.png"));
  const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: output, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stdout + result.stderr);
  const log = readFileSync(resolve(output, "main.log"), "utf8");
  if (/Overfull \\[hv]box/.test(log)) throw new Error(`Image fixture overflow: ${output}`);
  console.log(`Compiled ${output}/main.pdf without overfull boxes`);
}
