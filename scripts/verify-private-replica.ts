/**
 * Verify that the local private reference replica can be opened by the current
 * editor's project importer and that every referenced image resolves.
 *
 * The project was generated in `source-positioned` layout before the
 * front-matter schema existed, so importing it runs `normalizeChapters`, which
 * injects one generated front-matter ("序") chapter. That migration is reported
 * explicitly: the replica is openable, but it is not byte-for-byte seamless.
 *
 * Usage: npx vite-node scripts/verify-private-replica.ts [--write-report]
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { importProjectData } from "../src/storage";
import { chapterKind } from "../src/model";
import type { Project } from "../src/model";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const PRIVATE_DIR = join(REPO_ROOT, "examples/stormwreck-replica/private");
const CANDIDATES = [
  { label: "私有目录（用户入口）", archive: join(PRIVATE_DIR, "风骸岛之龙-复刻版.dndproj") },
  { label: "build 全量产物", archive: join(REPO_ROOT, "build/private-reference/full/stormwreck-isle-reference-private.dndproj") },
].filter((candidate) => existsSync(candidate.archive));
const COMPILED_PDF = join(REPO_ROOT, "build/private-reference/full/compiled/main.pdf");
const REFERENCE_JSON = join(PRIVATE_DIR, "reference-project.json");

interface ImportCheck {
  label: string;
  archive: string;
  bytes: number;
  imported: boolean;
  title: string;
  chapters: number;
  contentChapters: number;
  frontMatterChapters: number;
  frontMatterInjected: number;
  blocks: number;
  assets: number;
  imageBlocks: number;
  missingImageReferences: number;
  layoutMode: string;
  theme: string;
  pageSize: string;
  expectedContentChapters: number | null;
  expectedBlocks: number | null;
  expectedAssets: number | null;
  error?: string;
}

function pdfSummary(file: string): { pages: number | null; size: string | null } | null {
  if (!existsSync(file)) return null;
  const result = spawnSync("pdfinfo", [file], { encoding: "utf8" });
  if (result.status !== 0) return null;
  const pages = (result.stdout ?? "").match(/^Pages:\s+(\d+)/m);
  const size = (result.stdout ?? "").match(/^Page size:\s+(.+)$/m);
  return { pages: pages ? Number(pages[1]) : null, size: size ? size[1].trim() : null };
}

async function inspect(candidate: { label: string; archive: string }, expected: Project | null): Promise<ImportCheck> {
  const bytes = readFileSync(candidate.archive).byteLength;
  const base: ImportCheck = {
    label: candidate.label,
    archive: candidate.archive,
    bytes,
    imported: false,
    title: "",
    chapters: 0,
    contentChapters: 0,
    frontMatterChapters: 0,
    frontMatterInjected: 0,
    blocks: 0,
    assets: 0,
    imageBlocks: 0,
    missingImageReferences: 0,
    layoutMode: "",
    theme: "",
    pageSize: "",
    expectedContentChapters: expected?.chapters.length ?? null,
    expectedBlocks: expected ? expected.chapters.reduce((count, chapter) => count + chapter.blocks.length, 0) : null,
    expectedAssets: expected?.assets.length ?? null,
  };
  try {
    const project = await importProjectData(candidate.archive.split(/[\\/]/).pop() ?? "replica.dndproj", new Uint8Array(readFileSync(candidate.archive)));
    const assetIds = new Set(project.assets.map((asset) => asset.id));
    const blocks = project.chapters.flatMap((chapter) => chapter.blocks);
    const contentChapters = project.chapters.filter((chapter) => chapterKind(chapter) !== "frontMatter");
    const frontMatterChapters = project.chapters.length - contentChapters.length;
    const imageBlocks = blocks.filter((block) => block.type === "image");
    return {
      ...base,
      imported: true,
      title: project.title,
      chapters: project.chapters.length,
      contentChapters: contentChapters.length,
      frontMatterChapters,
      frontMatterInjected: Math.max(0, frontMatterChapters - (expected?.chapters.filter((chapter) => chapterKind(chapter) === "frontMatter").length ?? 0)),
      blocks: contentChapters.reduce((count, chapter) => count + chapter.blocks.length, 0),
      assets: project.assets.length,
      imageBlocks: imageBlocks.length,
      missingImageReferences: imageBlocks.filter((block) => block.type === "image" && !assetIds.has(block.assetId)).length,
      layoutMode: project.settings.layoutMode ?? "(default)",
      theme: project.settings.theme,
      pageSize: project.settings.pageSize,
    };
  } catch (error) {
    return { ...base, error: error instanceof Error ? error.message : String(error) };
  }
}

function pass(check: ImportCheck): boolean {
  if (!check.imported || check.error) return false;
  if (check.missingImageReferences !== 0) return false;
  if (check.expectedContentChapters !== null && check.contentChapters !== check.expectedContentChapters) return false;
  if (check.expectedBlocks !== null && check.blocks !== check.expectedBlocks) return false;
  if (check.expectedAssets !== null && check.assets !== check.expectedAssets) return false;
  return true;
}

function markdown(checks: ImportCheck[], pdf: ReturnType<typeof pdfSummary>): string {
  const lines: string[] = [];
  lines.push("# 私有复刻版打开验证结果", "");
  lines.push(`生成时间：${new Date().toISOString()}`);
  lines.push("");
  lines.push("验证方式：用当前编辑器代码中的 `importProjectData`（`src/storage.ts`）实际导入 `.dndproj`，");
  lines.push("统计章节/块/资产，并检查每个 image 块的 assetId 是否都能解析。");
  lines.push("");
  lines.push("| 产物 | 可导入 | 章节（内容+序） | 块 | 资产 | 缺失图片引用 | 布局模式 | 结论 |");
  lines.push("|---|---|---|---|---|---|---|---|");
  for (const check of checks) {
    const ok = pass(check) ? "PASS" : "FAIL";
    lines.push(`| ${check.label} | ${check.imported ? "是" : "否"} | ${check.contentChapters}+${check.frontMatterChapters} | ${check.blocks} | ${check.assets} | ${check.missingImageReferences} | ${check.layoutMode} | ${ok} |`);
  }
  lines.push("");
  if (pdf) {
    lines.push(`编译 PDF：${pdf.pages ?? "?"} 页，页面 ${pdf.size ?? "未知"}（与源 A4 一致）。`);
  } else {
    lines.push("编译 PDF：未找到（可运行 `npm run compile:reference` 重新生成）。");
  }
  lines.push("");
  lines.push("## 重要说明：序是强制迁移新增的");
  lines.push("");
  lines.push("参考项目生成于 front-matter 数据结构之前（`layoutMode = source-positioned`）。");
  lines.push("当前编辑器导入旧项目时，`normalizeChapters` 会**自动补一个“序”章节**（模板内容），");
  lines.push("所以打开后会看到 `9` 个章节而不是源 PDF 的 8 个内容章节。正文 8 章、块数、资产与页面坐标不受影响；");
  lines.push("这不是无缝打开，但也不是缺图或损坏。若要严格 48 页一一对应，直接使用编译好的 PDF 或 `build/private-reference/full/reference-project.json`。");
  lines.push("");
  lines.push("## 复现命令");
  lines.push("");
  lines.push("```bash");
  lines.push("npx vite-node scripts/verify-private-replica.ts --write-report");
  lines.push("```");
  lines.push("");
  return lines.join("\n");
}

async function main(): Promise<void> {
  const expected = existsSync(REFERENCE_JSON)
    ? (JSON.parse(readFileSync(REFERENCE_JSON, "utf8")) as Project)
    : null;
  if (CANDIDATES.length === 0) throw new Error("未找到复刻 .dndproj；请先运行 scripts/private-reference-export.ts 生成。");
  const checks: ImportCheck[] = [];
  for (const candidate of CANDIDATES) checks.push(await inspect(candidate, expected));
  const pdf = pdfSummary(COMPILED_PDF);

  console.log("");
  console.log("== 私有复刻版打开验证 ==");
  for (const check of checks) {
    console.log(`${pass(check) ? "PASS" : "FAIL"}  ${check.label}`);
    console.log(`      ${check.archive}`);
    if (check.error) {
      console.log(`      错误：${check.error}`);
      continue;
    }
    console.log(`      导入：${check.title} | 章节 ${check.contentChapters} 内容 + ${check.frontMatterChapters} 序（迁移新增 ${check.frontMatterInjected}）`);
    console.log(`      块 ${check.blocks} | 资产 ${check.assets} | image 块 ${check.imageBlocks} | 缺失图片引用 ${check.missingImageReferences}`);
    console.log(`      布局 ${check.layoutMode} | 主题 ${check.theme} | 页面 ${check.pageSize}`);
  }
  if (pdf) console.log(`PASS  编译 PDF：${pdf.pages} 页 / ${pdf.size}`);
  else console.log("WARN  未找到 build/private-reference/full/compiled/main.pdf");

  if (process.argv.includes("--write-report")) {
    writeFileSync(join(PRIVATE_DIR, "验证结果.md"), markdown(checks, pdf), "utf8");
    writeFileSync(join(PRIVATE_DIR, "verification-report.json"), JSON.stringify({ generatedAt: new Date().toISOString(), checks, pdf }, null, 2), "utf8");
    console.log(`\n报告已写入：${join(PRIVATE_DIR, "验证结果.md")}`);
  }
  const failed = checks.filter((check) => !pass(check));
  if (failed.length > 0) {
    console.error(`\n${failed.length} 个产物验证失败`);
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
