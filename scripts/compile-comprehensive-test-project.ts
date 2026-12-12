import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { deflateSync } from "node:zlib";
import JSZip from "jszip";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import App from "../src/App";
import { assetFileName, chapterKind, createAppendixChapter, createFrontMatterChapter, createImageBlock, starterProject } from "../src/model";
import type { Block, CalloutBlock, ImageAsset, Project, StatActionKind } from "../src/model";
import { buildProjectPagePlan } from "../src/components/projectPagePlan";
import { renderProject } from "../src/renderer";
import { isThemeName } from "../src/themes";
import { stageTheme } from "./theme-files";

/**
 * A deliberately broad, deterministic regression fixture. It is a content
 * stress project rather than a reproduction of any particular source page.
 */
const root = resolve(import.meta.dirname, "..");
const requestedVariant = process.argv.find((argument) => argument.startsWith("--variant="))?.split("=", 2)[1] ?? "a4-two-column";
const supportedVariants = new Set(["a4-two-column", "letter-two-column", "a4-single-column", "letter-single-column"]);
if (!supportedVariants.has(requestedVariant)) throw new Error(`未知综合夹具变体：${requestedVariant}`);
const isLetterVariant = requestedVariant.startsWith("letter-");
const isSingleColumnVariant = requestedVariant.endsWith("single-column");
const requestedTheme = process.argv.find((argument) => argument.startsWith("--theme="))?.split("=", 2)[1] ?? "storm-isle";
if (!isThemeName(requestedTheme)) throw new Error(`未知主题：${requestedTheme}`);
const requestedLayout = process.argv.find((argument) => argument.startsWith("--layout="))?.split("=", 2)[1] ?? "adapted";
if (requestedLayout !== "adapted" && requestedLayout !== "strict") throw new Error(`未知 official 布局：${requestedLayout}`);
const layoutSuffix = requestedTheme === "official-5e" ? `-${requestedLayout}` : "";
const outputSlug = requestedVariant === "a4-two-column" && requestedTheme === "storm-isle"
  ? "comprehensive-test-project"
  : `comprehensive-test-project-${requestedVariant.replace(/-/g, "-")}-${requestedTheme}${layoutSuffix}`;
const outputDir = resolve(root, "build", outputSlug);
const previewDir = resolve(root, "outputs/ui-smoke", outputSlug);
const fixtureDir = resolve(outputDir, "assets");
mkdirSync(fixtureDir, { recursive: true });
mkdirSync(previewDir, { recursive: true });

function crc32(input: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of input) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const body = Buffer.concat([typeBytes, Buffer.from(data)]);
  const output = Buffer.alloc(12 + data.length);
  output.writeUInt32BE(data.length, 0);
  body.copy(output, 4);
  output.writeUInt32BE(crc32(body), 8 + data.length);
  return output;
}

function makePng(width: number, height: number, paint: (x: number, y: number) => [number, number, number, number]): Buffer {
  const scanlines = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    scanlines[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = paint(x, y);
      const offset = row + 1 + x * 4;
      scanlines[offset] = r; scanlines[offset + 1] = g; scanlines[offset + 2] = b; scanlines[offset + 3] = a;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), pngChunk("IHDR", header), pngChunk("IDAT", deflateSync(scanlines)), pngChunk("IEND", Buffer.alloc(0))]);
}

function dataUrl(buffer: Buffer): string { return `data:image/png;base64,${buffer.toString("base64")}`; }

function makeAssets(): ImageAsset[] {
  const definitions = [
    ["cover", "cover.png", 1200, 520, (x: number, y: number) => [19 + Math.floor(35 * y / 520), 48 + Math.floor(60 * x / 1200), 76 + Math.floor(80 * (1 - y / 520)), 255] as [number, number, number, number]],
    ["wide", "wide.png", 1200, 280, (x: number, y: number) => [121, 35 + Math.floor(80 * x / 1200), 55 + Math.floor(80 * y / 280), 255] as [number, number, number, number]],
    ["portrait", "portrait.png", 480, 900, (x: number, y: number) => [36 + Math.floor(100 * x / 480), 104, 91 + Math.floor(80 * y / 900), 255] as [number, number, number, number]],
    ["square", "square.png", 640, 640, (x: number, y: number) => [211, 166 + Math.floor(50 * x / 640), 62 + Math.floor(80 * y / 640), 255] as [number, number, number, number]],
    ["transparent-character", "transparent-character.png", 420, 760, (x: number, y: number) => {
      const dx = x - 210; const dy = y - 350; const ellipse = (dx * dx) / 15000 + (dy * dy) / 95000 < 1;
      return ellipse ? [236, 231, 218, 230] : [0, 0, 0, 0];
    }],
  ] as const;
  return definitions.map(([id, name, width, height, paint]) => {
    const buffer = makePng(width, height, paint);
    writeFileSync(resolve(fixtureDir, name), buffer);
    return { id, name, mimeType: "image/png", dataUrl: dataUrl(buffer), credit: "D&D Module Studio test fixture" };
  });
}

const paragraph = "潮雾沿着旧码头的木桩缓慢上升。冒险者记录潮汐变化、辨认石阶上的符号，并在每次调查后决定是否继续向灯塔深处前进。这个段落刻意包含中英文 Mixed English、数字 12、标点与较长句子，用于观察字体度量、栏间流动和跨页恢复。";
const shortParagraph = "队伍在潮声中发现一枚刻着蓝色火花的铜片。";
const longParagraph = Array.from({ length: 7 }, (_, index) => `第 ${index + 1} 段：${paragraph}`).join("\n\n");
const listItems = Array.from({ length: 16 }, (_, index) => `步骤 ${index + 1}：检查潮湿地图、记录风向，并让一名角色复核这条线索。`);
const longListItems = Array.from({ length: 48 }, (_, index) => `长列表项目 ${index + 1}：先记录潮汐和风向，再由另一名角色复核线索，最后决定是否继续调查。`);
const tableRows = Array.from({ length: 28 }, (_, index) => [
  `线索 ${index + 1}`,
  index % 2 ? "检查潮湿地图和港口记录，确认潮汐方向" : "询问守灯人或搜索旧码头的残骸",
  index % 3 === 0 ? "困难" : index % 3 === 1 ? "普通" : "简单",
]);

function callout(id: string, variant: CalloutBlock["variant"], title: string, text: string, span: "column" | "full", placement: CalloutBlock["placement"] = "here", marker?: CalloutBlock["marker"]): CalloutBlock {
  return { id, type: "callout", variant, title, text, span, placement, ...(marker ? { marker } : {}) };
}

function stat(id: string, name: string, span: "column" | "full", long = false) {
  const actionKinds: StatActionKind[] = ["trait", "action", "reaction", "legendary"];
  return {
    id, type: "statBlock" as const, name, english: "Boundary Test Creature", creatureType: "大型元素，无阵营",
    lines: [{ label: "护甲等级", value: "17（天然护甲）" }, { label: "生命值", value: long ? "168（16d10+80）" : "42（5d10+15）" }, { label: "速度", value: "30 尺，游泳 60 尺" }, { label: "感官", value: "黑暗视觉 60 尺，被动察觉 16" }],
    abilities: ["力量 20（+5）", "敏捷 12（+1）", "体质 20（+5）", "智力 10（+0）", "感知 14（+2）", "魅力 11（+0）"].map((value) => { const [label, ...rest] = value.split(" "); return { label, value: rest.join(" ") }; }),
    actions: (long ? Array.from({ length: 24 }, (_, index) => ({ name: `潮汐动作 ${index + 1}`, text: `${paragraph} 成功时队伍可以获得新的线索，失败时承担额外风险。`, kind: actionKinds[index % actionKinds.length] })) : [{ name: "近战武器攻击", text: "命中 +6，触及 5 尺，单一目标。" }]),
    span,
  };
}

function image(assetId: string, id: string, layout: Parameters<typeof createImageBlock>[2], overrides: Partial<ReturnType<typeof createImageBlock>> = {}) {
  return { ...createImageBlock(assetId, `${id} 图片替代文本`, layout), id, caption: `${id}：图片与前后内容的组合测试`, ...overrides };
}

const assets = makeAssets();
const project: Project = {
  schemaVersion: 1,
  id: "comprehensive-boundary-test-project",
  title: "风暴湾边界测试册",
  subtitle: "Comprehensive Layout Boundary Test",
  author: "D&D Module Studio QA",
  version: "0.1 comprehensive fixture",
  coverImageAssetId: "cover",
  settings: { pageSize: isLetterVariant ? "letter" : "A4", language: "zh-CN", twoColumn: !isSingleColumnVariant, theme: requestedTheme, ...(requestedTheme === "official-5e" ? { officialLayout: requestedLayout as "adapted" | "strict" } : {}), headingNumbering: true, includeTableOfContents: true, includeHeadingEntries: true },
  assets,
  updatedAt: "2026-10-02T00:00:00.000Z",
  chapters: [
    {
      id: "chapter-baseline", title: "第一章：标题与正文基线", english: "Headings and Body Baseline", openingImageAssetId: "wide", blocks: [
        { id: "baseline-h1", type: "heading", level: 1, text: "标题层级与正文流", english: "Heading Hierarchy" },
        { id: "baseline-p1", type: "paragraph", text: paragraph },
        { id: "baseline-h2", type: "heading", level: 2, text: "二级标题前后的组件", english: "Components Around H2" },
        { id: "baseline-p2", type: "paragraph", text: shortParagraph, keepTogether: true },
        { id: "baseline-h3", type: "heading", level: 3, text: "三级标题没有英文副标题" },
        { id: "baseline-list-ordered", type: "list", ordered: true, items: listItems.slice(0, 6) },
        { id: "baseline-list-unordered", type: "list", ordered: false, items: ["潮湿的地图", "铜制徽记", "蓝色火花", "旧码头的脚印"] },
        { id: "baseline-divider", type: "divider" },
        callout("baseline-read", "readAloud", "朗读文本：标题之后", "海浪在礁石间缓慢退去，灯塔的火光照亮一条窄路。", "column", "here", "circle-filled"),
        callout("baseline-dm", "dmNote", "DM 提示：正文之后", "如果队伍忽略地图，可以让海鸥叼来一枚刻着同样符号的铜片。", "column", "here", "triangle-filled"),
        callout("baseline-important", "important", "重要信息", "所有角色都能发现同一串新鲜脚印。", "column", "here", "square-filled"),
        callout("baseline-warning", "warning", "警告", "潮水上涨时，旧码头的木板可能承受不了队伍的重量。", "column", "here", "square-outline"),
        callout("baseline-story", "story", "故事旁白", "远处的钟声在雾中响起，像是有人正在回应。", "column", "here", "circle-outline"),
        { id: "baseline-table", type: "table", caption: "表 1：线索与发现方式", headers: ["线索", "发现方式"], rows: tableRows.slice(0, 4).map(row => row.slice(0, 2)), span: "column", keepTogether: true },
        { ...stat("baseline-stat", "潮汐哨兵", "column"), keepTogether: true },
      ],
    },
    {
      id: "chapter-column", title: "第二章：单栏组件密集组合", english: "Column Component Matrix", blocks: [
        { id: "column-h1", type: "heading", level: 1, text: "单栏组件矩阵", english: "Single Column Matrix" },
        { id: "column-intro", type: "paragraph", text: paragraph.repeat(2) },
        image("portrait", "column-inline", "column-inline", { edgeStyle: "line", alignment: "left" }),
        callout("column-read-short", "readAloud", "单栏短朗读", shortParagraph, "column"),
        callout("column-marker-none", "important", "自定义无角标", shortParagraph, "column", "here", "none"),
        callout("column-marker-triangle-outline", "warning", "自定义空心三角角标", shortParagraph, "column", "here", "triangle-outline"),
        { id: "column-h2", type: "heading", level: 2, text: "提示框与表格相邻", english: "Callout and Table" },
        callout("column-dm-medium", "dmNote", "单栏中等 DM 提示", longParagraph.slice(0, 600), "column"),
        { id: "column-table-long", type: "table", headers: ["线索", "发现方式", "难度"], rows: tableRows, span: "column" },
        callout("column-important-after-table", "important", "表格之后的单栏提示", longParagraph.slice(0, 500), "column"),
        stat("column-stat-short", "单栏短生物资料块", "column"),
        stat("column-stat-long", "单栏长生物资料块", "column", true),
        image("square", "column-top", "column-top", { placement: "top", edgeStyle: "shadow", alignment: "right" }),
        { id: "column-tail", type: "paragraph", text: paragraph.repeat(3) },
      ],
    },
    {
      id: "chapter-full", title: "第三章：跨栏组件与正文交互", english: "Full Width Interactions", openingImageAssetId: "square", blocks: [
        { id: "full-h1", type: "heading", level: 1, text: "跨栏组件穿插正文", english: "Full Width Components" },
        { id: "full-before", type: "paragraph", text: paragraph.repeat(2) },
        callout("full-read", "readAloud", "跨栏朗读文本", longParagraph.slice(0, 900), "full"),
        { id: "full-after-read", type: "paragraph", text: paragraph },
        { id: "full-h2", type: "heading", level: 2, text: "二级标题紧接跨栏提示", english: "Heading After Full Callout" },
        callout("full-dm", "dmNote", "跨栏 DM 提示", longParagraph.slice(0, 700), "full", "top"),
        { id: "full-before-table", type: "paragraph", text: paragraph },
        { id: "full-table", type: "table", caption: "表 2：跨栏线索表", headers: ["线索", "发现方式", "难度"], rows: tableRows.slice(0, 12), span: "full" },
        { id: "full-after-table", type: "paragraph", text: paragraph },
        stat("full-stat", "跨栏潮汐守卫", "full"),
        callout("full-warning", "warning", "跨栏警告", "当资料块结束后，正文必须恢复为双栏流。", "full"),
        { id: "full-tail", type: "paragraph", text: paragraph.repeat(3) },
      ],
    },
    {
      id: "chapter-long", title: "第四章：长内容跨页与续段", english: "Long Content and Page Continuation", blocks: [
        { id: "long-h1", type: "heading", level: 1, text: "长内容分页压力", english: "Pagination Stress" },
        { id: "long-intro", type: "paragraph", text: paragraph.repeat(4) },
        callout("long-story", "story", "长故事旁白", longParagraph.repeat(3), "column"),
        { id: "long-between", type: "paragraph", text: paragraph.repeat(2) },
        stat("long-stat", "跨页长篇潮汐守卫", "column", true),
        { id: "long-after-stat", type: "paragraph", text: paragraph.repeat(3) },
        { id: "long-h2", type: "heading", level: 2, text: "跨页长表格", english: "Long Table" },
        { id: "long-table", type: "table", caption: "表 3：跨页长表", headers: ["线索", "发现方式", "难度"], rows: tableRows.concat(tableRows), span: "column" },
        { id: "long-after-table", type: "paragraph", text: paragraph.repeat(4) },
        { id: "long-page-break", type: "pageBreak" },
        { id: "long-after-break-h3", type: "heading", level: 3, text: "强制分页之后的三级标题" },
        { id: "long-after-break", type: "paragraph", text: longParagraph },
      ],
    },
    {
      id: "chapter-images", title: "第五章：图片预设与边界", english: "Image Presets and Boundaries", blocks: [
        { id: "image-h1", type: "heading", level: 1, text: "图片单栏、跨栏与透明角色", english: "Image Layout Matrix" },
        { id: "image-intro", type: "paragraph", text: paragraph },
        image("portrait", "image-column-left", "column-inline", { alignment: "left", edgeStyle: "none", maxHeight: 70 }),
        { id: "image-after-column", type: "paragraph", text: paragraph },
        image("wide", "image-span-inline", "span-inline", { width: "wide", scalePercent: 88, offsetXmm: 2, offsetYmm: -1, fit: "contain", edgeStyle: "line", maxHeight: 58 }),
        { id: "image-after-span", type: "paragraph", text: paragraph },
        image("square", "image-span-top", "span-top", { placement: "top", fit: "cover", edgeStyle: "shadow", maxHeight: 88 }),
        image("portrait", "image-half-page", "half-page", { width: "wide", scalePercent: 84, offsetXmm: -3, offsetYmm: 4, fit: "contain", edgeStyle: "line", maxHeight: 105 }),
        image("transparent-character", "image-character", "character-inline", { scalePercent: 82, offsetXmm: 1, offsetYmm: -2, edgeStyle: "none", alignment: "right", maxHeight: 82 }),
        { id: "image-after-character", type: "paragraph", text: paragraph.repeat(2) },
        image("wide", "image-page-top", "page-top", { placement: "newPage", edgeStyle: "none", maxHeight: 120 }),
        { id: "image-after-page-top", type: "paragraph", text: paragraph },
        image("square", "image-absolute", "column-inline", { positionMode: "absolute", pageXmm: 116, pageYmm: 205, widthMm: 70, heightMm: 45, offsetXmm: 0, offsetYmm: 0, edgeStyle: "line" }),
        { id: "image-final-h2", type: "heading", level: 2, text: "图片之后的资料块与表格", english: "Components After Images" },
        stat("image-stat", "图片之后的单栏资料", "column"),
        { id: "image-table", type: "table", headers: ["状态", "说明"], rows: [["透明 PNG", "保留 alpha 通道"], ["cover", "裁切至固定区域"], ["contain", "保持完整比例"], ["跨栏", "结束后恢复双栏正文"]], span: "column" },
      ],
    },
    {
      id: "chapter-edge", title: "第六章：分页与空内容边界", english: "Pagination and Empty Content Edges", blocks: [
        { id: "edge-h1", type: "heading", level: 1, text: "极短章节与特殊放置", english: "Short Chapter and Placement Edges" },
        { id: "edge-short", type: "paragraph", text: "这一段故意很短，用来观察章节只含少量正文时的分页和栏平衡。" },
        callout("edge-bottom-column", "important", "单栏底部提示", shortParagraph, "column", "bottom"),
        callout("edge-new-page-column", "warning", "单栏强制新页提示", shortParagraph, "column", "newPage"),
        { id: "edge-long-list-heading", type: "heading", level: 2, text: "跨页长列表", english: "Long List Across Pages" },
        { id: "edge-long-list", type: "list", ordered: false, items: longListItems },
        callout("edge-bottom-full", "story", "跨栏底部旁白", longParagraph.slice(0, 720), "full", "bottom"),
        stat("edge-full-stat-long", "跨栏长资料块", "full", true),
        { id: "edge-empty-table-heading", type: "heading", level: 2, text: "空表格与组件相邻", english: "Empty Table" },
        { id: "edge-empty-table", type: "table", headers: ["没有数据", "仍然保留表头"], rows: [], span: "column" },
        { id: "edge-after-empty", type: "paragraph", text: "空表格之后的正文应继续出现在正常栏流中。这里也放入一个较长的英文 token_with_underscores_and_numbers_12345，但保留可断词空格以避免人为制造不可迁移的溢出。" },
      ],
    },
    {
      id: "chapter-empty", title: "第七章：空章节", english: "Empty Chapter", blocks: [],
    },
    {
      id: "chapter-short", title: "第八章：极短章节", english: "Minimal Chapter", blocks: [
        { id: "short-only-heading", type: "heading", level: 2, text: "只有一个标题和一段正文", english: "One Heading and One Paragraph" },
        { id: "short-only-paragraph", type: "paragraph", text: "极短章节用于检查章节标题、二级标题和正文在页面末尾时不会产生异常空白或丢失。" },
      ],
    },
  ],
};

function annotateMarkers(input: Project): void {
  let sequence = 1;
  for (const chapter of input.chapters) for (const block of chapter.blocks) {
    const marker = `QA${String(sequence).padStart(3, "0")}`;
    sequence += 1;
    if (block.type === "heading" || block.type === "paragraph") block.text += ` ${marker}`;
    else if (block.type === "callout") {
      // storm-isle intentionally hides the editor title in the compiled
      // read-aloud box (the reference PDF has no in-box title), so markers for
      // this variant must live in the body text instead.
      if (block.variant === "readAloud") block.text += ` ${marker}`;
      else block.title += ` ${marker}`;
    }
    else if (block.type === "statBlock") block.name += ` ${marker}`;
    else if (block.type === "table") block.headers[0] += ` ${marker}`;
    else if (block.type === "image") block.caption += ` ${marker}`;
  }
}

// Include the new structural chapter kinds in the acceptance fixture: a front
// matter chapter owns the cover/guidance/contents, and an appendix follows the
// body chapters. Markers are added after insertion so the QA coverage gate sees
// the complete document.
project.chapters = [createFrontMatterChapter(), ...project.chapters, createAppendixChapter(project.chapters)];
annotateMarkers(project);

async function writeProjectPackage(): Promise<void> {
  writeFileSync(resolve(outputDir, "project.json"), JSON.stringify(project, null, 2), "utf8");
  const zip = new JSZip();
  const manifest = project.assets.map((asset, index) => ({ id: asset.id, name: asset.name, mimeType: asset.mimeType, path: `assets/${assetFileName(asset, index)}` }));
  zip.file("project.json", JSON.stringify({ ...project, chapters: undefined, assets: undefined, assetManifest: manifest }, null, 2));
  project.chapters.forEach((chapter, index) => zip.file(`chapters/${String(index + 1).padStart(Math.max(3, String(project.chapters.length).length), "0")}-${chapter.id}.json`, JSON.stringify(chapter, null, 2)));
  project.assets.forEach((asset, index) => zip.file(manifest[index].path, asset.dataUrl.split(",")[1], { base64: true }));
  zip.file("README.txt", "D&D Module Studio comprehensive boundary test project. Open the .dndproj package with the editor.");
  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const packagePath = resolve(outputDir, "comprehensive-boundary-test.dndproj");
  writeFileSync(packagePath, buffer);
  const reopened = await JSZip.loadAsync(buffer);
  const packageProject = JSON.parse(await reopened.file("project.json")!.async("string")) as { assetManifest?: unknown[] };
  const chapterEntries = Object.keys(reopened.files).filter(name => name.startsWith("chapters/") && name.endsWith(".json"));
  const assetEntries = Object.keys(reopened.files).filter(name => name.startsWith("assets/") && !reopened.files[name].dir);
  if (chapterEntries.length !== project.chapters.length || assetEntries.length !== project.assets.length || !Array.isArray(packageProject.assetManifest) || packageProject.assetManifest.length !== project.assets.length) {
    throw new Error(`综合测试项目包结构校验失败：${packagePath}`);
  }
}

await writeProjectPackage();
const pagePlan = buildProjectPagePlan(project);
if (!pagePlan.ok) throw new Error(pagePlan.error);
const planned = pagePlan.value;
writeFileSync(resolve(outputDir, "main.tex"), renderProject(planned.adjustedProject, {
  includeComments: true, columnFlow: "native", layoutPageBreaks: "structural",
  layoutPlan: planned.plan, layoutTemplate: planned.template,
}), "utf8");
stageTheme(requestedTheme, outputDir, root);
for (const [index, asset] of project.assets.entries()) writeFileSync(resolve(fixtureDir, assetFileName(asset, index)), Buffer.from(asset.dataUrl.split(",")[1], "base64"));

const compiled = spawnSync("latexmk", ["-g", "-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: outputDir, encoding: "utf8", maxBuffer: 40 * 1024 * 1024 });
writeFileSync(resolve(outputDir, "compile.log"), `${compiled.stdout ?? ""}${compiled.stderr ?? ""}`, "utf8");
if (compiled.status !== 0) throw new Error(`综合测试项目编译失败：${outputDir}`);

const pdfInfo = spawnSync("pdfinfo", ["main.pdf"], { cwd: outputDir, encoding: "utf8" });
const pdfText = spawnSync("pdftotext", ["-enc", "UTF-8", "-layout", "main.pdf", "-"], { cwd: outputDir, encoding: "utf8", maxBuffer: 40 * 1024 * 1024 });
if (pdfInfo.status !== 0 || pdfText.status !== 0) throw new Error("无法检查综合测试项目 PDF");
const pages = Number(pdfInfo.stdout.match(/^Pages:\s+(\d+)/m)?.[1] ?? 0);
const pageSize = pdfInfo.stdout.match(/^Page size:\s+(.+)$/m)?.[1]?.trim() ?? "unknown";
const log = readFileSync(resolve(outputDir, "main.log"), "utf8");
const warnings = { overfullVbox: (log.match(/Overfull \\vbox/g) ?? []).length, overfullHbox: (log.match(/Overfull \\hbox/g) ?? []).length, undefinedReferences: (log.match(/undefined references?/gi) ?? []).length };
const text = pdfText.stdout;
const expectedMarkers: string[] = [];
const requiredMarkerPage = new Map<string, number>();
let markerSequence = 1;
for (const chapter of project.chapters) for (const block of chapter.blocks) {
  if (["heading", "paragraph", "callout", "statBlock", "table", "image"].includes(block.type)) {
    const marker = `QA${String(markerSequence).padStart(3, "0")}`;
    expectedMarkers.push(marker);
    // Front matter may land on the opening pages; body/appendix markers must
    // survive into the main document (page 4+).
    requiredMarkerPage.set(marker, chapterKind(chapter) === "frontMatter" ? 1 : 3);
  }
  markerSequence += 1;
}
const markerHits = Object.fromEntries(expectedMarkers.map(marker => [marker, (text.match(new RegExp(marker, "g")) ?? []).length]));
const pageTexts = text.split("\f");
const markerPages = Object.fromEntries(expectedMarkers.map(marker => [marker, pageTexts.flatMap((pageText, index) => pageText.includes(marker) ? [index + 1] : [])]));
const markerCoverage = expectedMarkers.map(marker => {
  const minimumPage = requiredMarkerPage.get(marker) ?? 1;
  return { marker, expectedMinimum: 1, actual: markerHits[marker], pages: markerPages[marker], bodyHits: markerPages[marker].filter(page => page >= minimumPage).length, status: markerPages[marker].some(page => page >= minimumPage) ? "pass" : "missing-body" };
});
const missingMarkers = markerCoverage.filter(item => item.status !== "pass").map(item => item.marker);
const blockCounts = Object.fromEntries(project.chapters.flatMap(chapter => chapter.blocks).reduce((map, block) => map.set(block.type, (map.get(block.type) ?? 0) + 1), new Map<string, number>()));
const chapterSummaries = project.chapters.map((chapter) => ({ id: chapter.id, title: chapter.title, blocks: chapter.blocks.length, types: Object.fromEntries(chapter.blocks.reduce((map, block) => map.set(block.type, (map.get(block.type) ?? 0) + 1), new Map<string, number>())) }));
const allBlocks = project.chapters.flatMap(chapter => chapter.blocks);
const unique = <T,>(values: T[]): T[] => [...new Set(values)];
const calloutBlocks = allBlocks.filter((block): block is CalloutBlock => block.type === "callout");
const imageBlocks = allBlocks.filter((block): block is Extract<Block, { type: "image" }> => block.type === "image");
const coverage = {
  callouts: {
    variants: unique(calloutBlocks.map(block => block.variant)),
    spans: unique(calloutBlocks.map(block => block.span)),
    placements: unique(calloutBlocks.map(block => block.placement)),
    markers: unique(calloutBlocks.map(block => block.marker ?? "theme-default")),
  },
  images: {
    layouts: unique(imageBlocks.map(block => block.layout)),
    widths: unique(imageBlocks.map(block => block.width)),
    fits: unique(imageBlocks.map(block => block.fit)),
    alignments: unique(imageBlocks.map(block => block.alignment)),
    edgeStyles: unique(imageBlocks.map(block => block.edgeStyle)),
    positionModes: unique(imageBlocks.map(block => block.positionMode ?? "flow")),
    placements: unique(imageBlocks.map(block => block.placement)),
    hasFineAdjustments: imageBlocks.some(block => (block.scalePercent ?? 100) !== 100 || (block.offsetXmm ?? 0) !== 0 || (block.offsetYmm ?? 0) !== 0),
  },
  keepTogetherBlockIds: allBlocks.filter(block => block.keepTogether).map(block => block.id),
};
const summary = { project: project.id, variant: requestedVariant, settings: project.settings, pages, pageSize, chapters: project.chapters.length, blocks: project.chapters.reduce((sum, chapter) => sum + chapter.blocks.length, 0), assets: project.assets.length, blockCounts, chapterSummaries, coverage, warnings, markerHits, markerPages, markerCoverage, missingMarkers, generatedAt: new Date().toISOString() };
writeFileSync(resolve(outputDir, "coverage-summary.json"), JSON.stringify(summary, null, 2), "utf8");
if (pages < 10) throw new Error(`综合测试项目页数不足：${pages}`);
if (missingMarkers.length) throw new Error(`PDF 缺少综合测试标记：${missingMarkers.join(", ")}`);
if (warnings.overfullVbox > 0) throw new Error(`综合测试项目存在 Overfull vbox：${warnings.overfullVbox}`);

for (const file of readdirSync(outputDir)) {
  if (/^page-\d+\.png$/i.test(file)) unlinkSync(resolve(outputDir, file));
}
const rendered = spawnSync("pdftoppm", ["-png", "-r", "110", "main.pdf", "page"], { cwd: outputDir, encoding: "utf8", maxBuffer: 5 * 1024 * 1024 });
if (rendered.status !== 0) throw new Error("综合测试项目页图渲染失败");
const contact = spawnSync("python", [resolve(root, "scripts/make-contact-sheet.py"), outputDir, resolve(outputDir, "contact-sheet.png")], { cwd: root, encoding: "utf8", maxBuffer: 5 * 1024 * 1024 });
if (contact.status !== 0) throw new Error(`综合测试项目总览图生成失败：${contact.stderr}`);
const previewCss = readFileSync(resolve(root, "src/styles.css"), "utf8");
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => key === "dnd-module-studio-project-v1" ? JSON.stringify(project) : null } });
writeFileSync(resolve(previewDir, "comprehensive-test-project.html"), `<!doctype html><html><head><meta charset="utf-8"><title>Comprehensive Boundary Test</title><style>${previewCss}</style></head><body>${renderToStaticMarkup(React.createElement(App))}</body></html>`, "utf8");
writeFileSync(resolve(previewDir, "coverage-summary.json"), JSON.stringify(summary, null, 2), "utf8");
console.log(JSON.stringify(summary, null, 2));
console.log(`PDF: ${resolve(outputDir, "main.pdf")}`);
console.log(`Package: ${resolve(outputDir, "comprehensive-boundary-test.dndproj")}`);
console.log(`Preview: ${resolve(previewDir, "comprehensive-test-project.html")}`);
