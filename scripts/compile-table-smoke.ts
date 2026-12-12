import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { renderProject } from "../src/renderer";
import type { Project } from "../src/model";

const outputDir = resolve("build/table-smoke");
mkdirSync(outputDir, { recursive: true });
const project: Project = {
  schemaVersion: 1, id: "table-smoke", title: "表格组件验证", subtitle: "Table Smoke Test",
  settings: { pageSize: "A4", language: "zh-CN", twoColumn: true, theme: "storm-isle", headingNumbering: false }, assets: [], updatedAt: new Date().toISOString(),
  chapters: [{ id: "chapter-1", title: "附录：表格", english: "Tables", blocks: [
    { id: "heading", type: "heading", level: 1, text: "线索与发现方式" },
    { id: "intro", type: "paragraph", text: "表格应保留清晰的标题行、稳定的列宽和交替行底色，并在内容较长时保持可读。" },
    { id: "table", type: "table", headers: ["线索", "发现方式", "难度"], rows: [["潮湿的地图", "调查守灯人的房间", "普通"], ["铜制徽记", "与港口居民交谈", "简单"], ["蓝色火花", "在旧码头进行察觉检定", "困难"], ["沉船日志", "搜索半沉渡船", "普通"]], span: "full" },
    { id: "after", type: "paragraph", text: "表格之后继续回到双栏正文流。" },
  ] }],
};
for (const span of ["column", "full"] as const) {
const table = project.chapters[0].blocks.find(block => block.type === "table");
if (table?.type !== "table") throw new Error("Missing table fixture");
table.span = span;
const targetDir = resolve(outputDir, span);
mkdirSync(targetDir, { recursive: true });
writeFileSync(resolve(targetDir, "main.tex"), renderProject(project), "utf8");
writeFileSync(resolve(targetDir, "dnd-module.sty"), readFileSync(resolve("themes/storm-isle/dnd-module.sty")));
const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: targetDir, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
process.stdout.write(result.stdout ?? ""); process.stderr.write(result.stderr ?? "");
if (result.status !== 0) process.exit(result.status ?? 1);
console.log(`compiled table smoke PDF to ${resolve(targetDir, "main.pdf")}`);

}
