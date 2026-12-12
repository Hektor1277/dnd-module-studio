import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { assetFileName, createImageBlock, starterProject } from "../src/model";
import type { CalloutMarker } from "../src/model";
import { renderProject } from "../src/renderer";

const outputDir = resolve("build/image-layout-smoke");
const image = {
  id: "layout-smoke-image",
  name: "layout-smoke.png",
  mimeType: "image/png",
  // A tiny opaque PNG keeps this test independent of reference artwork.
  dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAAAoCAIAAADBrGu+AAAAXUlEQVR4nNXOMREAIBDAsFI5WEIE/jdE/MA1CrL2uZRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMT5OzD1AJJKAUSre6XjAAAAAElFTkSuQmCC",
};
const project = structuredClone(starterProject);
project.assets = [image];
project.chapters[0].blocks.push(
  { ...createImageBlock(image.id, "流式图片", "half-page"), scalePercent: 82, offsetXmm: 3, offsetYmm: 2, caption: "流式微调" },
  { ...createImageBlock(image.id, "阴影图片", "column-inline"), edgeStyle: "shadow", caption: "可选阴影" },
  { ...createImageBlock(image.id, "裁切图片", "column-inline"), fit: "cover", maxHeight: 25, caption: "等比填充裁切" },
  { ...createImageBlock(image.id, "页面定位图片", "character-inline"), positionMode: "absolute", pageXmm: 132, pageYmm: 72, widthMm: 52, heightMm: 96, caption: "页面定位" },
);
const markerVariants: CalloutMarker[] = ["none", "circle-filled", "circle-outline", "square-filled", "square-outline", "triangle-filled", "triangle-outline"];
markerVariants.forEach((marker, index) => project.chapters[1].blocks.push({
  id: `marker-${index}`,
  type: "callout",
  variant: index % 2 === 0 ? "readAloud" : "dmNote",
  title: `角标样式 ${index + 1}`,
  text: "用于验证角标在 XeLaTeX 输出中的形状、填充和边框。",
  span: "column",
  placement: "here",
  marker,
}));

mkdirSync(resolve(outputDir, "assets"), { recursive: true });
writeFileSync(resolve(outputDir, "main.tex"), renderProject(project, { includeComments: true }), "utf8");
writeFileSync(resolve(outputDir, "dnd-module.sty"), readFileSync(resolve("themes/storm-isle/dnd-module.sty")));
writeFileSync(resolve(outputDir, "assets", assetFileName(image, project.assets.indexOf(image))), Buffer.from(image.dataUrl.split(",")[1], "base64"));

const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: outputDir, encoding: "utf8" });
process.stdout.write(result.stdout ?? "");
process.stderr.write(result.stderr ?? "");
if (result.status !== 0) process.exit(result.status ?? 1);
console.log(`compiled image layout smoke PDF to ${resolve(outputDir, "main.pdf")}`);
