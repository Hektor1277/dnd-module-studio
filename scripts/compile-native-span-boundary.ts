import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { assetFileName, createBlankProject, createImageBlock } from "../src/model";
import { renderProject } from "../src/renderer";

const fixture = readFileSync(resolve("scripts/fixtures/image-grid.png"));
const asset = { id: "boundary-grid", name: "image-grid.png", mimeType: "image/png", dataUrl: `data:image/png;base64,${fixture.toString("base64")}` };

for (const reflow of ["allow", "strict"] as const) {
  const project = createBlankProject();
  project.title = `跨栏临界分页 ${reflow}`;
  project.assets = [asset];
  project.settings.twoColumn = true;
  const image = createImageBlock(asset.id, "临界分页图片", "span-inline");
  Object.assign(image, { heightMm: 70, fit: "cover", caption: `临界图片 ${reflow}`, reflow });
  project.chapters[0].blocks = [
    { id: "before", type: "paragraph", text: "临界前文。".repeat(130) },
    image,
    { id: "after", type: "paragraph", text: `临界后文 ${reflow}。`.repeat(12) },
  ];
  const output = resolve(`build/native-span-boundary/${reflow}`);
  mkdirSync(resolve(output, "assets"), { recursive: true });
  writeFileSync(resolve(output, "main.tex"), renderProject(project, { columnFlow: "native" }));
  writeFileSync(resolve(output, "dnd-module.sty"), readFileSync(resolve("themes/storm-isle/dnd-module.sty")));
  writeFileSync(resolve(output, "assets", assetFileName(asset, 0)), fixture);
  const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: output, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`${reflow} failed\n${result.stdout}\n${result.stderr}`);
  const log = readFileSync(resolve(output, "main.log"), "utf8");
  if (/Overfull \\[hv]box/.test(log)) throw new Error(`${reflow} has overfull box`);
  const text = spawnSync("pdftotext", ["-layout", resolve(output, "main.pdf"), "-"], { encoding: "utf8" });
  if (text.status !== 0 || !text.stdout.includes(`临界图片 ${reflow}`) || !text.stdout.includes(`临界后文 ${reflow}`)) {
    throw new Error(`${reflow} lost the image caption or following text`);
  }
  const captionIndex = text.stdout.indexOf(`临界图片 ${reflow}`);
  const afterIndex = text.stdout.indexOf(`临界后文 ${reflow}`);
  if (reflow === "allow" ? afterIndex > captionIndex : captionIndex > afterIndex) {
    throw new Error(`${reflow} did not follow its expected boundary placement order`);
  }
  console.log(`compiled ${reflow} without overflow; caption and following text present`);
}
