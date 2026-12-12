import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { renderProject } from "../src/renderer";
import type { Project } from "../src/model";

const root = resolve("build/tall-full-table");
const baseline = process.argv.includes("--baseline");
const short = process.argv.includes("--short");
const outputRoot = resolve(root, baseline ? "baseline" : short ? "ordinary" : "verified");
mkdirSync(outputRoot, { recursive: true });

const longCell = Array.from({ length: 42 }, (_, index) =>
  `LOG${String(index + 1).padStart(2, "0")} 守灯人逐次记下潮位、风向与钟声。调查队应比对泊位记录和石阶刻痕，确认哪些证词对应同一次夜潮；若记录互相矛盾，先核对日期，再向值夜船工询问。`
).join("\n");

for (const pageSize of ["A4", "letter"] as const) {
  for (const twoColumn of [false, true]) {
    const mode = `${pageSize.toLowerCase()}-${twoColumn ? "native" : "single"}`;
    const dir = resolve(outputRoot, mode);
    mkdirSync(dir, { recursive: true });
    const project: Project = {
      schemaVersion: 1,
      id: `tall-full-table-${mode}`,
      title: "雾港潮汐调查",
      subtitle: "Tide Ledger",
      settings: { pageSize, language: "zh-CN", twoColumn, theme: "storm-isle", headingNumbering: false },
      assets: [],
      updatedAt: "2026-12-05T00:00:00.000Z",
      chapters: [{ id: "chapter-1", title: "档案：守灯人的航海日志", english: "The Lantern Keeper's Ledger", blocks: [
        { id: "intro", type: "paragraph", text: "调查队从潮湿的档案柜中找到一份航海日志。下表记录了三个线索，第二条含连续四十二段原始记录。" },
        { id: "table", type: "table", span: "full", caption: "潮汐与证词核对表", headers: ["TIDE_ID 编号", "现场记录"], rows: [
          ["ROW001", "旧码头的钟声比港口报时早一刻。"],
          ["ROW002", short ? "守灯人记录了短暂的风向变化，并请调查队核对潮位。" : longCell],
          ["ROW003", "船工在退潮后发现通向灯塔的脚印。"],
        ] },
        { id: "after", type: "paragraph", text: "AFTERTABLE 调查队读完全部日志，再去灯塔核对钟楼的机械计时。" },
      ] }],
    };
    writeFileSync(resolve(dir, "project.json"), JSON.stringify(project, null, 2), "utf8");
    writeFileSync(resolve(dir, "main.tex"), renderProject(project, twoColumn ? { columnFlow: "native" } : {}), "utf8");
    writeFileSync(resolve(dir, "dnd-module.sty"), readFileSync(resolve("themes/storm-isle/dnd-module.sty")));
    const latex = spawnSync("latexmk", ["-g", "-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: dir, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
    if (latex.status !== 0) throw new Error(`${mode} XeLaTeX failed:\n${latex.stdout}\n${latex.stderr}`);
    const extracted = spawnSync("pdftotext", ["-enc", "UTF-8", "-layout", "main.pdf", "-"], { cwd: dir, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
    if (extracted.status !== 0) throw new Error(`${mode} pdftotext failed`);
    const text = extracted.stdout;
    const tokens = ["TIDE_ID", "ROW001", "ROW002", "ROW003", "AFTERTABLE", ...Array.from({ length: short ? 0 : 42 }, (_, index) => `LOG${String(index + 1).padStart(2, "0")}`)];
    const counts = Object.fromEntries(tokens.map(token => [token, (text.match(new RegExp(token, "g")) ?? []).length]));
    const info = spawnSync("pdfinfo", ["main.pdf"], { cwd: dir, encoding: "utf8" });
    const pages = Number(info.stdout.match(/^Pages:\s+(\d+)/m)?.[1] ?? 0);
    const log = readFileSync(resolve(dir, "main.log"), "utf8");
    const overfull = log.match(/Overfull \\[hv]box \([^\n]+/g) ?? [];
    const measured = [...log.matchAll(/DND-FULL-TABLE-MEASURE height=([\d.]+)pt, limit=([\d.]+)pt/g)].map(match => ({ heightPt: Number(match[1]), limitPt: Number(match[2]) }));
    const branch = log.includes("DND-FULL-TABLE-OVERFLOW") ? "overflow" : log.includes("DND-FULL-TABLE-ORDINARY") ? "ordinary" : "missing";
    const bbox = spawnSync("pdftotext", ["-enc", "UTF-8", "-bbox-layout", "main.pdf", "-"], { cwd: dir, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
    if (bbox.status !== 0) throw new Error(`${mode} bbox extraction failed`);
    const positions: Record<string, Array<{ page: number; xMin: number; yMin: number; yMax: number; pageHeight: number }>> = Object.fromEntries(tokens.map(token => [token, []]));
    let page = 0;
    for (const match of bbox.stdout.matchAll(/<page\b[^>]*height="([\d.]+)"[^>]*>([\s\S]*?)<\/page>/g)) {
      page += 1;
      const pageHeight = Number(match[1]);
      for (const word of match[2].matchAll(/<word\b[^>]*xMin="([\d.]+)"[^>]*yMin="([\d.]+)"[^>]*yMax="([\d.]+)"[^>]*>([^<]*)<\/word>/g)) {
        const token = word[4];
        if (token in positions) positions[token].push({ page, xMin: Number(word[1]), yMin: Number(word[2]), yMax: Number(word[3]), pageHeight });
      }
    }
    const sequence = ["ROW001", "ROW002", ...Array.from({ length: short ? 0 : 42 }, (_, index) => `LOG${String(index + 1).padStart(2, "0")}`), "ROW003", "AFTERTABLE"];
    const ordered = sequence.every((token, index) => index === 0 ||
      positions[sequence[index - 1]]?.[0] && positions[token]?.[0] &&
      (positions[sequence[index - 1]][0].page < positions[token][0].page ||
        positions[sequence[index - 1]][0].page === positions[token][0].page &&
        ((sequence[index - 1] === "ROW002" && token === "LOG01" && positions[sequence[index - 1]][0].xMin < positions[token][0].xMin) ||
          positions[sequence[index - 1]][0].yMin < positions[token][0].yMin ||
          Math.abs(positions[sequence[index - 1]][0].yMin - positions[token][0].yMin) < 2 && positions[sequence[index - 1]][0].xMin < positions[token][0].xMin)));
    const inBounds = Object.values(positions).flat().every(position => position.yMin >= 40 && position.yMax <= position.pageHeight - 40);
    const tablePages = [...new Set(["ROW001", "ROW002", "ROW003", ...Array.from({ length: short ? 0 : 42 }, (_, index) => `LOG${String(index + 1).padStart(2, "0")}`)].flatMap(token => positions[token].map(position => position.page)))].sort((a, b) => a - b);
    const headerRepeated = tablePages.every(tablePage => positions.TIDE_ID.some(position => position.page === tablePage));
    const leftColumn = positions.ROW001[0] && positions.ROW002[0] && positions.ROW003[0] && positions.LOG01?.[0]
      ? positions.ROW001[0].xMin < positions.LOG01[0].xMin && positions.ROW002[0].xMin < positions.LOG01[0].xMin && positions.ROW003[0].xMin < positions.LOG01[0].xMin
      : true;
    const result = { mode, pages, measured, branch, counts, positions, tablePages, headerRepeated, leftColumn, ordered, inBounds, overfull };
    writeFileSync(resolve(dir, "result.json"), JSON.stringify(result, null, 2), "utf8");
    const badCounts = Object.entries(counts).filter(([token, count]) => token === "ROW002" || token === "TIDE_ID" ? count < 1 : count !== 1);
    console.log(JSON.stringify({ mode, pages, measured: measured[0], branch, badCounts, tablePages, headerRepeated, leftColumn, ordered, inBounds, overfull: overfull.length }));
    if (!baseline && (badCounts.length || !headerRepeated || !leftColumn || !ordered || !inBounds || overfull.length || branch !== (short ? "ordinary" : "overflow"))) throw new Error(`${mode} content, geometry or branch verification failed`);
  }
}
