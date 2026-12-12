import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { assetFileName, createImageBlock, starterProject } from "../src/model";
import type { Block, StatBlock } from "../src/model";
import { renderProject } from "../src/renderer";

// Check the rendered PDF, including the end of each box: compilation alone
// cannot detect a short box split across columns or content outside the page.
const text = "海浪拍打礁石，灯塔照亮港湾。冒险者记录潮汐变化并寻找石阶上的线索。";
const stat = (key: string, long = false): StatBlock => ({
  id: key, type: "statBlock", span: "column", name: key,
  lines: [{ label: "护甲等级", value: "14" }, { label: "生命值", value: "22" },
    ...(long ? Array.from({ length: 44 }, (_, i) => ({ label: "感官", value: `PassiveMarker${i}Z` })) : [])],
  actions: [...(long ? Array.from({ length: 35 }, (_, i) => ({ name: `动作 ${i}`, text: text.repeat(3) })) : []),
    { name: `End${key}`, text: long ? `ActionBodyMarker ${text}` : text }],
});
for (const pageSize of ["A4", "letter"] as const) for (const twoColumn of [true, false]) {
  const project = structuredClone(starterProject);
  project.settings = { ...project.settings, pageSize, twoColumn };
  project.assets = [{ id: "grid", name: "grid.png", mimeType: "image/png", dataUrl: `data:image/png;base64,${readFileSync("scripts/fixtures/image-grid.png").toString("base64")}` }];
  const short: Block[] = [stat("ShortStat"), { id: "note", type: "callout", variant: "readAloud", title: "朗读提示", text: `ShortNote\n\n${text}\n\nEndShortNote`, span: "column", placement: "here" }];
  project.chapters = [
    { id: "room", title: "空间充足", blocks: short },
    { id: "bottom", title: "正文之后", blocks: [{ id: "fill", type: "paragraph", text: text.repeat(30) }, stat("BottomStat")] },
    { id: "image", title: "跨栏图片之后", blocks: [{ ...createImageBlock("grid", "占位图", "half-page"), scalePercent: 100, maxHeight: 210 }, stat("ImageStat")] },
    { id: "long", title: "超长组件", blocks: [stat("LongStat", true), { id: "long-note", type: "callout", variant: "dmNote", title: "LongNote", text: `${text.repeat(150)}\n\nEndLongNote`, span: "column", placement: "here" }, { id: "end", type: "paragraph", text: "AfterComponents" }] },
  ];
  const dir = resolve("build/component-flow", `${pageSize}-${twoColumn ? "double" : "single"}`);
  mkdirSync(resolve(dir, "assets"), { recursive: true });
  writeFileSync(resolve(dir, "main.tex"), renderProject(project));
  writeFileSync(resolve(dir, "assets", assetFileName(project.assets[0], 0)), readFileSync("scripts/fixtures/image-grid.png"));
  writeFileSync(resolve(dir, "dnd-module.sty"), readFileSync("themes/storm-isle/dnd-module.sty"));
  const compiled = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: dir, encoding: "utf8", maxBuffer: 30 * 1024 * 1024 });
  writeFileSync(resolve(dir, "compile.log"), (compiled.stdout ?? "") + (compiled.stderr ?? ""));
  if (compiled.status !== 0) throw new Error(`Compilation failed: ${dir}`);
  const extracted = spawnSync("pdftotext", ["-enc", "UTF-8", "-bbox", "main.pdf", "-"], { cwd: dir, encoding: "utf8", maxBuffer: 30 * 1024 * 1024 });
  if (extracted.status !== 0) throw new Error(`PDF extraction failed: ${dir}`);
  const words: { page: number; x: number; y: number; text: string }[] = [];
  [...extracted.stdout.matchAll(/<page width="([^"]+)" height="([^"]+)">([\s\S]*?)<\/page>/g)].forEach((page, index) => {
    for (const word of page[3].matchAll(/<word xMin="([^"]+)" yMin="([^"]+)" xMax="([^"]+)" yMax="([^"]+)">([^<]*)<\/word>/g)) {
      if (+word[1] < 0 || +word[2] < 0 || +word[3] > +page[1] || +word[4] > +page[2]) throw new Error(`Text outside page ${index + 1}: ${word[5]}`);
      words.push({ page: index, x: +word[1], y: +word[2], text: word[5] });
    }
  });
  const normalize = (value: string) => value.replace(/[.。]$/, "");
  for (const key of ["ShortStat", "ShortNote", "BottomStat", "ImageStat"]) {
    const start = words.filter(w => normalize(w.text) === key);
    const end = words.filter(w => normalize(w.text) === `End${key}`);
    if (start.length !== 1 || end.length !== 1 || start[0].page !== end[0].page || Math.abs(start[0].x - end[0].x) > 180) throw new Error(`Short component split or missing: ${key} in ${dir}`);
  }
  for (const key of ["EndLongStat", "EndLongNote", "AfterComponents"]) {
    if (words.filter(w => normalize(w.text) === key).length !== 1) throw new Error(`Missing or duplicate tail ${key} in ${dir}`);
  }
  if (/Overfull \\vbox/.test(readFileSync(resolve(dir, "main.log"), "utf8"))) throw new Error(`Vertical overflow: ${dir}`);
  if (pageSize === "A4" && twoColumn) {
    const longPageCounts = new Map<number, number>();
    for (const word of words) {
      if (word.text === "LongStat") longPageCounts.set(word.page + 1, (longPageCounts.get(word.page + 1) ?? 0) + 1);
    }
    const continuationPage = [...longPageCounts.entries()].find(([, count]) => count >= 2)?.[0];
    if (!continuationPage) throw new Error(`Long stat block did not continue: ${dir}`);
    const xml = spawnSync("pdftohtml", ["-xml", "-i", "-stdout", resolve(dir, "main.pdf")], { encoding: "utf8" });
    if (xml.status !== 0) throw new Error(`PDF text style extraction failed: ${dir}`);
    const colors = new Map([...xml.stdout.matchAll(/<fontspec id="(\d+)"[^>]* color="(#[0-9a-f]+)"/gi)]
      .map(match => [match[1], match[2].toLowerCase()]));
    const texts = [...xml.stdout.matchAll(/<text [^>]*font="(\d+)"[^>]*>(.*?)<\/text>/gs)];
    for (const marker of [...Array.from({ length: 44 }, (_, i) => `PassiveMarker${i}Z`), "EndLongStat", "ActionBodyMarker"]) {
      const hits = texts.filter(match => match[2].includes(marker));
      // Poppler versions can round the last RGB channel one unit apart.
      const expected = marker.startsWith("PassiveMarker") ? /^#80122[ef]$/ : /^#000000$/;
      if (hits.length !== 1 || !expected.test(colors.get(hits[0][1]) ?? "")) {
        throw new Error(`Missing or incorrectly colored stat entry ${marker}: ${dir}`);
      }
    }
  }
  console.log(`PDF geometry and component content passed: ${dir}`);
}
