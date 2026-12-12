// Reproducible sizing probe for over-tall single-column components.
//
// Retained as the reproduction harness for the overfull root cause: it renders
// each case with the real renderer and compiles it, reporting overfull and page
// counts. It compiles with `latexmk` on purpose — a single `xelatex` pass is NOT
// reproducible for these inputs (byte-identical sources landed in both a 4-page
// overfull state and a 3-page clean state), so a single pass must never be used to
// judge this rule. See docs/COMPONENT-FLOW-AUDIT.md.
//
// Each case is compiled twice from identical input as a repeatability check.
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { starterProject } from "../src/model";
import { renderProject } from "../src/renderer";
import type { StatBlock, Block } from "../src/model";

const root = resolve(import.meta.dirname, "..");
const work = join(root, "build", "agent-sizing-probe");
rmSync(work, { recursive: true, force: true });

const paragraph =
  "潮雾沿着旧码头的木桩缓慢上升。冒险者需要记录潮汐变化、辨认石阶上的符号，并在每次调查后决定是否继续向灯塔深处前进。这个段落刻意较长，用于观察字体度量、组件间距和跨页流动，而不是复刻某一页的固定坐标。";

const actions = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    name: `潮汐动作 ${i + 1}`,
    text: `该动作会改变场景中的水位和能见度。${paragraph}成功时队伍可以获得新的线索，失败时则需要承担额外的风险。`,
  }));

const longStat = (): StatBlock => ({
  id: "stat",
  type: "statBlock",
  name: "长篇潮汐守卫",
  english: "Extended Tide Warden",
  creatureType: "大型元素，无阵营",
  lines: [
    { label: "护甲等级", value: "17（天然护甲）" },
    { label: "生命值", value: "168（16d10+80）" },
    { label: "速度", value: "30 尺，游泳 60 尺" },
    { label: "感官", value: "黑暗视觉 60 尺，被动察觉 16" },
  ],
  abilities: [
    { label: "力量", value: "20（+5）" },
    { label: "敏捷", value: "12（+1）" },
    { label: "体质", value: "20（+5）" },
    { label: "智力", value: "10（+0）" },
    { label: "感知", value: "14（+2）" },
    { label: "魅力", value: "11（+0）" },
  ],
  actions: actions(7),
  span: "column",
});

const longCallout = (): Block => ({
  id: "callout",
  type: "callout",
  variant: "readAloud",
  title: "长朗读文本",
  text: Array.from({ length: 8 }, (_, i) => `第 ${i + 1} 段：${paragraph}`).join("\n\n"),
  span: "column",
  placement: "here",
});

const intro: Block = { id: "p1", type: "paragraph", text: paragraph };
const outro: Block = { id: "p3", type: "paragraph", text: paragraph };
const heading = (text: string): Block => ({ id: "h1", type: "heading", level: 1, text });

const cases: Record<string, Block[]> = {
  "tall-callout + tall-stat": [heading("长提示框与分页"), intro, longCallout(), outro, longStat()],
  "tall-stat only": [heading("仅长资料块"), intro, longStat(), outro],
  "tall-callout only": [heading("仅长提示框"), intro, longCallout(), outro],
};

const REPEATS = 2;
const rows: Array<Record<string, unknown>> = [];

for (const [caseName, blocks] of Object.entries(cases)) {
  const project = structuredClone(starterProject);
  project.title = caseName;
  project.settings.twoColumn = true;
  project.chapters = [{ id: "c1", title: "测试", blocks }];
  const tex = renderProject(project);

  for (let run = 1; run <= REPEATS; run++) {
    const dir = join(work, `${caseName.replace(/[^\w]+/g, "_")}__run${run}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "main.tex"), tex, "utf8");
    writeFileSync(join(dir, "dnd-module.sty"), readFileSync(join(root, "themes", "storm-isle", "dnd-module.sty")));
    spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "main.tex"], {
      cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
    });
    const log = existsSync(join(dir, "main.log")) ? readFileSync(join(dir, "main.log"), "utf8") : "";
    const sizes = (log.match(/Overfull \\vbox \(([0-9.]+)pt/g) ?? []).map((m) => Number(/\(([0-9.]+)pt/.exec(m)[1]));
    let pages = "-";
    if (existsSync(join(dir, "main.pdf"))) {
      const info = spawnSync("pdfinfo", [join(dir, "main.pdf")], { encoding: "utf8" });
      pages = /Pages:\s*(\d+)/.exec(info.stdout ?? "")?.[1] ?? "?";
    }
    rows.push({ case: caseName, run, vbox: sizes.length, maxPt: sizes.length ? Math.max(...sizes).toFixed(2) : "", pages });
  }
}

const pad = (s: unknown, n: number) => String(s).padEnd(n);
console.log(`${pad("case", 26)}${pad("run", 5)}${pad("vbox", 6)}${pad("maxPt", 10)}${pad("pages", 7)}`);
for (const r of rows) {
  console.log(`${pad(r.case, 26)}${pad(r.run, 5)}${pad(r.vbox, 6)}${pad(r.maxPt, 10)}${pad(r.pages, 7)}`);
}
console.log("\nrepeatability:");
const byCase = new Map<string, string[]>();
for (const r of rows) {
  const key = String(r.case);
  if (!byCase.has(key)) byCase.set(key, []);
  byCase.get(key)!.push(`${r.vbox}/${r.pages}`);
}
for (const [key, values] of byCase) {
  console.log(`  ${pad(key, 26)}${values.join("  ")}   ${new Set(values).size === 1 ? "stable" : "UNSTABLE"}`);
}
