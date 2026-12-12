import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { renderProject } from "../src/renderer";
import { starterProject } from "../src/model";

// Compile before/after documents so the short TOC label is checked in the
// generated PDF, rather than only in the React preview.
const root = resolve("build/chapter-toc");
for (const [name, tocTitle] of [["before", undefined], ["after", "灯塔潮声"]] as const) {
  const dir = resolve(root, name);
  mkdirSync(dir, { recursive: true });
  const project = structuredClone(starterProject);
  project.title = "章节目录标签验收";
  project.settings.includeTableOfContents = true;
  project.settings.includeHeadingEntries = false;
  project.settings.headingNumbering = true;
  project.chapters[0].title = "第一章：灯塔下的潮声与失踪的守灯人";
  project.chapters[0].english = "Tide Beneath the Lighthouse";
  project.chapters[0].tocTitle = tocTitle;
  project.chapters[0].blocks = project.chapters[0].blocks.map((block) => block.type === "heading"
    ? { ...block, text: "灯塔下的潮声与失踪的守灯人" }
    : block);
  writeFileSync(resolve(dir, "main.tex"), renderProject(project), "utf8");
  writeFileSync(resolve(dir, "dnd-module.sty"), readFileSync(resolve("themes/storm-isle/dnd-module.sty")));
  const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: dir, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  const compileLog = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  writeFileSync(resolve(dir, "compile.log"), compileLog);
  if (result.status !== 0) throw new Error(`Chapter TOC compilation failed: ${name}`);
  if (/Overfull \\[hv]box/.test(compileLog)) {
    throw new Error(`Chapter TOC compilation produced an overfull box: ${name}`);
  }
  const toc = readFileSync(resolve(dir, "main.toc"), "utf8");
  const pdfText = spawnSync("pdftotext", ["-enc", "UTF-8", "-layout", "main.pdf", "-"], { cwd: dir, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
  if (pdfText.status !== 0) throw new Error(`Chapter TOC PDF extraction failed: ${name}`);
  const expectedToc = tocTitle ?? "第一章：灯塔下的潮声与失踪的守灯人";
  if (!toc.includes(expectedToc) || !pdfText.stdout.includes(expectedToc) || !pdfText.stdout.includes("第一章：灯塔下的潮声与失踪的守灯人")) {
    throw new Error(`Chapter TOC label missing from ${name} output`);
  }
  if (name === "after" && toc.includes("灯塔下的潮声与失踪的守灯人")) {
    throw new Error("Short TOC label was not used in the generated .toc file");
  }
  const image = resolve("outputs/ui-smoke", `chapter-toc-${name}.png`);
  const rendered = spawnSync("pdftoppm", ["-singlefile", "-f", "2", "-l", "2", "-scale-to", "1200", "-png", resolve(dir, "main.pdf"), image.replace(/\.png$/, "")], { encoding: "utf8" });
  if (rendered.status !== 0) throw new Error(`Chapter TOC screenshot failed: ${name}`);
  console.log(`compiled chapter TOC ${name}: ${resolve(dir, "main.pdf")}`);
}
