import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import JSZip from "jszip";
import { renderProject } from "../src/renderer";
import type { Project, StatBlock } from "../src/model";
import { stageTheme } from "./theme-files";

const root = resolve(import.meta.dirname, "..");
const deliverables = resolve(root, "../../deliverables/L1-stat-20261205");
mkdirSync(deliverables, { recursive: true });
const markerNames = ["L1BEGIN", "L1MIDDLE", "L1END", "L1AFTER"];

function run(command: string, args: string[], cwd: string): string {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", maxBuffer: 40 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`${command} failed (${result.status}): ${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

function makeProject(pageSize: "A4" | "letter", twoColumn: boolean, theme: "storm-isle" | "official-5e" = "storm-isle"): Project {
  const sentence = "The sentinel surveys the coast, records the tide, and warns nearby travelers of danger. ";
  const action = `L1BEGIN ${sentence.repeat(220)}L1MIDDLE ${sentence.repeat(220)}L1END`;
  const stat: StatBlock = {
    id: "long-stat", type: "statBlock", span: "full", name: "潮汐哨兵", english: "Tide Sentinel",
    creatureType: "大型构装体，无阵营",
    lines: [{ label: "护甲等级", value: "15" }, { label: "生命值", value: "90" }, { label: "速度", value: "30 尺" }],
    abilities: ["力量", "敏捷", "体质", "智力", "感知", "魅力"].map(label => ({ label, value: "12 (+1)" })),
    actions: [{ name: "潮汐警报", text: action }],
  };
  const shortStat: StatBlock = {
    ...stat, id: "short-stat", name: "礁岸信使", english: "Reef Courier",
    actions: [{ name: "传递警讯", text: "信使观察潮位，并在风暴靠近时通知附近旅人。" }],
  };
  return {
    schemaVersion: 1, id: `l1-stat-${pageSize}-${twoColumn ? "two" : "one"}`,
    title: "潮汐观察记录", subtitle: "Tide Watch", updatedAt: "2026-12-05T00:00:00.000Z",
    settings: { pageSize, language: "zh-CN", twoColumn, theme, headingNumbering: false },
    assets: [],
    chapters: [{ id: "coast", title: "海岸巡逻", english: "Coastal Patrol", blocks: [
      { id: "intro", type: "paragraph", text: "哨兵记录潮汐，向附近旅人发出警报。" },
      shortStat,
      stat,
      { id: "after", type: "paragraph", text: "L1AFTER The patrol resumes after the complete creature entry." },
    ] }],
  };
}

async function writePackage(project: Project, path: string): Promise<void> {
  const zip = new JSZip();
  zip.file("project.json", JSON.stringify({ ...project, chapters: undefined, assets: undefined, assetManifest: [] }, null, 2));
  zip.file("chapters/001-coast.json", JSON.stringify(project.chapters[0], null, 2));
  zip.file("README.txt", "Original L1 stat continuation fixture. Open the .dndproj package with the editor.");
  writeFileSync(path, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
}

const variants = [
  ["A4", false, "storm-isle"], ["A4", true, "storm-isle"],
  ["letter", false, "storm-isle"], ["letter", true, "storm-isle"],
  ["A4", true, "official-5e"],
] as const;
for (const [pageSize, twoColumn, theme] of variants) {
    const slug = `${pageSize.toLowerCase()}-${twoColumn ? "two" : "one"}-column${theme === "official-5e" ? "-official" : ""}`;
    const dir = resolve(deliverables, slug);
    mkdirSync(dir, { recursive: true });
    const project = makeProject(pageSize, twoColumn, theme);
    writeFileSync(resolve(dir, "main.tex"), renderProject(project, { columnFlow: "native", includeComments: true }));
    stageTheme(theme, dir, root);
    await writePackage(project, resolve(deliverables, `${slug}.dndproj`));
    const log = run("latexmk", ["-g", "-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], dir);
    writeFileSync(resolve(dir, "compile.log"), log);
    if (/Overfull \\[hv]box/.test(log)) throw new Error(`${slug}: TeX reported an overfull box`);
    if (twoColumn && (!log.includes("DND-STAT-WIDE short") || !log.includes("DND-STAT-WIDE long"))) {
      throw new Error(`${slug}: the short and long measured branches were not both exercised`);
    }
    const pageInfo = run("pdfinfo", ["main.pdf"], dir);
    const pages = Number(pageInfo.match(/^Pages:\s+(\d+)/m)?.[1]);
    if (pages < 3) throw new Error(`${slug}: expected a multi-page action, got ${pages} pages`);
    const text = run("pdftotext", ["-enc", "UTF-8", "-layout", "main.pdf", "-"], dir);
    const positions = markerNames.map(marker => text.indexOf(marker));
    if (positions.some(position => position < 0) || positions.some((position, i) => i > 0 && position <= positions[i - 1])) {
      throw new Error(`${slug}: missing or out-of-order markers: ${JSON.stringify(positions)}`);
    }
    const bbox = run("pdftotext", ["-bbox", "main.pdf", "-"], dir);
    const pageBoxes = [...bbox.matchAll(/<page width="([\d.]+)" height="([\d.]+)">([\s\S]*?)<\/page>/g)];
    const markerPages = markerNames.map(marker => pageBoxes.findIndex(match => match[3].includes(`>${marker}</word>`)) + 1);
    if (markerPages.some(page => page === 0) || markerPages[0] >= markerPages[2] || markerPages[2] > markerPages[3]) {
      throw new Error(`${slug}: invalid marker pages: ${markerPages.join(",")}`);
    }
    for (const marker of markerNames) {
      const match = pageBoxes.flatMap(page => [...page[3].matchAll(new RegExp(`<word xMin="([\\d.]+)" yMin="([\\d.]+)" xMax="([\\d.]+)" yMax="([\\d.]+)">${marker}</word>`, "g"))]
        .map(word => ({ word, width: Number(page[1]), height: Number(page[2]) })))[0];
      if (!match || Number(match.word[1]) < 54 || Number(match.word[2]) < 54 || Number(match.word[3]) > match.width - 54 || Number(match.word[4]) > match.height - 54) {
        throw new Error(`${slug}: ${marker} is outside the text area`);
      }
    }
    for (const page of pageBoxes) {
      const width = Number(page[1]); const height = Number(page[2]);
      for (const word of page[3].matchAll(/<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)"/g)) {
        if (Number(word[1]) < 0 || Number(word[2]) < 0 || Number(word[3]) > width || Number(word[4]) > height) {
          throw new Error(`${slug}: text outside physical page bounds`);
        }
      }
    }
    console.log(`${slug}: ${pages} pages; markers ${markerPages.join(" -> ")}; no overfull boxes`);
}

// Reproduce the prior unmeasured float behavior with the same authored input.
// It compiles successfully while dropping the middle/end of the long action.
const beforeDir = resolve(deliverables, "before-a4-two-column");
mkdirSync(beforeDir, { recursive: true });
writeFileSync(resolve(beforeDir, "main.tex"), renderProject(makeProject("A4", true), { columnFlow: "native", includeComments: true }));
const beforeStyle = stageTheme("storm-isle", beforeDir, root);
writeFileSync(beforeStyle, `${readFileSync(beforeStyle, "utf8")}\n\\renewcommand{\\DNDStatWideMeasured}[3]{#2}\n`);
const beforeLog = run("latexmk", ["-g", "-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], beforeDir);
writeFileSync(resolve(beforeDir, "compile.log"), beforeLog);
const beforeText = run("pdftotext", ["-enc", "UTF-8", "-layout", "main.pdf", "-"], beforeDir);
if (!beforeLog.includes("Float too large for page") || beforeText.includes("L1MIDDLE") || beforeText.includes("L1END")) {
  throw new Error("The unmeasured baseline did not reproduce its expected truncation");
}
console.log("before-a4-two-column: oversized float warning; middle/end markers absent");
