// Chinese equivalent of the rpgtex Chinese comparison document, rendered with
// our official-5e strict layout for the same-content comparison.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { starterProject } from "../src/model";
import type { Block, Project } from "../src/model";
import { renderProject } from "../src/renderer";
import { stageTheme } from "./theme-files";

const root = resolve(import.meta.dirname, "..");
const out = resolve(root, "build", "official-cn-mirror");
mkdirSync(resolve(out, "assets"), { recursive: true });

const blocks: Block[] = [
  { id: "p1", type: "paragraph", text: "冒险从一座被海雾包围的灯塔开始。疲惫的旅人来到这里寻找补给，也带来了一个不能被潮汐带走的秘密。守灯人的房间里只有一张被海水浸透的地图，地图上圈出了岛屿北侧的一处旧码头。" },
  { id: "read", type: "callout", variant: "readAloud", title: "", text: "潮水退去后，石阶尽头露出一扇刻着蓝色火花的门。门后传来低沉的潮声。", span: "column", placement: "here" },
  { id: "h2", type: "heading", level: 1, text: "失踪的守塔人", english: "" },
  { id: "p2", type: "paragraph", text: "守灯人的房间没有打斗痕迹，只有一张被海水浸透的地图。地图上圈出了岛屿北侧的一处旧码头。" },
  { id: "comment", type: "callout", variant: "story", title: "重要信息", text: "队伍第一次调查码头时，所有角色都能发现同一串新鲜脚印。", span: "column", placement: "here" },
  { id: "note", type: "callout", variant: "dmNote", title: "DM 提示", text: "如果队伍忽略地图，可以让海鸥叼来一枚刻着同样符号的铜片。", span: "column", placement: "here" },
  { id: "h3", type: "heading", level: 1, text: "表格", english: "" },
  { id: "p3", type: "paragraph", text: "下表列出了调查码头时可能发现的线索。" },
  { id: "table", type: "table", headers: ["线索", "发现方式"], rows: [["潮湿的地图", "调查守灯人的房间"], ["铜制徽记", "与港口居民交谈"], ["蓝色火花", "在旧码头进行察觉检定"]], span: "column" },
  { id: "h4", type: "heading", level: 1, text: "潮汐哨兵", english: "" },
  { id: "stat", type: "statBlock", name: "潮汐哨兵", creatureType: "大型构装体，无阵营", lines: [{ label: "护甲等级", value: "15（天然护甲）" }, { label: "生命值", value: "27（5d10）" }, { label: "速度", value: "30 尺，游泳 30 尺" }], abilities: [{ label: "力量", value: "15（+2）" }, { label: "敏捷", value: "12（+1）" }, { label: "体质", value: "14（+2）" }, { label: "智力", value: "8（-1）" }, { label: "感知", value: "10（+0）" }, { label: "魅力", value: "9（-1）" }], actions: [{ name: "近战攻击", text: "近战武器攻击：命中 +4，触及 5 尺，单一目标。" }], span: "column" },
];

const project: Project = structuredClone(starterProject);
project.id = "official-cn-mirror";
project.title = "灯塔下的潮声";
project.subtitle = "Tide Beneath the Lighthouse";
project.author = "";
project.version = "";
project.settings = { ...project.settings, pageSize: "letter", theme: "official-5e", officialLayout: "strict", twoColumn: true, headingNumbering: false, includeTableOfContents: false, includeHeadingEntries: false };
project.assets = [];
project.chapters = [{ id: "chapter-1", title: "第一章：灯塔下的潮声", english: "", blocks }];

stageTheme("official-5e", out, root);
writeFileSync(resolve(out, "main.tex"), renderProject(project));
const compiled = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: out, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
writeFileSync(resolve(out, "compile.log"), `${compiled.stdout ?? ""}${compiled.stderr ?? ""}`);
if (compiled.status !== 0) {
  console.error((compiled.stdout ?? "").slice(-3000));
  process.exit(compiled.status ?? 1);
}
const log = readFileSync(resolve(out, "main.log"), "utf8");
console.log(`overfull=${(log.match(/Overfull \\[vh]box/g) ?? []).length} errors=${(log.match(/^! /gm) ?? []).length}`);
spawnSync("pdftoppm", ["-r", "130", "-png", "main.pdf", "page"], { cwd: out });
console.log(`pdf=${resolve(out, "main.pdf")}`);
