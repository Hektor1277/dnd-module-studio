// M4-4 desktop measurement cache generator.
//
// Runs the real LaTeX measurement pass for one project, writes a versioned
// measurement cache next to the project (`<projectPath>.measurement-cache.json`)
// and optionally produces offline evidence: cache -> plan/density -> structural
// PDF.
//
// Usage (from the repository root, TeX Live on PATH):
//   npx vite-node scripts/measure-project.ts --project <proj.dndproj|project.json> \
//     [--out <cache.json>] [--block-context flow|fixed] [--no-front-matter-heading]
//     [--evidence <dir>] [--pdf]
//
// Conventions:
// - Default output path is `<projectPath>.measurement-cache.json`, matching the
//   Tauri command `read_measurement_cache(projectPath)` that reads that sidecar.
// - Default adapter options match the editor plan builder
//   (`adaptProjectForLayout(project)`, no synthetic front-matter heading);
//   `--front-matter-heading` reproduces the M3 reference density plan
//   (includeFrontMatterHeading: true).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { importProjectData } from "../src/storage";
import { assetFileName, chapterKind, migrateHeadingLevelScheme } from "../src/model";
import type { Block, Project } from "../src/model";
import { adaptProjectForLayout } from "../src/layout/projectAdapter";
import { applyAutoColumnDensity } from "../src/layout/density";
import { composeLayout } from "../src/layout/composer";
import {
  createMeasurementCache,
  measureProjectWithLatex,
  resolveProjectMeasurements,
} from "../src/layout/measurement";
import type { LatexMeasurementIo, MeasurementCache } from "../src/layout/measurement";
import type { LayoutDocument, LayoutTemplate, MeasurementMap, PagePlan } from "../src/layout/types";
import { renderProject } from "../src/renderer";
import { stageTheme } from "./theme-files";

interface CliOptions {
  projectPath: string;
  outPath: string;
  blockContext: "flow" | "fixed";
  frontMatterHeading: boolean;
  evidenceDir?: string;
  buildPdf: boolean;
  /** Reuse an existing cache file instead of running the TeX measurement pass. */
  reuseCachePath?: string;
}

function parseArgs(argv: readonly string[]): CliOptions {
  let projectPath = "";
  let outPath = "";
  let blockContext: "flow" | "fixed" = "flow";
  let frontMatterHeading = true; // M2/M3 reference adapter variant is the default
  let evidenceDir: string | undefined;
  let buildPdf = false;
  let reuseCachePath: string | undefined;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--project") projectPath = argv[++index] ?? "";
    else if (arg === "--out") outPath = argv[++index] ?? "";
    else if (arg === "--block-context") {
      const value = argv[++index] ?? "flow";
      if (value !== "flow" && value !== "fixed") throw new Error(`未知 block context：${value}`);
      blockContext = value;
    } else if (arg === "--front-matter-heading") frontMatterHeading = true;
    else if (arg === "--no-front-matter-heading") frontMatterHeading = false;
    else if (arg === "--evidence") evidenceDir = argv[++index] ?? "";
    else if (arg === "--pdf") buildPdf = true;
    else if (arg === "--reuse-cache") reuseCachePath = argv[++index] ?? "";
    else if (arg === "--help" || arg === "-h") {
      console.log("用法：npx vite-node scripts/measure-project.ts --project <项目路径> [--out <cache>] [--block-context flow|fixed] [--no-front-matter-heading] [--evidence <dir>] [--pdf]");
      process.exit(0);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  if (!projectPath) throw new Error("缺少 --project <项目路径>");
  const absolute = resolve(projectPath);
  if (!existsSync(absolute)) throw new Error(`项目文件不存在：${absolute}`);
  return {
    projectPath: absolute,
    outPath: outPath ? resolve(outPath) : `${absolute}.measurement-cache.json`,
    blockContext,
    frontMatterHeading,
    evidenceDir: evidenceDir ? resolve(evidenceDir) : undefined,
    buildPdf,
    reuseCachePath: reuseCachePath ? resolve(reuseCachePath) : undefined,
  };
}

function dataUrlBytes(dataUrl: string): Buffer {
  const comma = dataUrl.indexOf(",");
  const header = comma >= 0 ? dataUrl.slice(0, comma) : "";
  const payload = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return header.includes("base64") ? Buffer.from(payload, "base64") : Buffer.from(decodeURIComponent(payload), "utf8");
}

/** Write referenced image assets next to the LaTeX document. */
function writeAssets(project: Project, dir: string): number {
  const referenced = new Set<string>();
  for (const chapter of project.chapters) {
    if (chapter.openingImageAssetId) referenced.add(chapter.openingImageAssetId);
    for (const block of chapter.blocks) if (block.type === "image") referenced.add(block.assetId);
  }
  if (project.coverImageAssetId) referenced.add(project.coverImageAssetId);
  mkdirSync(join(dir, "assets"), { recursive: true });
  let written = 0;
  for (const [index, asset] of project.assets.entries()) {
    if (!referenced.has(asset.id)) continue;
    writeFileSync(join(dir, "assets", assetFileName(asset, index)), dataUrlBytes(asset.dataUrl));
    written += 1;
  }
  return written;
}

async function loadProject(projectPath: string): Promise<Project> {
  if (/\.(dndproj|zip)$/i.test(projectPath)) {
    const bytes = new Uint8Array(readFileSync(projectPath));
    const name = projectPath.split(/[\\/]/).pop() ?? "project.dndproj";
    return migrateHeadingLevelScheme(await importProjectData(name, bytes));
  }
  return migrateHeadingLevelScheme(JSON.parse(readFileSync(projectPath, "utf8")) as Project);
}

function compilePdf(dir: string): { ok: boolean; pages: number; overfull: number; errors: number } {
  const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: dir, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
  writeFileSync(join(dir, "compile.log"), `${result.stdout ?? ""}${result.stderr ?? ""}`, "utf8");
  const logPath = join(dir, "main.log");
  const log = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
  const overfull = (log.match(/Overfull \\[vh]box/g) ?? []).length;
  const errors = (log.match(/^! /gm) ?? []).length;
  const pdfInfo = spawnSync("pdfinfo", ["main.pdf"], { cwd: dir, encoding: "utf8" });
  const pages = Number.parseInt(/Pages:\s+(\d+)/.exec(pdfInfo.stdout)?.[1] ?? "0", 10);
  return { ok: result.status === 0 && overfull === 0 && errors === 0, pages, overfull, errors };
}

function pdftotextPages(dir: string, pages: number): string[] {
  return Array.from({ length: pages }, (_, index) =>
    spawnSync("pdftotext", ["-f", String(index + 1), "-l", String(index + 1), "main.pdf", "-"], { cwd: dir, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).stdout ?? "");
}

function blockText(block: Block): string {
  const raw = (() => {
    switch (block.type) {
      case "paragraph":
      case "heading":
        return block.text;
      case "callout":
        return block.title || block.text;
      case "table":
        return block.caption?.trim() || block.headers[0] || "";
      case "statBlock":
        return block.name;
      case "image":
        return block.caption;
      case "list":
        return block.items[0] ?? "";
      default:
        return "";
    }
  })();
  return raw.replace(/\s+/g, "").replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, "-").slice(0, 12);
}

const root = resolve(import.meta.dirname, "..");

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  console.log(`project: ${options.projectPath}`);
  const project = await loadProject(options.projectPath);
  const adapted = adaptProjectForLayout(project, options.frontMatterHeading ? { includeFrontMatterHeading: true } : {});
  const template: LayoutTemplate = adapted.template;
  const document: LayoutDocument = adapted.document;
  const synthetic = adapted.synthetic;

  // Real LaTeX measurement pass (same block context the plan builder will use).
  const measureDir = join(root, "build", "layout-engine", "measure-project", "measure");
  mkdirSync(join(measureDir, "assets"), { recursive: true });
  writeAssets(project, measureDir);
  stageTheme(project.settings.theme, measureDir, root);
  const io: LatexMeasurementIo = {
    mkdir: (path) => mkdirSync(path, { recursive: true }),
    writeFile: (path, content) => writeFileSync(path, content, "utf8"),
    readFile: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
    },
    compile: (texFile, dir) => {
      const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", texFile], { cwd: dir, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
      writeFileSync(join(dir, "measure-compile.log"), `${result.stdout ?? ""}${result.stderr ?? ""}`, "utf8");
      return { ok: result.status === 0, log: `${result.stdout ?? ""}${result.stderr ?? ""}` };
    },
  };
  let measurements: MeasurementMap;
  if (options.reuseCachePath) {
    const reused = JSON.parse(readFileSync(options.reuseCachePath, "utf8")) as MeasurementCache;
    measurements = reused.measurements;
    console.log(`measurement: reused ${Object.keys(measurements).length} entries from ${options.reuseCachePath}`);
  } else {
    console.log(`measurement: running real LaTeX pass (blockContext=${options.blockContext}, ${adapted.stats.blocks} blocks)…`);
    measurements = measureProjectWithLatex(project, template, {
      dir: measureDir,
      io,
      document,
      synthetic,
      blockContext: options.blockContext,
      includeComments: false,
    });
  }
  const cache: MeasurementCache = createMeasurementCache(project, template, measurements, {
    blockContext: options.blockContext,
    generator: "scripts/measure-project.ts",
  });
  mkdirSync(dirname(options.outPath), { recursive: true });
  writeFileSync(options.outPath, JSON.stringify(cache, null, 2), "utf8");
  console.log(`cache: ${options.outPath} (${Object.keys(cache.measurements).length} entries, fingerprint ${cache.fingerprint})`);

  const summary: Record<string, unknown> = {
    project: { path: options.projectPath, id: project.id, blocks: adapted.stats.blocks, chapters: adapted.stats.sections },
    cache: {
      path: options.outPath,
      fingerprint: cache.fingerprint,
      schemaVersion: cache.schemaVersion,
      calibrationVersion: cache.calibrationVersion,
      blockContext: cache.blockContext,
      measuredBlocks: cache.stats.measuredBlocks,
      complete: cache.stats.complete,
    },
    adapter: { frontMatterHeading: options.frontMatterHeading, stats: adapted.stats, warnings: adapted.warnings },
  };

  if (options.evidenceDir || options.buildPdf) {
    const evidenceDir = options.evidenceDir ?? join(root, "build", "layout-engine", "m4-measurement-cache");
    mkdirSync(join(evidenceDir, "assets"), { recursive: true });
    const cacheText = readFileSync(options.outPath, "utf8");
    const resolved = resolveProjectMeasurements(project, template, cacheText, { document, synthetic });
    const basePlan = composeLayout(document, template, resolved.measurements);
    const density = applyAutoColumnDensity({ document, template, measurements: resolved.measurements, plan: basePlan, maxRounds: 2 });
    const plan: PagePlan = density.plan;
    const adjustedProject: Project = {
      ...project,
      chapters: project.chapters.map((chapter) => ({
        ...chapter,
        blocks: chapter.blocks.map((block) => block.type === "statBlock" && density.convertedBlockIds.includes(block.id) ? { ...block, span: "column" as const, layoutHints: { ...(block.layoutHints ?? {}), span: "column" as const } } : block),
      })),
    };
    writeFileSync(join(evidenceDir, "measurement-cache.json"), cacheText, "utf8");
    writeFileSync(join(evidenceDir, "page-plan.json"), JSON.stringify(plan, null, 2), "utf8");
    writeFileSync(join(evidenceDir, "template.json"), JSON.stringify(template, null, 2), "utf8");
    writeFileSync(join(evidenceDir, "density.json"), JSON.stringify({ convertedBlockIds: density.convertedBlockIds, skipped: density.skipped, report: density.report }, null, 2), "utf8");
    // Keep fixture.layoutDocument in sync with the plan: converted stat blocks are
    // shown with span=column hints so WP5 can compare plan and document directly.
    const convertedIds = new Set(density.convertedBlockIds);
    const adjustedDocument: LayoutDocument = {
      ...document,
      sections: document.sections.map((section) => ({
        ...section,
        blocks: section.blocks.map((block) => (convertedIds.has(block.id) ? { ...block, hints: { ...block.hints, span: "column" as const } } : block)),
      })),
    };
    const blockById = new Map<string, Block>();
    for (const chapter of project.chapters) for (const block of chapter.blocks) blockById.set(block.id, block);
    writeFileSync(join(evidenceDir, "fixture.json"), JSON.stringify({
      fixture: options.projectPath.replace(root, "<repo>"),
      cacheFingerprint: cache.fingerprint,
      measurementSource: resolved.source,
      measurementWarnings: resolved.warnings,
      adapterFrontMatterHeading: options.frontMatterHeading,
      convertedBlockIds: density.convertedBlockIds,
      densityReport: density.report,
      layoutDocument: {
        sections: adjustedDocument.sections.map((section) => ({
          id: section.id,
          kind: section.kind,
          title: section.title,
          blocks: section.blocks.map((block) => ({ id: block.id, kind: block.kind, hints: block.hints })),
        })),
      },
      synthetic,
      blockText: Object.fromEntries([...blockById].map(([blockId, block]) => [blockId, blockText(block)])),
      planStats: plan.stats,
      planDiagnostics: plan.diagnostics,
    }, null, 2), "utf8");

    let pdf: { ok: boolean; pages: number; overfull: number; errors: number } | null = null;
    if (options.buildPdf) {
      const tex = renderProject(adjustedProject, {
        includeComments: true,
        layoutPlan: plan,
        layoutTemplate: template,
        layoutPageBreaks: "structural",
      });
      writeFileSync(join(evidenceDir, "main.tex"), tex, "utf8");
      writeAssets(project, evidenceDir);
      stageTheme(project.settings.theme, evidenceDir, root);
      pdf = compilePdf(evidenceDir);
      const pagesText = pdftotextPages(evidenceDir, pdf.pages);
      const blank = pagesText.filter((text) => text.trim().length === 0).length;
      const placements = plan.placements.filter((placement) => !placement.blockId.includes("::") && blockById.has(placement.blockId));
      const pageTexts = pagesText.map((text) => text.replace(/\s+/g, "").replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, "-"));
      const mapping = placements.map((placement) => {
        const needle = blockText(blockById.get(placement.blockId)!);
        return needle.length > 0 && (pageTexts[placement.page - 1] ?? "").includes(needle);
      });
      const meanBottomGap = ((): number => {
        const gaps: number[] = [];
        for (let page = 1; page <= pdf.pages; page += 1) {
          const box = spawnSync("pdftotext", ["-bbox", "-f", String(page), "-l", String(page), "main.pdf", "-"], { cwd: evidenceDir, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }).stdout ?? "";
          const matches = [...box.matchAll(/<word [^>]*yMax="([\d.]+)"/g)];
          gaps.push(matches.length === 0 ? 740.89 : 841.89 - Math.max(...matches.map((match) => Number.parseFloat(match[1]))) - 54);
        }
        return Number((gaps.reduce((sum, gap) => sum + gap, 0) / Math.max(1, gaps.length)).toFixed(2));
      })();
      writeFileSync(join(evidenceDir, "verify.json"), JSON.stringify({
        mode: "cache -> density plan -> structural PDF",
        measurementSource: resolved.source,
        measurementWarnings: resolved.warnings,
        cacheStatus: resolved.cacheStatus,
        density: { convertedBlockIds: density.convertedBlockIds, report: density.report },
        plan: { pages: plan.pages.length, placements: plan.placements.length, stats: plan.stats },
        pdf: { ...pdf, blankPages: blank, meanBottomGapPt: meanBottomGap },
        blockPageMapping: { total: mapping.length, matched: mapping.filter(Boolean).length },
      }, null, 2), "utf8");
      summary.pdf = { ...pdf, blankPages: blank, meanBottomGapPt: meanBottomGap };
    }

    // Reference parity (M3 density artifact) is reported, never auto-claimed.
    const referencePath = join(root, "build", "layout-density-plan.json");
    if (existsSync(referencePath)) {
      const reference = JSON.parse(readFileSync(referencePath, "utf8")) as { convertedBlockIds?: string[]; plan?: PagePlan };
      summary.reference = {
        convertedBlocks: reference.convertedBlockIds?.length ?? 0,
        planPages: reference.plan?.pages.length ?? 0,
        sameConversions: (reference.convertedBlockIds ?? []).length === density.convertedBlockIds.length && (reference.convertedBlockIds ?? []).every((id) => density.convertedBlockIds.includes(id)),
      };
    }
    summary.evidenceDir = evidenceDir;
    summary.density = { convertedBlockIds: density.convertedBlockIds, pagesBefore: density.report.pagesBefore, pagesAfter: density.report.pagesAfter, basePlanPages: basePlan.pages.length, measurementEntries: Object.keys(resolved.measurements).length };
    writeFileSync(join(evidenceDir, "report.json"), JSON.stringify(summary, null, 2), "utf8");
  }

  console.log(JSON.stringify(summary, null, 2));
  const failed = options.buildPdf && summary.pdf !== undefined && (summary.pdf as { ok: boolean }).ok === false;
  process.exit(failed ? 1 : 0);
}

await main();
