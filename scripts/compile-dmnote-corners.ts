// Compile a realistic chapter containing the DM-note callout the user has been
// inspecting, then render each corner of that box at high enough resolution to see
// the marker geometry. Fixture - writes under build/ and outputs/.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { renderProject } from "../src/renderer";
import { starterProject } from "../src/model";
import type { Project, Block } from "../src/model";

const root = resolve(import.meta.dirname, "..");
const out = join(root, "build", "dmnote-corners");
mkdirSync(out, { recursive: true });

const p =
  "守灯人的房间没有打斗痕迹，只有一张被海水浸透的地图。地图上圈出了岛屿北侧的一处旧码头。";
const body =
  "冒险从一座被海雾包围的灯塔开始。疲惫的旅人来到这里寻找补给，也带来了一个不能被潮汐带走的秘密。守塔人已经失踪三天，只有一张被海水浸透的地图留在桌上。";

const blocks: Block[] = [
  { id: "h", type: "heading", level: 1, text: "灯塔下的潮声" },
  { id: "p1", type: "paragraph", text: body },
  { id: "h2", type: "heading", level: 2, text: "失踪的守塔人" },
  { id: "p2", type: "paragraph", text: p },
  {
    id: "dm",
    type: "callout",
    variant: "dmNote",
    title: "DM 提示",
    text: "如果队伍忽略地图，可以让海鸥叼来一枚刻着同样符号的铜片。",
    span: "full",
    placement: "here",
    marker: "triangle-filled",
  },
  { id: "p3", type: "paragraph", text: body },
];

// Build on the real starter project so every required field is present, then
// replace the chapter with the DM-note scenario the user is inspecting.
const project: Project = structuredClone(starterProject);
project.title = "角标核对";
project.settings.twoColumn = false;
project.chapters = [{ id: "c1", title: "灯塔下的潮声", blocks }];

writeFileSync(join(out, "main.tex"), renderProject(project));
writeFileSync(join(out, "dnd-module.sty"), readFileSync(join(root, "themes/storm-isle/dnd-module.sty")));
const r = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "main.tex"], {
  cwd: out, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
});
if (r.status !== 0) {
  process.stdout.write(r.stdout ?? "");
  process.stderr.write(r.stderr ?? "");
  console.error("latexmk failed");
  process.exit(r.status ?? 1);
}
const log = readFileSync(join(out, "main.log"), "utf8");
console.log(`pdf: overfull=${(log.match(/Overfull \\vbox/g) ?? []).length} errors=${(log.match(/^! /gm) ?? []).length}`);
console.log(join(out, "main.pdf"));
