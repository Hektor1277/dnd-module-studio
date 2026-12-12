// A/B comparison fixture for the over-tall single-column stat block rule.
//
// The open design question is whether an over-tall single-column stat block
// should (A) stay in the column flow and split at the column tail, or (B) start
// on a fresh page. Both variants are generated from an identical project so the
// only difference is the rule under test.
//
// Boundary cases, chosen so the two rules differ where it matters:
//   1  baseline: a short stat block that fits its column under either rule
//   2  the deciding case: an over-tall block arriving when little column space
//      remains, with following body text to show the knock-on effect
//   3  two over-tall blocks in sequence
//   4  an over-tall block whose trailing paragraph is short
//
// Kept as a boundary fixture for component sizing. The placement toggle it used
// to exercise was retired: only an over-tall stat block needs a fresh page, and
// that rule is now unconditional. See docs/COMPONENT-FLOW-AUDIT.md.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { starterProject } from "../src/model";
import { renderProject } from "../src/renderer";
import type { StatBlock } from "../src/model";

const variant = "component-sizing";
const compact = false;

const action = (n: number, repeats = 6) => ({
  name: `动作 ${n}`,
  text: "该动作会改变场景中的水位和能见度，并迫使队伍重新评估退路。".repeat(repeats),
});
const lines = [
  { label: "护甲等级", value: "17（天然护甲）" },
  { label: "生命值", value: "168（16d10+80）" },
  { label: "速度", value: "30 尺，游泳 60 尺" },
  { label: "感官", value: "黑暗视觉 60 尺，被动察觉 16" },
];
const abilities = [
  { label: "力量", value: "20（+5）" },
  { label: "敏捷", value: "12（+1）" },
  { label: "体质", value: "20（+5）" },
  { label: "智力", value: "10（+0）" },
  { label: "感知", value: "14（+2）" },
  { label: "魅力", value: "11（+0）" },
];
const stat = (id: string, name: string, english: string, actionCount: number, repeats: number): StatBlock => ({
  id,
  type: "statBlock",
  name,
  english,
  creatureType: "大型元素，无阵营",
  lines,
  abilities,
  actions: Array.from({ length: actionCount }, (_, index) => action(index + 1, repeats)),
  span: "column",
});

const body =
  "潮雾沿着旧码头的木桩缓慢上升。冒险者需要记录潮汐变化、辨认石阶上的符号，并在每次调查后决定是否继续向灯塔深处前进。";

const project = structuredClone(starterProject);
project.title = `栏尾取舍对比 ${variant}`;
project.subtitle = compact ? "Variant A: split at the column tail" : "Variant B: fresh page";
project.settings.twoColumn = true;

project.chapters = [
  {
    id: "boundary-1",
    title: "边界一：能容纳的短资料块",
    blocks: [
      { id: "b1-p1", type: "paragraph", text: `${body}这一段用于占据栏首空间，观察规则对正常组件的干扰。` },
      stat("b1-stat", "短潮汐守卫", "Short Tide Warden", 1, 2),
      { id: "b1-p2", type: "paragraph", text: `${body}资料块之后的正文继续沿用当前栏流。` },
    ],
  },
  {
    id: "boundary-2",
    title: "边界二：剩余空间不足的超高资料块",
    blocks: [
      { id: "b2-p1", type: "paragraph", text: `${body}${body}这一段刻意占满当前栏的大部分高度，使随后的资料块只剩很少空间，是两种取舍差异最明显的位置。` },
      stat("b2-stat", "长篇潮汐守卫", "Extended Tide Warden", 7, 6),
      { id: "b2-p2", type: "paragraph", text: `${body}资料块之后的正文位置同样受这条规则影响。` },
    ],
  },
  {
    id: "boundary-3",
    title: "边界三：连续两个超高资料块",
    blocks: [
      { id: "b3-p1", type: "paragraph", text: `${body}连续两个超高资料块用于观察组件之间的留白累计。` },
      stat("b3-stat-a", "第一个潮汐守卫", "First Tide Warden", 6, 6),
      stat("b3-stat-b", "第二个潮汐守卫", "Second Tide Warden", 6, 6),
      { id: "b3-p2", type: "paragraph", text: `${body}连续组件之后的正文。` },
    ],
  },
  {
    id: "boundary-4",
    title: "边界四：超高资料块后仅一段短正文",
    blocks: [
      { id: "b4-p1", type: "paragraph", text: `${body}末尾只跟随一段很短的正文，用于观察规则是否会把短正文单独留在一页。` },
      stat("b4-stat", "收尾潮汐守卫", "Closing Tide Warden", 7, 6),
      { id: "b4-p2", type: "paragraph", text: "只有这一小段正文跟随在超长资料块之后。" },
    ],
  },
  {
    // The extreme case: a component so tall it exceeds a full column on its own,
    // which is where the two rules diverge most.
    id: "boundary-5",
    title: "边界五：极端超长资料块（超过整栏高度）",
    blocks: [
      { id: "b5-p1", type: "paragraph", text: `${body}这一段用于占据栏首，使极端超长资料块从栏中段开始。` },
      stat("b5-stat", "极长潮汐守卫", "Extremely Long Tide Warden", 10, 10),
      { id: "b5-p2", type: "paragraph", text: `${body}极端组件之后的正文。` },
    ],
  },
];

const dir = resolve("build/column-tail-comparison", variant);
mkdirSync(dir, { recursive: true });
writeFileSync(resolve(dir, "project.json"), JSON.stringify(project, null, 2));
writeFileSync(resolve(dir, "main.tex"), renderProject(project));
writeFileSync(resolve(dir, "dnd-module.sty"), readFileSync("themes/storm-isle/dnd-module.sty"));
const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], {
  cwd: dir,
  encoding: "utf8",
  maxBuffer: 32 * 1024 * 1024,
});
if (result.status !== 0) throw new Error(result.stdout + result.stderr);

const log = readFileSync(resolve(dir, "main.log"), "utf8");
const overfullVbox = (log.match(/Overfull \\vbox/g) ?? []).length;
const overfullHbox = (log.match(/Overfull \\hbox/g) ?? []).length;
const pageCount = /Pages:\s*(\d+)/.exec(
  spawnSync("pdfinfo", [resolve(dir, "main.pdf")], { encoding: "utf8" }).stdout ?? "",
)?.[1];
console.log(`variant=${variant} rule=${compact ? "compact (split at column tail)" : "fresh page"}`);
console.log(`pages=${pageCount} overfullVbox=${overfullVbox} overfullHbox=${overfullHbox}`);
console.log(`output=${dir}`);
