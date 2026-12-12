/**
 * Build the original sample adventure that ships with the app.
 *
 * The replacement for the retired built-in acceptance fixture must be entirely
 * original writing: it may reuse the repository's own Storm Bay starter text
 * and add a front-matter chapter plus an appendix, but it must not copy any
 * text or image from the private reference PDF.
 *
 * Output is written below `build/original-sample/` (Git-ignored). To ship it,
 * copy the generated `.dndproj` into `src/assets/` and wire the menu action —
 * that wiring lives in `src/App.tsx`, which this script intentionally does not
 * touch.
 *
 * Usage: npx vite-node scripts/create-original-sample.ts [--compile]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import JSZip from "jszip";
import { createId, createTocBlock, starterProject } from "../src/model";
import type { Chapter, Project } from "../src/model";
import { importProjectData } from "../src/storage";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const OUTPUT_DIR = join(REPO_ROOT, "build/original-sample");
const ARCHIVE_NAME = "stormbay-embers.dndproj";
const PROJECT_JSON_NAME = "stormbay-embers.json";
const compile = process.argv.includes("--compile");

function frontMatterChapter(): Chapter {
  return {
    id: createId("chapter"),
    kind: "frontMatter",
    title: "序",
    blocks: [
      { id: createId("heading"), type: "heading", level: 1, text: "概述" },
      { id: createId("heading"), type: "heading", level: 3, text: "故事概览" },
      { id: createId("paragraph"), type: "paragraph", text: "《风暴湾的余烬》是一段面向低等级角色的短篇冒险范例，用来演示编辑器的章节、提示框、表格与资料卡。全部文字均为本项目原创示例文案，可作为新模组的改写起点。" },
      { id: createId("heading"), type: "heading", level: 1, text: "开始" },
      { id: createId("heading"), type: "heading", level: 3, text: "角色动机" },
      { id: createId("paragraph"), type: "paragraph", text: "角色们因各自的理由来到被海雾包围的灯塔镇：寻找失踪的船只、追查一封迟到的信，或者只是需要一个能避风的港口。" },
      { id: createId("heading"), type: "heading", level: 1, text: "世界观" },
      { id: createId("heading"), type: "heading", level: 3, text: "风暴湾诸岛" },
      { id: createId("paragraph"), type: "paragraph", text: "风暴湾由一连串低矮的礁岛组成，潮汐之间露出古老的石阶。岛民依靠灯塔与渡船往来，对海上的异响习以为常。" },
      { id: createId("heading"), type: "heading", level: 1, text: "冒险背景" },
      { id: createId("heading"), type: "heading", level: 3, text: "传闻与线索" },
      { id: createId("paragraph"), type: "paragraph", text: "近海的渔获一年比一年少，灯塔的守灯人也在同一夜消失。旅店老板愿意用一顿热饭换取关于旧码头的消息。" },
      { id: createId("callout"), type: "callout", variant: "dmNote", title: "主持人提示", text: "序里的背景只交代氛围与钩子；具体的地点与遭遇放在正文章节中展开，方便替换成你自己的设定。", span: "column", placement: "here" },
      createTocBlock(),
    ],
  };
}

function starterBodyChapter(index: number, fallbackTitle: string): Chapter {
  const source = starterProject.chapters[index];
  if (!source) {
    return {
      id: createId("chapter"),
      kind: "chapter",
      title: fallbackTitle,
      blocks: [
        { id: createId("heading"), type: "heading", level: 1, text: fallbackTitle },
        { id: createId("paragraph"), type: "paragraph", text: "在这里写下一段原创的章节导言。" },
      ],
    };
  }
  return { ...structuredClone(source), id: createId("chapter"), kind: "chapter" };
}

function appendixChapter(): Chapter {
  return {
    id: createId("chapter"),
    kind: "appendix",
    title: "附录：盐壳蟹与潮汐罗盘",
    blocks: [
      { id: createId("heading"), type: "heading", level: 1, text: "附录：盐壳蟹与潮汐罗盘" },
      { id: createId("paragraph"), type: "paragraph", text: "本附录给出冒险中常见的生物与物品，均为示例数据，可在新模组中直接替换。" },
      { id: createId("heading"), type: "heading", level: 2, text: "生物" },
      {
        id: createId("statBlock"),
        type: "statBlock",
        name: "盐壳蟹",
        english: "Brineclaw Crab",
        creatureType: "小型野兽，无阵营",
        lines: [
          { label: "护甲等级", value: "13（天然护甲）" },
          { label: "生命值", value: "13（3d6 + 3）" },
          { label: "速度", value: "30 尺，游泳 20 尺" },
        ],
        actions: [
          { name: "螯击", text: "近战武器攻击：命中 +3，触及 5 尺，单一目标。命中：4（1d6 + 1）点钝击伤害。" },
          { name: "盐雾", text: "盐壳蟹在沙地上移动时，可以喷出细小的盐雾；10 尺内的生物必须通过 DC 11 的体质豁免，否则陷入目盲直到其下回合结束。", kind: "action" },
        ],
        span: "column",
      },
      { id: createId("heading"), type: "heading", level: 2, text: "魔法物品" },
      {
        id: createId("table"),
        type: "table",
        caption: "附录速查表",
        headers: ["物品", "稀有度", "说明"],
        rows: [
          ["潮汐罗盘", "普通", "指针总是指向最近的港口，而非北方。"],
          ["守灯人的铜哨", "非普通", "吹响时，半径 1 英里内的灯塔会短暂亮起。"],
        ],
        span: "column",
      },
    ],
  };
}

function buildProject(): Project {
  const chapters = [
    frontMatterChapter(),
    starterBodyChapter(0, "第一章：灯塔下的潮声"),
    starterBodyChapter(1, "第二章：旧码头"),
    appendixChapter(),
  ];
  return {
    schemaVersion: 1,
    id: "stormbay-embers-sample",
    title: "风暴湾的余烬",
    subtitle: "Stormbay Embers",
    author: "D&D Module Studio",
    version: "1.0",
    settings: {
      pageSize: "A4",
      language: "zh-CN",
      twoColumn: true,
      theme: "storm-isle",
      headingNumbering: false,
      includeTableOfContents: false,
      includeHeadingEntries: false,
    },
    chapters,
    assets: [],
    updatedAt: new Date().toISOString(),
  };
}

async function packageProject(project: Project, outputPath: string): Promise<number> {
  const zip = new JSZip();
  zip.file("project.json", JSON.stringify({ ...project, chapters: undefined, assets: undefined, assetManifest: [] }, null, 2));
  project.chapters.forEach((chapter, index) => {
    zip.file(`chapters/${String(index + 1).padStart(3, "0")}-chapter.json`, JSON.stringify(chapter, null, 2));
  });
  zip.file("README.txt", "D&D Module Studio original sample adventure. All text in this project is original demo writing.");
  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
  writeFileSync(outputPath, buffer);
  return buffer.byteLength;
}

async function verify(project: Project, archivePath: string): Promise<void> {
  const loaded = await importProjectData(ARCHIVE_NAME, new Uint8Array(readFileSync(archivePath)));
  const kinds = loaded.chapters.map((chapter) => chapter.kind ?? "(none)");
  const expectedKinds = ["frontMatter", "chapter", "chapter", "appendix"];
  if (JSON.stringify(kinds) !== JSON.stringify(expectedKinds)) {
    throw new Error(`样例章节类型不符：${JSON.stringify(kinds)}`);
  }
  const loadedBlocks = loaded.chapters.reduce((count, chapter) => count + chapter.blocks.length, 0);
  const expectedBlocks = project.chapters.reduce((count, chapter) => count + chapter.blocks.length, 0);
  if (loadedBlocks !== expectedBlocks) throw new Error(`样例块数不符：${loadedBlocks} != ${expectedBlocks}`);
  if (loaded.assets.length !== 0) throw new Error("原创样例不应包含外部图片资源");
  console.log(`编辑器导入验证通过：${loaded.chapters.length} 章（${kinds.join(" / ")}），${loadedBlocks} 块，0 资产。`);
}

/**
 * Guard against accidentally copying reference prose: no sample paragraph may
 * appear verbatim in the private extraction. Only runs when the private text
 * exists locally; a missing private fixture is not an error.
 */
function assertOriginalText(project: Project): void {
  const referenceTextPath = join(REPO_ROOT, "examples/stormwreck-replica/private/text/all.txt");
  if (!existsSync(referenceTextPath)) {
    console.log("未找到本地私有参考文本，跳过原文重合检查（不影响生成）。");
    return;
  }
  const normalize = (value: string) => value.replace(/\s+/g, "");
  const reference = normalize(readFileSync(referenceTextPath, "utf8"));
  const overlaps: string[] = [];
  for (const chapter of project.chapters) {
    for (const block of chapter.blocks) {
      if (block.type !== "paragraph" && block.type !== "heading" && block.type !== "callout" && block.type !== "statBlock") continue;
      const texts = block.type === "paragraph" || block.type === "heading" || block.type === "callout"
        ? [block.text]
        : [block.name, ...block.lines.map((line) => line.value), ...block.actions.map((action) => action.text)];
      for (const text of texts) {
        const normalized = normalize(text);
        if (normalized.length >= 24 && reference.includes(normalized)) overlaps.push(text.slice(0, 40));
      }
    }
  }
  if (overlaps.length > 0) throw new Error(`原创样例与私有参考文本重合（${overlaps.length} 处），请改写：${overlaps.slice(0, 3).join(" | ")}`);
  console.log("原创性检查通过：样例文字与本地私有参考提取物无重合。");
}

function compileSample(project: Project, projectJsonPath: string): void {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const compiledDir = join(OUTPUT_DIR, "compiled");
  const commandLine = [npm, "run", "compile:reference", "--", JSON.stringify(projectJsonPath), JSON.stringify(compiledDir)].join(" ");
  console.log(`$ ${commandLine}`);
  const result = spawnSync(commandLine, { cwd: REPO_ROOT, stdio: "inherit", shell: true, timeout: 10 * 60 * 1000 });
  if ((result.status ?? 1) !== 0) throw new Error("原创样例编译失败");
  const pdfPath = join(compiledDir, "main.pdf");
  const pages = spawnSync("pdfinfo", [pdfPath], { encoding: "utf8" }).stdout?.match(/^Pages:\s+(\d+)/m)?.[1];
  console.log(`原创样例编译完成：${join("build/original-sample/compiled/main.pdf")}（${pages ?? "?"} 页）`);
}

async function main(): Promise<void> {
  if (!existsSync(join(REPO_ROOT, "package.json"))) throw new Error(`请从仓库根目录运行；当前解析为 ${REPO_ROOT}`);
  mkdirSync(OUTPUT_DIR, { recursive: true });
  const project = buildProject();
  assertOriginalText(project);
  const projectJsonPath = join(OUTPUT_DIR, PROJECT_JSON_NAME);
  writeFileSync(projectJsonPath, JSON.stringify(project, null, 2), "utf8");
  const archivePath = join(OUTPUT_DIR, ARCHIVE_NAME);
  const bytes = await packageProject(project, archivePath);
  await verify(project, archivePath);
  if (compile) compileSample(project, projectJsonPath);
  console.log("");
  console.log(`原创示例已生成：build/original-sample/${ARCHIVE_NAME}（${(bytes / 1024).toFixed(1)} KiB，完全原创文案，无参考图片）`);
  console.log("随应用分发需要的一步（由负责 src/App.tsx 的改动执行，本脚本不修改 src/）：");
  console.log(`  1. 复制 build/original-sample/${ARCHIVE_NAME} → src/assets/${ARCHIVE_NAME}`);
  console.log("  2. 在 App 菜单中把“打开综合测试样例”替换为“打开示例模组”，fetch 该资源后调用 applyImportedProject。");
  console.log("  3. 删除 src/assets/comprehensive-boundary-test.dndproj 及其 import（与任务 8 一起完成）。");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
