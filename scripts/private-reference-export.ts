/**
 * Local-only extraction and packaging pipeline for the private reference PDF.
 *
 * The source PDF is copyrighted reference material that the user owns locally.
 * Every artifact produced by this script is written below a Git-ignored
 * directory (`examples/stormwreck-replica/private/` by default, or anything
 * under `build/`). Nothing here may be committed, bundled into the installer,
 * or redistributed.
 *
 * Steps (each reusable script is invoked rather than reimplemented):
 *   1. `scripts/import-reference-pdf.ps1`        — Poppler text/page/image extraction
 *   2. `scripts/create-reference-project.mjs`   — source-positioned project JSON
 *      (it runs `scripts/composite-reference-assets.py` for alpha compositing)
 *   3. `scripts/package-reference-project.ts`   — `.dndproj` archive for the editor
 *   4. optional `npm run compile:reference`     — XeLaTeX build of the replica
 *
 * Usage (from the repository root, with `vite-node` already installed):
 *
 *   npx vite-node scripts/private-reference-export.ts \
 *     --pdf "F:\...\风骸岛之龙DoSI-1.33.pdf" \
 *     --output build/private-reference/full \
 *     --compile
 *
 *   npx vite-node scripts/private-reference-export.ts --check-only
 *
 * Exit codes: 0 success, 2 usage/safety error, 3 pipeline step failed,
 * 4 privacy audit failed.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { packageReferenceProject } from "./reference-package";
import { importProjectData } from "../src/storage";
import { chapterKind } from "../src/model";
import type { Project } from "../src/model";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const DEFAULT_OUTPUT = "examples/stormwreck-replica/private";
const DEFAULT_PACKAGE_NAME = "stormwreck-isle-reference-private.dndproj";
const REFERENCE_PAGE_LIMIT = 48;
/** Directory prefixes that must never receive private reference artifacts. */
const PROTECTED_PREFIXES = ["src/", "themes/", "src-tauri/", "node_modules/"];

interface Options {
  pdfPath: string;
  outputDir: string;
  skipExtract: boolean;
  skipProject: boolean;
  skipPackage: boolean;
  compile: boolean;
  checkOnly: boolean;
}

interface CoverageReport {
  generatedAt: string;
  sourcePdf: string;
  sourcePageCount: number | null;
  replicatedPageRange: string;
  excludedSourcePages: string;
  chapters: Array<{ title: string; english: string; fromPage: number; toPage: number; blocks: number }>;
  blockCounts: Record<string, number>;
  totalBlocks: number;
  textCharacters: number;
  pagesWithBlocks: number;
  pagesWithoutBlocks: number[];
  missingImageReferences: number;
  assetsInProject: number;
  extractedRgbImageStreams: number;
  extractedAlphaComposites: number;
  extractedFilesBeyondPageLimit: number;
  pageSizePt: { widthPt: number; heightPt: number } | null;
  referencePageFixtures: { pagePngs: number; pageTexts: number; fullTextLines: number };
  privacy: { outputPath: string; gitIgnored: boolean; trackedFiles: number };
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    pdfPath: "",
    outputDir: DEFAULT_OUTPUT,
    skipExtract: false,
    skipProject: false,
    skipPackage: false,
    compile: false,
    checkOnly: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`缺少参数值：${arg}`);
      index += 1;
      return value;
    };
    switch (arg) {
      case "--pdf": options.pdfPath = next(); break;
      case "--output": options.outputDir = next(); break;
      case "--skip-extract": options.skipExtract = true; break;
      case "--skip-project": options.skipProject = true; break;
      case "--skip-package": options.skipPackage = true; break;
      case "--compile": options.compile = true; break;
      case "--check-only": options.checkOnly = true; break;
      case "--help": case "-h":
        console.log("npx vite-node scripts/private-reference-export.ts [--pdf <pdf>] [--output <dir>] [--skip-extract] [--skip-project] [--skip-package] [--compile] [--check-only]");
        process.exit(0);
        break;
      default: throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

function formatCommand(command: string, args: string[]): string {
  return [command, ...args].map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(" ");
}

interface RunResult { status: number; stdout: string; stderr: string }

function runCaptured(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): RunResult {
  console.log(`$ ${formatCommand(command, args)}`);
  const result = spawnSync(command, args, { cwd: options.cwd ?? REPO_ROOT, env: options.env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 15 * 60 * 1000 });
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  if (result.error) throw new Error(`${command} 启动失败：${result.error.message}`);
  if (result.status !== 0) {
    const tail = (stderr || stdout).trim().split(/\r?\n/).slice(-8).join("\n");
    throw new Error(`命令失败（退出码 ${String(result.status)}）：${formatCommand(command, args)}\n${tail}`);
  }
  if (process.env.DND_REFERENCE_VERBOSE === "1") console.log(stdout.trim());
  return { status: result.status ?? 0, stdout, stderr };
}

function runInherited(commandLine: string, cwd = REPO_ROOT): number {
  console.log(`$ ${commandLine}`);
  const result = spawnSync(commandLine, { cwd, stdio: "inherit", shell: true, timeout: 30 * 60 * 1000 });
  if (result.error) throw new Error(`命令启动失败：${result.error.message}`);
  return result.status ?? 1;
}

function hasTool(command: string): boolean {
  const result = spawnSync(command, ["--help"], { cwd: REPO_ROOT, stdio: "ignore" });
  return !result.error;
}

function git(args: string[]): RunResult {
  return spawnSync("git", args, { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }) as RunResult;
}

function toRepoRelative(target: string): string {
  const absolute = resolve(REPO_ROOT, target);
  const relativePath = relative(REPO_ROOT, absolute);
  if (!relativePath || relativePath.startsWith("..") || isAbsolute(relativePath)) {
    throw new Error(`输出目录必须位于仓库内：${target}`);
  }
  return relativePath.split("\\").join("/");
}

function isGitIgnored(relativePath: string): boolean {
  return git(["check-ignore", "-q", "--", relativePath]).status === 0;
}

function trackedFilesUnder(relativePath: string): string[] {
  const result = git(["ls-files", "--", relativePath]);
  return (result.stdout ?? "").split(/\r?\n/).filter(Boolean);
}

function assertPrivateOutput(relativePath: string): void {
  const normalized = relativePath.endsWith("/") ? relativePath : `${relativePath}/`;
  const protectedPrefix = PROTECTED_PREFIXES.find((prefix) => normalized.startsWith(prefix));
  if (protectedPrefix) {
    throw new Error(`拒绝写入受保护目录 ${protectedPrefix}（私有参考产物只能落在被 Git 忽略的 examples/.../private/ 或 build/ 下）`);
  }
  if (!isGitIgnored(relativePath)) {
    throw new Error(`输出路径未被 Git 忽略：${relativePath}。请使用 .gitignore 已覆盖的目录（examples/stormwreck-replica/private/ 或 build/…），或先补充 .gitignore。`);
  }
  const tracked = trackedFilesUnder(relativePath);
  if (tracked.length > 0) {
    throw new Error(`输出路径下已有被 Git 跟踪的文件（${tracked.length} 个），拒绝写入：${relativePath}`);
  }
}

function readManifestPdf(outputDir: string): string {
  const manifest = join(outputDir, "manifest.properties");
  if (!existsSync(manifest)) return "";
  // Windows PowerShell 5.1 writes UTF-8 with a BOM; strip it before matching.
  const content = readFileSync(manifest, "utf8").replace(/^\uFEFF/, "");
  const line = content.split(/\r?\n/).find((entry) => entry.startsWith("sourcePdf="));
  return line?.slice("sourcePdf=".length).trim() ?? "";
}

function resolvePowerShell(): string {
  const candidates = process.platform === "win32" ? ["pwsh", "powershell.exe", "powershell"] : ["pwsh"];
  for (const candidate of candidates) {
    const result = spawnSync(candidate, ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.Major"], { encoding: "utf8" });
    if (!result.error && (result.stdout ?? "").trim().length > 0) return candidate;
  }
  throw new Error("未找到 PowerShell。提取步骤需要 pwsh 或 Windows PowerShell 5.1；可在预装 Poppler 的机器上直接执行 scripts/import-reference-pdf.ps1 后使用 --skip-extract。");
}

function sourcePageCount(pdfPath: string): number | null {
  const result = spawnSync("pdfinfo", [pdfPath], { encoding: "utf8" });
  if (result.status !== 0) return null;
  const match = (result.stdout ?? "").match(/^Pages:\s+(\d+)/m);
  return match ? Number(match[1]) : null;
}

function assertPdf(pdfPath: string): void {
  if (!pdfPath) {
    throw new Error(`缺少 --pdf。请传入合法本地副本路径，或先运行提取步骤使 ${DEFAULT_OUTPUT}/manifest.properties 记录 sourcePdf。`);
  }
  if (!existsSync(pdfPath)) throw new Error(`找不到 PDF：${pdfPath}`);
  const required = ["pdfinfo", "pdffonts", "pdftotext", "pdftoppm", "pdfimages", "pdftohtml", "pdftocairo", "python"];
  const missing = required.filter((tool) => !hasTool(tool));
  if (missing.length > 0) throw new Error(`缺少外部工具：${missing.join(", ")}。需要 Poppler（pdfinfo/pdffonts/pdftotext/pdftoppm/pdfimages/pdftohtml/pdftocairo）与 Python 3 + Pillow。`);
  const pillow = spawnSync("python", ["-c", "import PIL"], { encoding: "utf8" });
  if (pillow.status !== 0) throw new Error("Python 无法导入 Pillow（合成透明图片需要 `pip install pillow`）。");
}

function extractReferenceMaterial(pdfPath: string, outputDir: string, env: NodeJS.ProcessEnv): void {
  mkdirSync(outputDir, { recursive: true });
  const powerShell = resolvePowerShell();
  runCaptured(powerShell, [
    "-NoProfile",
    "-ExecutionPolicy", "Bypass",
    "-File", resolve(REPO_ROOT, "scripts/import-reference-pdf.ps1"),
    "-PdfPath", pdfPath,
    "-OutputPath", outputDir,
  ], { env });
}

function createReferenceProject(pdfPath: string, outputDir: string, env: NodeJS.ProcessEnv): void {
  runCaptured(process.execPath, [
    resolve(REPO_ROOT, "scripts/create-reference-project.mjs"),
    "--source", outputDir,
    "--pdf", pdfPath,
    "--output", join(outputDir, "reference-project.json"),
  ], { env });
}

/**
 * `create-reference-project.mjs` needs Poppler's `pdftotext -bbox-layout`.
 * Some Windows shells resolve `pdftotext` to Xpdf (Glyph & Cog), which lacks
 * that flag, so locate a Poppler build from the other Poppler tools on PATH
 * (or DND_POPPLER_BIN) and prepend that directory for child processes.
 */
function findPopplerBinDir(pdfPath: string): string | null {
  const entries = (process.env.PATH ?? "").split(process.platform === "win32" ? ";" : ":");
  const candidates: string[] = [];
  if (process.env.DND_POPPLER_BIN) candidates.push(process.env.DND_POPPLER_BIN);
  for (const entry of entries) {
    if (!entry) continue;
    const hasPopplerCompanion = ["pdftohtml", "pdftocairo", "pdfimages"].some((tool) =>
      existsSync(join(entry, process.platform === "win32" ? `${tool}.exe` : tool)));
    if (hasPopplerCompanion) candidates.push(entry);
  }
  for (const directory of [...new Set(candidates)]) {
    const binary = join(directory, process.platform === "win32" ? "pdftotext.exe" : "pdftotext");
    if (!existsSync(binary)) continue;
    const probe = spawnSync(binary, ["-bbox-layout", "-f", "1", "-l", "1", pdfPath, "-"], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
    if (probe.status === 0 && (probe.stdout ?? "").includes("<page")) return directory;
  }
  return null;
}

function childEnvWithPoppler(popplerDir: string): NodeJS.ProcessEnv {
  const delimiter = process.platform === "win32" ? ";" : ":";
  return { ...process.env, PATH: `${popplerDir}${delimiter}${process.env.PATH ?? ""}` };
}

function countAssetsBeyondPageLimit(directory: string, limit: number): number {
  if (!existsSync(directory)) return 0;
  return readdirSync(directory).filter((name) => {
    const match = name.match(/^asset-(\d{3})-\d+\.(?:jpg|png)$/i);
    return match ? Number(match[1]) > limit : false;
  }).length;
}

function countMatching(directory: string, pattern: RegExp): number {
  if (!existsSync(directory)) return 0;
  return readdirSync(directory).filter((name) => pattern.test(name)).length;
}

function buildCoverage(project: Project, outputDir: string, pdfPath: string): CoverageReport {
  const blocks = project.chapters.flatMap((chapter) => chapter.blocks);
  const blockCounts: Record<string, number> = {};
  const pagesWithBlocks = new Set<number>();
  let textCharacters = 0;
  let missingImageReferences = 0;
  const assetIds = new Set(project.assets.map((asset) => asset.id));
  for (const block of blocks) {
    blockCounts[block.type] = (blockCounts[block.type] ?? 0) + 1;
    const sourcePage = (block as { sourcePage?: number }).sourcePage;
    if (typeof sourcePage === "number") pagesWithBlocks.add(sourcePage);
    if (block.type === "paragraph" || block.type === "heading") textCharacters += block.text.length;
    if (block.type === "image" && !assetIds.has(block.assetId)) missingImageReferences += 1;
  }
  const chapters = project.chapters.map((chapter) => {
    const chapterPages = chapter.blocks
      .map((block) => (block as { sourcePage?: number }).sourcePage)
      .filter((page): page is number => typeof page === "number");
    return {
      title: chapter.title,
      english: chapter.english ?? "",
      fromPage: chapterPages.length ? Math.min(...chapterPages) : 0,
      toPage: chapterPages.length ? Math.max(...chapterPages) : 0,
      blocks: chapter.blocks.length,
    };
  });
  const pagesWithoutBlocks: number[] = [];
  for (let page = 1; page <= REFERENCE_PAGE_LIMIT; page += 1) {
    if (!pagesWithBlocks.has(page)) pagesWithoutBlocks.push(page);
  }
  const imageDir = join(outputDir, "images");
  const extractedRgbImageStreams = countMatching(imageDir, /^asset-\d{3}-\d+\.(jpg|png)$/i);
  const extractedAlphaComposites = countMatching(imageDir, /^asset-\d{3}-\d+-rgba\.png$/i);
  const totalSourcePages = sourcePageCount(pdfPath);
  const firstPageSize = Object.values(project.settings.sourcePageSizes ?? {})[0] ?? null;
  const textDirectory = join(outputDir, "text");
  const fullText = existsSync(join(textDirectory, "all.txt")) ? readFileSync(join(textDirectory, "all.txt"), "utf8") : "";
  const excluded = totalSourcePages && totalSourcePages > REFERENCE_PAGE_LIMIT
    ? `${REFERENCE_PAGE_LIMIT + 1}-${totalSourcePages}`
    : "无";
  return {
    generatedAt: new Date().toISOString(),
    sourcePdf: pdfPath,
    sourcePageCount: totalSourcePages,
    replicatedPageRange: `1-${REFERENCE_PAGE_LIMIT}`,
    excludedSourcePages: excluded,
    chapters,
    blockCounts,
    totalBlocks: blocks.length,
    textCharacters,
    pagesWithBlocks: pagesWithBlocks.size,
    pagesWithoutBlocks,
    missingImageReferences,
    assetsInProject: project.assets.length,
    extractedRgbImageStreams,
    extractedAlphaComposites,
    extractedFilesBeyondPageLimit: countAssetsBeyondPageLimit(imageDir, REFERENCE_PAGE_LIMIT),
    pageSizePt: firstPageSize,
    referencePageFixtures: {
      pagePngs: countMatching(join(outputDir, "pages"), /\.png$/i),
      pageTexts: countMatching(join(outputDir, "text"), /^page-\d+\.txt$/),
      fullTextLines: fullText ? fullText.split(/\r?\n/).filter((line) => line.trim().length > 0).length : 0,
    },
    privacy: {
      outputPath: toRepoRelative(outputDir),
      gitIgnored: isGitIgnored(toRepoRelative(outputDir)),
      trackedFiles: trackedFilesUnder(toRepoRelative(outputDir)).length,
    },
  };
}

async function verifyArchive(archivePath: string, project: Project): Promise<Record<string, unknown>> {
  const loaded = await importProjectData(basename(archivePath), new Uint8Array(readFileSync(archivePath)));
  const assetIds = new Set(loaded.assets.map((asset) => asset.id));
  const imageBlocks = loaded.chapters.flatMap((chapter) => chapter.blocks).filter((block) => block.type === "image");
  const missing = imageBlocks.filter((block) => block.type === "image" && !assetIds.has(block.assetId)).length;
  // The reference project predates the front-matter schema, so `normalizeChapters`
  // injects one generated front-matter chapter on import. Compare only the real
  // content chapters; the injected chapter is migration behavior, not data loss.
  const contentChapters = loaded.chapters.filter((chapter) => chapterKind(chapter) !== "frontMatter");
  const expectedTitles = project.chapters.map((chapter) => chapter.title);
  const actualTitles = contentChapters.map((chapter) => chapter.title);
  const actualBlocks = contentChapters.reduce((count, chapter) => count + chapter.blocks.length, 0);
  const expectedBlocks = project.chapters.reduce((count, chapter) => count + chapter.blocks.length, 0);
  const summary = {
    imported: true,
    chapters: contentChapters.length,
    expectedChapters: expectedTitles.length,
    frontMatterInjected: loaded.chapters.length - contentChapters.length,
    blocks: actualBlocks,
    expectedBlocks,
    assets: loaded.assets.length,
    expectedAssets: project.assets.length,
    imageBlocks: imageBlocks.length,
    missingImageReferences: missing,
    layoutMode: loaded.settings.layoutMode ?? "(default)",
  };
  const titlesMatch = actualTitles.length === expectedTitles.length
    && actualTitles.every((title, index) => title === expectedTitles[index]);
  const ok = titlesMatch
    && actualBlocks === expectedBlocks
    && summary.assets === summary.expectedAssets
    && missing === 0;
  return { ...summary, ok };
}

function compileReference(projectPath: string, outputDir: string): { pdfPath: string; pages: number | null } {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const commandLine = [npm, "run", "compile:reference", "--", JSON.stringify(projectPath), JSON.stringify(outputDir)].join(" ");
  const status = runInherited(commandLine);
  if (status !== 0) throw new Error(`参考项目编译失败（退出码 ${status}）`);
  const pdfPath = join(outputDir, "main.pdf");
  if (!existsSync(pdfPath)) throw new Error(`编译结束但未找到 ${pdfPath}`);
  const info = spawnSync("pdfinfo", [pdfPath], { encoding: "utf8" });
  const match = (info.stdout ?? "").match(/^Pages:\s+(\d+)/m);
  return { pdfPath, pages: match ? Number(match[1]) : null };
}

function printCoverage(coverage: CoverageReport): void {
  const blockSummary = Object.entries(coverage.blockCounts).map(([type, count]) => `${type}=${count}`).join(", ");
  console.log("");
  console.log("== 提取覆盖率 ==");
  console.log(`源 PDF 页数: ${coverage.sourcePageCount ?? "未知"}；复刻范围: ${coverage.replicatedPageRange}（排除 ${coverage.excludedSourcePages}，预设角色卡不在编辑器目标内）`);
  console.log(`章节: ${coverage.chapters.map((chapter) => `${chapter.title}[p${chapter.fromPage}-${chapter.toPage}]`).join(" | ")}`);
  console.log(`块: ${coverage.totalBlocks}（${blockSummary}）`);
  console.log(`文本: ${coverage.textCharacters} 字符；有块页面 ${coverage.pagesWithBlocks}/${REFERENCE_PAGE_LIMIT}${coverage.pagesWithoutBlocks.length ? `；无块页面 ${coverage.pagesWithoutBlocks.join(",")}` : ""}`);
  console.log(`图片: 项目资产 ${coverage.assetsInProject}；提取 RGB 流 ${coverage.extractedRgbImageStreams}；alpha 合成 ${coverage.extractedAlphaComposites}；缺失引用 ${coverage.missingImageReferences}`);
  console.log(`页面尺寸: ${coverage.pageSizePt ? `${coverage.pageSizePt.widthPt} × ${coverage.pageSizePt.heightPt} pt` : "未知"}`);
  console.log(`页面夹具: PNG ${coverage.referencePageFixtures.pagePngs} 张 / 文本 ${coverage.referencePageFixtures.pageTexts} 页 / all.txt ${coverage.referencePageFixtures.fullTextLines} 行`);
  console.log(`隐私: 输出 ${coverage.privacy.outputPath}（gitignore=${coverage.privacy.gitIgnored}, tracked=${coverage.privacy.trackedFiles}）`);
}

function checkPrivacyAudit(): number {
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
  const push = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

  const privatePath = DEFAULT_OUTPUT;
  push("私有目录被 .gitignore 忽略", isGitIgnored(privatePath), isGitIgnored(privatePath) ? privatePath : "未忽略");
  push("build/ 被 .gitignore 忽略", isGitIgnored("build"), "build/");
  push("私有目录无跟踪文件", trackedFilesUnder(privatePath).length === 0, `tracked=${trackedFilesUnder(privatePath).length}`);
  push("build/ 无跟踪文件", trackedFilesUnder("build").length === 0, `tracked=${trackedFilesUnder("build").length}`);

  const trackedPdfs = (git(["ls-files", "--", "*.pdf"]).stdout ?? "").split(/\r?\n/).filter(Boolean);
  const unexpectedPdfs = trackedPdfs.filter((path) => !(path.startsWith("docs/samples/") && /comprehensive-/.test(path)));
  push("跟踪的 PDF 仅限自有测试样例", unexpectedPdfs.length === 0, unexpectedPdfs.length ? unexpectedPdfs.join(", ") : `${trackedPdfs.length} 个（docs/samples/comprehensive-*）`);

  const referenceNames = (git(["ls-files"]).stdout ?? "").split(/\r?\n/).filter(Boolean)
    .filter((path) => /风骸岛之龙|DoSI|stormwreck-isle-tutorial|reference-project\.json/i.test(path));
  push("仓库未跟踪参考 PDF 名称或提取物", referenceNames.length === 0, referenceNames.length ? referenceNames.join(", ") : "无");

  const packagingSurfaces = ["src", "src-tauri", "package.json", "scripts/build-installer.ps1"];
  const grep = spawnSync("git", ["grep", "-l", "-F", "stormwreck-replica/private", "--", ...packagingSurfaces], { cwd: REPO_ROOT, encoding: "utf8" });
  const mentions = (grep.stdout ?? "").split(/\r?\n/).filter(Boolean);
  push("打包/源码未引用私有目录", mentions.length === 0, mentions.length ? mentions.join(", ") : "src/、src-tauri/、安装脚本均无引用（提取管线与文档中的路径说明除外）");

  console.log("");
  console.log("== 隐私审计（--check-only） ==");
  for (const check of checks) console.log(`${check.ok ? "PASS" : "FAIL"}  ${check.name} — ${check.detail}`);
  const failed = checks.filter((check) => !check.ok).length;
  console.log(failed === 0 ? "结果：PASS" : `结果：FAIL（${failed} 项）`);
  return failed === 0 ? 0 : 4;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (!existsSync(join(REPO_ROOT, "package.json"))) throw new Error(`请从仓库根目录运行；当前根目录解析为 ${REPO_ROOT}`);

  if (options.checkOnly) {
    process.exitCode = checkPrivacyAudit();
    return;
  }

  const outputDir = resolve(REPO_ROOT, options.outputDir);
  const relativeOutput = toRepoRelative(options.outputDir);
  assertPrivateOutput(relativeOutput);
  const pdfPath = options.pdfPath || process.env.DND_REFERENCE_PDF || readManifestPdf(outputDir);
  assertPdf(pdfPath);
  console.log(`源 PDF：${pdfPath}`);
  console.log(`输出目录：${relativeOutput}（Git 忽略；仅本机使用，不随应用分发）`);
  const popplerDir = findPopplerBinDir(pdfPath);
  if (!popplerDir) {
    throw new Error("未找到支持 `-bbox-layout` 的 Poppler pdftotext（Xpdf 版本不支持该参数）。请安装 Poppler 并把其 bin 目录加入 PATH，或设置 DND_POPPLER_BIN。");
  }
  console.log(`Poppler：${popplerDir}`);
  const childEnv = childEnvWithPoppler(popplerDir);

  if (!options.skipExtract) extractReferenceMaterial(pdfPath, outputDir, childEnv);
  if (!options.skipProject) createReferenceProject(pdfPath, outputDir, childEnv);
  else if (!existsSync(join(outputDir, "reference-project.json"))) throw new Error("--skip-project 需要已存在的 reference-project.json");

  const project = JSON.parse(readFileSync(join(outputDir, "reference-project.json"), "utf8")) as Project;
  const coverage = buildCoverage(project, outputDir, pdfPath);
  writeFileSync(join(outputDir, "coverage-report.json"), JSON.stringify(coverage, null, 2), "utf8");
  printCoverage(coverage);

  let archiveSummary: Record<string, unknown> | null = null;
  let archivedPath = "";
  if (!options.skipPackage) {
    archivedPath = join(outputDir, DEFAULT_PACKAGE_NAME);
    const packaged = await packageReferenceProject(join(outputDir, "reference-project.json"), archivedPath);
    console.log(`打包完成：${relative(REPO_ROOT, packaged.output)}（${packaged.chapters} 章 / ${packaged.assets} 资产 / ${(packaged.bytes / 1048576).toFixed(1)} MB）`);
    archiveSummary = await verifyArchive(archivedPath, project);
    if (archiveSummary.ok !== true) throw new Error(`打包结果无法完整导入编辑器：${JSON.stringify(archiveSummary)}`);
    console.log(`打开验证：importProjectData 往返成功（${String(archiveSummary.chapters)} 章、${String(archiveSummary.assets)} 资产、0 缺失图片引用）`);
  }

  let compiled: { pdfPath: string; pages: number | null } | null = null;
  if (options.compile) {
    compiled = compileReference(join(outputDir, "reference-project.json"), join(outputDir, "compiled"));
    const expectedPages = Number(coverage.replicatedPageRange.split("-")[1]);
    if (compiled.pages !== expectedPages) throw new Error(`编译页数 ${String(compiled.pages)} 与复刻范围 ${String(expectedPages)} 不一致`);
    console.log(`编译完成：${relative(REPO_ROOT, compiled.pdfPath)}（${String(compiled.pages)} 页）`);
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    sourcePdf: pdfPath,
    outputDir: relativeOutput,
    coverageReport: join(relativeOutput, "coverage-report.json"),
    archive: archiveSummary ? { path: relative(REPO_ROOT, archivedPath), ...archiveSummary } : null,
    compiled: compiled ? { path: relative(REPO_ROOT, compiled.pdfPath), pages: compiled.pages } : null,
    disclaimer: "本地私有参考产物，含受版权保护的文本与图片；不得提交、打包或分发。",
  };
  writeFileSync(join(outputDir, "export-summary.json"), JSON.stringify(summary, null, 2), "utf8");
  console.log("");
  console.log("完成。若要打开项目：启动编辑器 → 项目 → 打开项目 → 选择 " + (archiveSummary ? relative(REPO_ROOT, archivedPath) : join(relativeOutput, "reference-project.json")));
  console.log("注意：这些文件仅存在于本机 Git 忽略目录，不会进入仓库或安装包。");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 3;
});
