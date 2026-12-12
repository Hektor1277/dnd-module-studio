import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { renderProject } from "../src/renderer";
import type { Project } from "../src/model";

const outputDir = resolve("build/column-table-stress");
mkdirSync(outputDir, { recursive: true });
const rows = Array.from({ length: 42 }, (_, index) => [
  `ROW${String(index + 1).padStart(3, "0")}`,
  index % 2 ? "检查潮湿地图和港口记录，确认潮汐方向" : "询问守灯人或搜索旧码头的残骸",
  index % 3 === 0 ? "困难" : index % 3 === 1 ? "普通" : "简单",
]);
const project: Project = {
  schemaVersion: 1,
  id: "column-table-stress",
  title: "单栏长表格验收",
  subtitle: "Single Column Table Stress",
  settings: { pageSize: "A4", language: "zh-CN", twoColumn: true, theme: "storm-isle", headingNumbering: false },
  assets: [],
  updatedAt: new Date().toISOString(),
  chapters: [{ id: "chapter-1", title: "附录：长表格验收", english: "Long Table", blocks: [
    { id: "heading", type: "heading", level: 1, text: "单栏长表格" },
    { id: "intro", type: "paragraph", text: "该夹具用于验证单栏表格在内容远超一栏时的安全分页和后续正文恢复。" },
    { id: "table", type: "table", headers: ["TABLE_HEADER 线索", "发现方式", "难度"], rows, span: "column" },
    { id: "after", type: "paragraph", text: "AFTERTABLE 表格之后的正文应继续沿双栏流动，不应被裁切或吞掉。" },
  ] }],
};
writeFileSync(resolve(outputDir, "main.tex"), renderProject(project), "utf8");
writeFileSync(resolve(outputDir, "dnd-module.sty"), readFileSync(resolve("themes/storm-isle/dnd-module.sty")));
const result = spawnSync("latexmk", ["-g", "-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: outputDir, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
process.stdout.write(result.stdout ?? "");
process.stderr.write(result.stderr ?? "");
if (result.status !== 0) process.exit(result.status ?? 1);
const extracted = spawnSync("pdftotext", ["-enc", "UTF-8", "-layout", "main.pdf", "-"], { cwd: outputDir, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
if (extracted.status !== 0) throw new Error("无法提取长表格压力夹具 PDF 文本");
const bbox = spawnSync("pdftotext", ["-enc", "UTF-8", "-bbox-layout", "main.pdf", "main-bbox.html"], { cwd: outputDir, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
if (bbox.status !== 0) throw new Error("无法提取长表格压力夹具 PDF bbox");
const bboxText = readFileSync(resolve(outputDir, "main-bbox.html"), "utf8");
type Word = { token: string; page: number; width: number; x: number; y: number; yMax: number };
const words: Word[] = [];
const pagePattern = /<page\b[^>]*width="([\d.]+)"[^>]*>([\s\S]*?)<\/page>/g;
let pageMatch: RegExpExecArray | null;
let page = 0;
while ((pageMatch = pagePattern.exec(bboxText)) !== null) {
  page += 1;
  const width = Number(pageMatch[1]);
  const pageBody = pageMatch[2];
  const wordPattern = /<word\b[^>]*xMin="([\d.]+)"[^>]*yMin="([\d.]+)"[^>]*xMax="([\d.]+)"[^>]*yMax="([\d.]+)"[^>]*>([^<]*)<\/word>/g;
  let wordMatch: RegExpExecArray | null;
  while ((wordMatch = wordPattern.exec(pageBody)) !== null) {
    words.push({ token: wordMatch[5], page, width, x: Number(wordMatch[1]), y: Number(wordMatch[2]), yMax: Number(wordMatch[4]) });
  }
}
const rowTokens = rows.map((_, index) => `ROW${String(index + 1).padStart(3, "0")}`);
const rowWords = words.filter(word => /^ROW\d{3}$/.test(word.token));
const locations = new Map<string, Word[]>();
for (const token of rowTokens) locations.set(token, rowWords.filter(word => word.token === token));
const missingOrRepeated = [...locations.entries()].filter(([, matches]) => matches.length !== 1).map(([token, matches]) => `${token}=${matches.length}`);
if (missingOrRepeated.length) throw new Error(`长表格行 token 丢失或重复：${missingOrRepeated.join(", ")}`);
const orderedRows = rowWords
  .slice()
  .sort((a, b) => a.page - b.page || (a.x < a.width / 2 ? 0 : 1) - (b.x < b.width / 2 ? 0 : 1) || a.y - b.y || a.x - b.x)
  .map(word => word.token);
if (orderedRows.join(",") !== rowTokens.join(",")) throw new Error(`长表格视觉行顺序异常：${orderedRows.join(",")}`);
const chunkCount = Math.ceil(rows.length / 8);
const headerCount = words.filter(word => word.token === "TABLE_HEADER").length;
if (headerCount !== chunkCount) throw new Error(`长表格重复表头数量异常：${headerCount}，预期 ${chunkCount}`);
const after = words.find(word => word.token === "AFTERTABLE");
if (!after) throw new Error("长表格后的正文 token 缺失");
const lastRow = rowWords.reduce((last, word) => word.page > last.page || (word.page === last.page && word.yMax > last.yMax) ? word : last, rowWords[0]);
if (after.page < lastRow.page || (after.page === lastRow.page && after.y <= lastRow.yMax)) throw new Error("长表格后的正文出现在表格之前");
console.log(`compiled column table stress PDF to ${resolve(outputDir, "main.pdf")}`);
