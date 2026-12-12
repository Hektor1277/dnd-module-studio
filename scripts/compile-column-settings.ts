import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { starterProject } from "../src/model";
import { renderProject } from "../src/renderer";

for (const mode of ["column", "full", "single-page"] as const) {
  const project = structuredClone(starterProject);
  project.title = "栏宽设置验证";
  project.settings.twoColumn = mode !== "single-page";
  const span = mode === "full" ? "full" : "column";
  project.chapters = [{ id: "chapter", title: "提示框与生物资料", blocks: [
    { id: "intro", type: "paragraph", text: "以下组件应遵循页面单双栏设置以及各自的栏宽选择。" },
    { id: "callout", type: "callout", variant: "readAloud", title: "朗读文本", text: "海浪拍打礁石，远处的灯塔照亮港湾。", span, placement: "here" },
    { id: "stat", type: "statBlock", name: "灯塔守卫", english: "Lighthouse Guard", span,
      lines: [{ label: "护甲等级", value: "14" }, { label: "生命值", value: "22" }],
      abilities: [{ label: "力量", value: "14 (+2)" }, { label: "敏捷", value: "12 (+1)" }],
      actions: [{ name: "长矛", text: "近战武器攻击：命中 +4，触及 5 尺，一个目标。命中：5 点穿刺伤害。" }] },
    { id: "after", type: "paragraph", text: "组件之后的正文继续使用当前页面栏数。" },
  ] }];
  const dir = resolve("build/column-settings", mode);
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, "project.json"), JSON.stringify(project));
  writeFileSync(resolve(dir, "main.tex"), renderProject(project));
  writeFileSync(resolve(dir, "dnd-module.sty"), readFileSync("themes/storm-isle/dnd-module.sty"));
  const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: dir, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stdout + result.stderr);
  console.log(`Compiled ${mode}: ${dir}`);
}
