import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { assetFileName, createBlankProject, createImageBlock } from "../src/model";
import { renderProject } from "../src/renderer";

const fixture = readFileSync(resolve("scripts/fixtures/image-grid.png")).toString("base64");
const asset = { id: "matrix-image", name: "image-grid.png", mimeType: "image/png", dataUrl: `data:image/png;base64,${fixture}` };
const layouts = ["column-inline", "column-top", "span-inline", "span-wide", "span-top", "half-page", "page-top", "character-inline"] as const;
const root = resolve("build/native-image-matrix");

for (const layout of layouts) {
  const project = createBlankProject();
  project.title = `图片预设矩阵 ${layout}`;
  project.assets = [asset];
  project.settings.twoColumn = true;
  project.chapters = [{ ...project.chapters[0], title: layout, blocks: [
    { id: `${layout}-before`, type: "paragraph", text: "图片之前的正文用于确认图片不会遮挡当前栏。" },
    createImageBlock(asset.id, layout, layout),
    { id: `${layout}-after`, type: "paragraph", text: "图片之后的正文用于确认图片结束后双栏流恢复正常，且后续文字不会丢失。" },
  ] }];
  const output = resolve(root, layout);
  mkdirSync(resolve(output, "assets"), { recursive: true });
  writeFileSync(resolve(output, "main.tex"), renderProject(project, { columnFlow: "native" }));
  writeFileSync(resolve(output, "dnd-module.sty"), readFileSync(resolve("themes/storm-isle/dnd-module.sty")));
  writeFileSync(resolve(output, "assets", assetFileName(asset, 0)), Buffer.from(fixture, "base64"));
  const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: output, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`${layout} failed\n${result.stdout}\n${result.stderr}`);
  const log = readFileSync(resolve(output, "main.log"), "utf8");
  if (/Overfull \\[hv]box/.test(log)) throw new Error(`${layout} has overfull box`);
  console.log(`compiled ${layout}`);
}
