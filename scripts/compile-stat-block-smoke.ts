import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { renderProject } from "../src/renderer";
import type { Project } from "../src/model";

const root = resolve(".");
const outputDir = resolve(root, "build/stat-block-smoke");
mkdirSync(outputDir, { recursive: true });
const project: Project = {
  schemaVersion: 1,
  id: "stat-block-smoke",
  title: "生物资料组件验证",
  subtitle: "Creature Block Smoke Test",
  settings: { pageSize: "A4", language: "zh-CN", twoColumn: true, theme: "storm-isle", headingNumbering: false },
  assets: [],
  updatedAt: new Date().toISOString(),
  chapters: [{ id: "chapter-1", title: "附录：生物", english: "Creatures", blocks: [
    { id: "heading-1", type: "heading", level: 1, text: "生物资料组件" },
    { id: "intro", type: "paragraph", text: "这个页面用于验证官方风格的生物资料块在不同内容长度下的表现。" },
    { id: "stat-1", type: "statBlock", name: "潮汐哨兵", english: "Tide Sentinel", creatureType: "大型构装体，无阵营", lines: [{ label: "护甲等级", value: "15（天然护甲）" }, { label: "生命值", value: "27（5d10）" }, { label: "速度", value: "30 尺，游泳 30 尺" }], abilities: [{ label: "力量", value: "15（+2）" }, { label: "敏捷", value: "12（+1）" }, { label: "体质", value: "14（+2）" }, { label: "智力", value: "8（-1）" }, { label: "感知", value: "10（+0）" }, { label: "魅力", value: "9（-1）" }], actions: [{ name: "动作", text: "近战武器攻击：命中 +4，触及 5 尺，单一目标。伤害 8（1d8+3）点钝击伤害。" }], span: "column" },
    { id: "after", type: "paragraph", text: "资料块之后的正文仍应恢复为双栏流式排版。" },
  ] }],
};
writeFileSync(resolve(outputDir, "main.tex"), renderProject(project), "utf8");
writeFileSync(resolve(outputDir, "dnd-module.sty"), readFileSync(resolve(root, "themes/storm-isle/dnd-module.sty")));
const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: outputDir, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
process.stdout.write(result.stdout ?? "");
process.stderr.write(result.stderr ?? "");
if (result.status !== 0) process.exit(result.status ?? 1);
console.log(`compiled stat block smoke PDF to ${resolve(outputDir, "main.pdf")}`);
