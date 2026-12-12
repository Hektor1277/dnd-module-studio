// Render every divider variant and every callout marker to a real PDF, so the
// LaTeX changes are verified by output rather than by string assertions.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { starterProject, dividerColors, dividerStyles } from "../src/model";
import { renderProject } from "../src/renderer";
import type { Block, DividerColor, DividerStyle } from "../src/model";

const root = resolve(import.meta.dirname, "..");
const dir = join(root, "build", "divider-and-marker-proof");
mkdirSync(dir, { recursive: true });

const dividerRows: Block[] = [];
for (const color of Object.keys(dividerColors) as DividerColor[]) {
  dividerRows.push({ id: `h-${color}`, type: "heading", level: 3, text: `颜色：${dividerColors[color].label}` });
  dividerRows.push({ id: `d-${color}`, type: "divider", color, thicknessPt: 0.7, style: "solid" });
}
dividerRows.push({ id: "h-styles", type: "heading", level: 3, text: "风格（金色，1.2pt）" });
for (const style of Object.keys(dividerStyles) as DividerStyle[]) {
  dividerRows.push({ id: `s-${style}`, type: "paragraph", text: `${dividerStyles[style].label}（${style}）` });
  dividerRows.push({ id: `d-${style}`, type: "divider", color: "gold", thicknessPt: 1.2, style });
}
dividerRows.push({ id: "h-weight", type: "heading", level: 3, text: "粗细" });
for (const pt of [0.4, 0.7, 1.2, 2.4]) {
  dividerRows.push({ id: `w-${pt}`, type: "paragraph", text: `${pt}pt` });
  dividerRows.push({ id: `d-w-${pt}`, type: "divider", color: "wine", thicknessPt: pt, style: "solid" });
}

const markerRows: Block[] = [];
const markers = ["none", "circle-filled", "circle-outline", "square-filled", "square-outline", "triangle-filled", "triangle-outline"] as const;
for (const marker of markers) {
  markerRows.push({ id: `p-${marker}`, type: "paragraph", text: `角标：${marker}` });
  markerRows.push({
    id: `c-${marker}`,
    type: "callout",
    variant: "readAloud",
    title: "朗读文本",
    text: "海浪在礁石间缓慢退去，灯塔的火光照亮了一条通往悬崖的窄路。",
    span: "full",
    placement: "here",
    marker,
  });
}

const project = structuredClone(starterProject);
project.title = "分隔线与角标核对";
project.subtitle = "Divider and Marker Proof";
project.settings.twoColumn = false;
project.chapters = [
  { id: "ch1", title: "分隔线", blocks: dividerRows },
  { id: "ch2", title: "提示框角标", blocks: markerRows },
];

writeFileSync(join(dir, "project.json"), JSON.stringify(project, null, 2));
writeFileSync(join(dir, "main.tex"), renderProject(project));
writeFileSync(join(dir, "dnd-module.sty"), readFileSync(join(root, "themes", "storm-isle", "dnd-module.sty")));

const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "main.tex"], {
  cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
});
process.stdout.write(result.stdout ?? "");
process.stderr.write(result.stderr ?? "");
if (result.status !== 0) {
  console.error("latexmk failed");
  process.exit(result.status ?? 1);
}
const log = readFileSync(join(dir, "main.log"), "utf8");
const overfull = (log.match(/Overfull \\vbox/g) ?? []).length;
const errors = (log.match(/^! /gm) ?? []).length;
const info = spawnSync("pdfinfo", [join(dir, "main.pdf")], { encoding: "utf8" });
const pages = /Pages:\s*(\d+)/.exec(info.stdout ?? "")?.[1] ?? "?";
console.log(`\npages=${pages} overfullVbox=${overfull} latexErrors=${errors}`);
console.log(`output=${join(dir, "main.pdf")}`);
