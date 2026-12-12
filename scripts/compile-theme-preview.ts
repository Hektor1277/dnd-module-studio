// Render the same narrative sample with a selected theme so the PDFs can be
// compared side by side. Fixture only: writes under build/theme-preview/.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { starterProject } from "../src/model";
import type { Block, Project } from "../src/model";
import { renderProject } from "../src/renderer";
import { isThemeName } from "../src/themes";
import { stageTheme } from "./theme-files";

const themeName = process.argv[2] ?? "storm-isle";
if (!isThemeName(themeName)) throw new Error(`未知主题：${themeName}`);

const root = resolve(import.meta.dirname, "..");
const out = resolve(root, "build", "theme-preview", themeName);
mkdirSync(resolve(out, "assets"), { recursive: true });

const grid = readFileSync(resolve(root, "scripts/fixtures/image-grid.png"));
const image = { id: "grid", name: "grid.png", mimeType: "image/png", dataUrl: `data:image/png;base64,${grid.toString("base64")}` };

const text = "海浪拍打礁石，灯塔照亮港湾。冒险者记录潮汐变化并寻找石阶上的线索。";
const blocks: Block[] = [
  { id: "h1", type: "heading", level: 1, text: "灯塔下的潮声", english: "Tide Beneath the Lighthouse" },
  { id: "p1", type: "paragraph", text: `${text}${text}守灯人的房间里只有一张被海水浸透的地图，地图上圈出了岛屿北侧的一处旧码头。` },
  { id: "read", type: "callout", variant: "readAloud", title: "朗读文本", text: "潮水退去后，石阶尽头露出一扇刻着蓝色火花的门。门后传来低沉的潮声。", span: "column", placement: "here" },
  { id: "h2", type: "heading", level: 2, text: "失踪的守塔人", english: "The Missing Keeper" },
  { id: "p2", type: "paragraph", text: `${text}${text}` },
  { id: "note", type: "callout", variant: "dmNote", title: "DM 提示", text: "如果队伍忽略地图，可以让海鸥叼来一枚刻着同样符号的铜片。", span: "column", placement: "here" },
  { id: "important", type: "callout", variant: "important", title: "重要信息", text: "队伍第一次调查码头时，所有角色都能发现同一串新鲜脚印。", span: "column", placement: "here" },
  { id: "warning", type: "callout", variant: "warning", title: "警告", text: "潮水上涨后，旧码头的下层通道会被完全淹没。", span: "column", placement: "here" },
  { id: "story", type: "callout", variant: "story", title: "故事旁白", text: "很久以前，一条红龙在剑湾上下肆虐，三头金属龙将她囚禁在海床之下。", span: "column", placement: "here" },
  { id: "h3", type: "heading", level: 3, text: "潮汐哨兵", english: "Tide Sentinel" },
  { id: "stat", type: "statBlock", name: "潮汐哨兵", english: "Tide Sentinel", creatureType: "大型构装体，无阵营", lines: [{ label: "护甲等级", value: "15（天然护甲）" }, { label: "生命值", value: "27（5d10）" }, { label: "速度", value: "30 尺，游泳 30 尺" }], abilities: [{ label: "力量", value: "15（+2）" }, { label: "敏捷", value: "12（+1）" }, { label: "体质", value: "14（+2）" }, { label: "智力", value: "8（-1）" }, { label: "感知", value: "10（+0）" }, { label: "魅力", value: "9（-1）" }], actions: [{ name: "动作", text: "近战武器攻击：命中 +4，触及 5 尺，单一目标。" }, { name: "多重攻击 Multiattack", text: "潮汐哨兵可以进行两次攻击。" }], span: "column" },
  { id: "table", type: "table", headers: ["线索", "发现方式"], rows: [["潮湿的地图", "调查守灯人的房间"], ["铜制徽记", "与港口居民交谈"], ["蓝色火花", "在旧码头进行察觉检定"]], span: "column" },
  { id: "divider", type: "divider", color: "gold", thicknessPt: 1, style: "fade-both" },
  { id: "list", type: "list", ordered: false, items: ["调查守灯人的房间", "检查旧码头的脚印", "与港口居民交谈"] },
  { id: "image", type: "image", assetId: image.id, caption: "旧码头示意图", layout: "column-inline", span: "column" } as unknown as Block,
  { id: "p3", type: "paragraph", text: `${text}${text}${text}` },
];

const project: Project = structuredClone(starterProject);
project.id = `theme-preview-${themeName}`;
project.title = "风暴湾的余烬";
project.subtitle = "Stormbay Embers";
project.author = "D&D Module Studio";
project.version = "1.0";
project.settings.theme = themeName;
project.assets = [image];
project.chapters = [
  { id: "c1", title: "第一章：灯塔下的潮声", english: "Tide Beneath the Lighthouse", blocks },
  { id: "c2", title: "第二章：旧码头", english: "The Old Pier", blocks: [
    { id: "p4", type: "paragraph", text: `${text}${text}${text}${text}旧码头的木桩像一排折断的牙齿。` },
    { id: "read2", type: "callout", variant: "readAloud", title: "朗读文本", text: "海雾散去时，你们看见一艘半沉的渡船停在码头尽头。", span: "full", placement: "here" },
    { id: "p5", type: "paragraph", text: `${text}${text}` },
  ] },
];

stageTheme(themeName, out, root);
writeFileSync(resolve(out, "main.tex"), renderProject(project));
writeFileSync(resolve(out, "assets", "grid.png"), grid);

const compiled = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: out, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
writeFileSync(resolve(out, "compile.log"), `${compiled.stdout ?? ""}${compiled.stderr ?? ""}`);
if (compiled.status !== 0) {
  console.error((compiled.stdout ?? "").slice(-4000));
  console.error("latexmk failed");
  process.exit(compiled.status ?? 1);
}
const log = readFileSync(resolve(out, "main.log"), "utf8");
const overfull = log.match(/Overfull \\[vh]box/g) ?? [];
const errors = log.match(/^! /gm) ?? [];
console.log(`theme=${themeName} overfull=${overfull.length} errors=${errors.length}`);
if (overfull.length || errors.length) {
  console.error(overfull.slice(0, 5).join("\n"));
  console.error(errors.slice(0, 5).join("\n"));
  process.exit(1);
}
const pdfInfo = spawnSync("pdfinfo", ["main.pdf"], { cwd: out, encoding: "utf8" });
const pages = /Pages:\s+(\d+)/.exec(pdfInfo.stdout)?.[1] ?? "?";
console.log(`pages=${pages} pdf=${resolve(out, "main.pdf")}`);
for (const page of Array.from({ length: Number(pages) }, (_, index) => index + 1)) {
  const rendered = spawnSync("pdftoppm", ["-f", String(page), "-l", String(page), "-singlefile", "-r", "110", "-png", "main.pdf", `page-${String(page).padStart(2, "0")}`], { cwd: out, encoding: "utf8" });
  if (rendered.status !== 0) throw new Error(`render page ${page} failed`);
}
console.log(`page images written under ${out}`);
