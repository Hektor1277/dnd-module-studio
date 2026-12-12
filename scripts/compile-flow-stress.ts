import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { renderProject } from "../src/renderer";
import type { Project } from "../src/model";

const outputDir = resolve("build/flow-stress");
mkdirSync(outputDir, { recursive: true });
const paragraph = "潮雾沿着旧码头的木桩缓慢上升。冒险者需要记录潮汐变化、辨认石阶上的符号，并在每次调查后决定是否继续向灯塔深处前进。这个段落刻意较长，用于观察字体度量、组件间距和跨页流动，而不是复刻某一页的固定坐标。";
const longCallout = Array.from({ length: 4 }, (_, index) => `第 ${index + 1} 段：${paragraph}`).join("\n\n");
const longActions = Array.from({ length: 7 }, (_, index) => ({
  name: `潮汐动作 ${index + 1}`,
  text: `该动作会改变场景中的水位和能见度。${paragraph}成功时队伍可以获得新的线索，失败时则需要承担额外的风险。`,
}));
const rows = Array.from({ length: 14 }, (_, index) => [
  `线索 ${index + 1}`,
  index % 2 ? "检查潮湿地图和港口记录" : "询问守灯人或搜索旧码头",
  index % 3 === 0 ? "困难" : index % 3 === 1 ? "普通" : "简单",
]);
const project: Project = {
  schemaVersion: 1,
  id: "flow-stress",
  title: "流式分页稳定性验收",
  subtitle: "Flow Stability Fixture",
  settings: { pageSize: "A4", language: "zh-CN", twoColumn: true, theme: "storm-isle", headingNumbering: false },
  assets: [],
  updatedAt: new Date().toISOString(),
  chapters: [{ id: "chapter-1", title: "附录：长内容验收", english: "Long Content", blocks: [
    { id: "heading", type: "heading", level: 1, text: "长提示框与分页" },
    { id: "intro", type: "paragraph", text: paragraph },
    { id: "callout", type: "callout", variant: "readAloud", title: "长朗读文本", text: longCallout, span: "column", placement: "here" },
    { id: "after-callout", type: "paragraph", text: paragraph },
    { id: "stat", type: "statBlock", name: "长篇潮汐守卫", english: "Extended Tide Warden", creatureType: "大型元素，无阵营", lines: [{ label: "护甲等级", value: "17（天然护甲）" }, { label: "生命值", value: "168（16d10+80）" }, { label: "速度", value: "30 尺，游泳 60 尺" }, { label: "感官", value: "黑暗视觉 60 尺，被动察觉 16" }], abilities: [{ label: "力量", value: "20（+5）" }, { label: "敏捷", value: "12（+1）" }, { label: "体质", value: "20（+5）" }, { label: "智力", value: "10（+0）" }, { label: "感知", value: "14（+2）" }, { label: "魅力", value: "11（+0）" }], actions: longActions, span: "column" },
    { id: "after-stat", type: "paragraph", text: paragraph },
    { id: "table-heading", type: "heading", level: 2, text: "多列线索表" },
    { id: "table", type: "table", headers: ["线索", "发现方式", "难度"], rows, span: "column" },
    { id: "after-table", type: "paragraph", text: paragraph },
  ] }],
};
writeFileSync(resolve(outputDir, "main.tex"), renderProject(project), "utf8");
writeFileSync(resolve(outputDir, "dnd-module.sty"), readFileSync(resolve("themes/storm-isle/dnd-module.sty")));
const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: outputDir, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
process.stdout.write(result.stdout ?? "");
process.stderr.write(result.stderr ?? "");
if (result.status !== 0) process.exit(result.status ?? 1);
// This fixture previously accepted any generated PDF, so an overflowing (and
// visibly clipped) column passed release verification unnoticed. The
// comprehensive fixture already fails hard on the same signal; match it here.
//
// The overfull this gate originally exposed (`Overfull \vbox (98.17934pt too
// high)` at the page-2 column break) is fixed by the renderer's fresh-page rule
// for single-column components taller than one column. See
// docs/COMPONENT-FLOW-AUDIT.md and outputs/ui-smoke/flow-stress-overfull/.
const log = readFileSync(resolve(outputDir, "main.log"), "utf8");
const overfullVbox = (log.match(/Overfull \\vbox/g) ?? []).length;
const overfullHbox = (log.match(/Overfull \\hbox/g) ?? []).length;
if (overfullVbox > 0) throw new Error(`流式分页压力夹具存在 Overfull vbox：${overfullVbox}`);
if (overfullHbox > 0) throw new Error(`流式分页压力夹具存在 Overfull hbox：${overfullHbox}`);
console.log(`compiled flow stress PDF to ${resolve(outputDir, "main.pdf")}`);
