import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { assetFileName, createImageBlock, starterProject } from "../src/model";
import { renderProject } from "../src/renderer";
import App from "../src/App";

const outputDir = resolve("build/style-suite");
mkdirSync(resolve(outputDir, "assets"), { recursive: true });
const image = {
  id: "style-suite-image",
  name: "style-suite.png",
  mimeType: "image/png",
  dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAAAoCAIAAADBrGu+AAAAXUlEQVR4nNXOMREAIBDAsFI5WEIE/jdE/MA1CrL2uZRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMRJnMT5OzD1AJJKAUSre6XjAAAAAElFTkSuQmCC",
};
const project = structuredClone(starterProject);
project.id = "style-suite";
project.title = "官方风格组件验收";
project.subtitle = "Official Style Component Suite";
project.settings.includeTableOfContents = true;
project.settings.includeHeadingEntries = true;
project.assets = [image];
project.chapters[0].openingImageAssetId = image.id;
project.chapters[0].blocks = [
  { id: "suite-heading", type: "heading", level: 1, text: "组件组合验收", english: "Component Suite" },
  { id: "suite-intro", type: "paragraph", text: "这一页将正文、提示框、生物资料块、表格和图片预设放在同一个流式项目中，验证组件之间的组合关系。" },
  { id: "suite-callout", type: "callout", variant: "readAloud", title: "朗读文本", text: "潮水退去后，石阶尽头露出一扇刻着蓝色火花的门。", span: "column", placement: "here" },
  { ...createImageBlock(image.id, "半页插图", "half-page"), id: "suite-image", scalePercent: 72, maxHeight: 70 },
  { id: "suite-stat", type: "statBlock", name: "潮汐哨兵", english: "Tide Sentinel", creatureType: "大型构装体，无阵营", lines: [{ label: "护甲等级", value: "15（天然护甲）" }, { label: "生命值", value: "27（5d10）" }, { label: "速度", value: "30 尺，游泳 30 尺" }], abilities: [{ label: "力量", value: "15（+2）" }, { label: "敏捷", value: "12（+1）" }, { label: "体质", value: "14（+2）" }, { label: "智力", value: "8（-1）" }, { label: "感知", value: "10（+0）" }, { label: "魅力", value: "9（-1）" }], actions: [{ name: "动作", text: "近战武器攻击：命中 +4，触及 5 尺，单一目标。" }], span: "column" },
  { id: "suite-table", type: "table", headers: ["线索", "发现方式"], rows: [["潮湿的地图", "调查守灯人的房间"], ["铜制徽记", "与港口居民交谈"], ["蓝色火花", "在旧码头进行察觉检定"]], span: "column" },
  { id: "suite-end", type: "paragraph", text: "组件之后继续使用双栏正文流，内容变化时由主题负责分页。" },
];
writeFileSync(resolve(outputDir, "main.tex"), renderProject(project), "utf8");
writeFileSync(resolve(outputDir, "dnd-module.sty"), readFileSync(resolve("themes/storm-isle/dnd-module.sty")));
writeFileSync(resolve(outputDir, "assets", assetFileName(image, project.assets.indexOf(image))), Buffer.from(image.dataUrl.split(",")[1], "base64"));
const previewCss = readFileSync(resolve("src/styles.css"), "utf8");
const previewPath = resolve("outputs/ui-smoke/style-suite-preview.html");
mkdirSync(resolve("outputs/ui-smoke"), { recursive: true });
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => key === "dnd-module-studio-project-v1" ? JSON.stringify(project) : null } });
writeFileSync(previewPath, `<!doctype html><html><head><meta charset="utf-8"><style>${previewCss}</style></head><body>${renderToStaticMarkup(React.createElement(App))}</body></html>`, "utf8");
const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: outputDir, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
process.stdout.write(result.stdout ?? ""); process.stderr.write(result.stderr ?? "");
if (result.status !== 0) process.exit(result.status ?? 1);
const pdfText = spawnSync("pdftotext", ["-enc", "UTF-8", "main.pdf", "-"], { cwd: outputDir, encoding: "utf8" });
if (pdfText.status !== 0) throw new Error("Cannot inspect the style-suite PDF");
const pagesWithStat = pdfText.stdout.split("\f").filter(page => page.includes("潮汐哨兵"));
if (pagesWithStat.length !== 1 || (pagesWithStat[0].match(/潮汐哨兵/g) ?? []).length !== 1 || !pagesWithStat[0].includes("单一目标")) {
  throw new Error("Short stat block split or clipped after the wide image");
}
if (/Overfull \\vbox/.test(readFileSync(resolve(outputDir, "main.log"), "utf8"))) throw new Error("Vertical overflow in the style-suite PDF");
for (const page of [1, 3]) {
  const rendered = spawnSync("pdftoppm", ["-singlefile", "-f", String(page), "-l", String(page), "-scale-to", "1200", "-png", "main.pdf", `page-${page}`], { cwd: outputDir, encoding: "utf8" });
  if (rendered.status !== 0) throw new Error(`Style-suite page ${page} screenshot failed`);
}
console.log(`compiled style suite PDF to ${resolve(outputDir, "main.pdf")}`);
console.log(`generated same-project HTML preview at ${previewPath}`);
