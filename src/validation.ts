import type { Block, Chapter, Project } from "./model";
import { chapterKind, chapterKindLabels, chapterKindRank, isChapterKind } from "./model";
import { isThemeName } from "./themes";
import { sheetIssues } from "./creatureSheet";

/** Project metadata that the “序” owns and save/compile validation requires. */
export type RequiredProjectField = "title" | "subtitle" | "author" | "version";

export const requiredProjectFieldLabels: Readonly<Record<RequiredProjectField, string>> = {
  title: "项目标题",
  subtitle: "项目副标题",
  author: "作者或制作组",
  version: "版本号",
};

/**
 * Which required project metadata fields are still blank.
 *
 * The fields are edited at the top of the “序” (and shown read-only in page
 * settings). Save refuses to write a project package without them, and compile
 * rejects the project through `validateProject`.
 *
 * @param project Project to inspect.
 * @returns Blank required fields in display order.
 */
export function missingRequiredProjectFields(project: Project): RequiredProjectField[] {
  return (Object.keys(requiredProjectFieldLabels) as RequiredProjectField[])
    .filter((field) => !String(project[field] ?? "").trim());
}

export function validateProject(project: Project): string[] {
  const errors: string[] = [];
  if (!project || project.schemaVersion !== 1) errors.push("项目版本不受支持。");
  for (const field of missingRequiredProjectFields(project)) errors.push(`${requiredProjectFieldLabels[field]}不能为空。`);
  if (!project.settings || !isThemeName(project.settings.theme)) errors.push("项目主题不受支持。");
  if (!project.chapters?.length) errors.push("项目至少需要一个章节。");
  validateChapterStructure(project, errors);
  const ids = new Set<string>();
  const addId = (id: string, label: string) => { if (!id) errors.push(`${label}缺少 ID。`); else if (ids.has(id)) errors.push(`发现重复 ID：${id}。`); else ids.add(id); };
  for (const chapter of project.chapters ?? []) {
    addId(chapter.id, "章节");
    if (!chapter.title?.trim()) errors.push("章节标题不能为空。");
    for (const block of chapter.blocks ?? []) {
      addId(block.id, "内容块");
      validateBlock(block, project, errors);
    }
    if (chapter.openingImageAssetId && !project.assets.some((asset) => asset.id === chapter.openingImageAssetId)) errors.push(`章节大图资源不存在：${chapter.openingImageAssetId}。`);
  }
  for (const asset of project.assets ?? []) addId(asset.id, "图片资源");
  if (project.coverImageAssetId && !project.assets.some((asset) => asset.id === project.coverImageAssetId)) errors.push(`封面图片资源不存在：${project.coverImageAssetId}。`);
  return errors;
}

/**
 * Structural rules for chapter kinds and the automatic contents component.
 *
 * The “序” is mandatory and unique: it must exist, be the first chapter, and no
 * other chapter may claim its kind. Supported document order is
 * `[序] [body chapters…] [appendices…]`: any number of appendices after at least
 * one body chapter, and exactly one TOC block as the last block of the “序”
 * (and nowhere else). Save and compile both use these errors.
 *
 * @param project Project to inspect.
 * @param errors Array appended to; also returned for direct use.
 * @returns The same array for callers that only check structure.
 */
export function validateChapterStructure(project: Project, errors: string[] = []): string[] {
  const chapters = project.chapters ?? [];
  let frontMatterCount = 0;
  let bodyChapterCount = 0;
  let appendixCount = 0;
  let highestRank = 0;
  chapters.forEach((chapter, index) => {
    const rawKind = chapter.kind;
    if (rawKind !== undefined && !isChapterKind(rawKind)) {
      errors.push(`章节“${chapter.title || chapter.id}”的类型不受支持：${String(rawKind)}。`);
      return;
    }
    const kind = chapterKind(chapter);
    const rank = chapterKindRank(kind);
    if (rank < highestRank) {
      errors.push(kind === "frontMatter"
        ? "章节顺序无效：“序”必须位于全文最前。"
        : `章节顺序无效：“${chapter.title || chapter.id}”是${chapterKindLabels[kind]}，不能出现在更靠后的章节类型之前。`);
    }
    highestRank = Math.max(highestRank, rank);
    if (kind === "frontMatter") {
      frontMatterCount += 1;
      if (frontMatterCount > 1) errors.push("项目只能有一个“序”。");
      if (index !== 0) errors.push("“序”必须位于全文最前。");
    }
    if (kind === "chapter") bodyChapterCount += 1;
    if (kind === "appendix") appendixCount += 1;
    validateTocPlacement(chapter, kind, errors, project.settings.omitToc === true);
  });
  if (frontMatterCount === 0 && !project.settings.omitFrontMatter) errors.push("项目必须包含一个“序”。");
  if (appendixCount > 0 && bodyChapterCount === 0) errors.push("附录必须位于正文章节之后：项目至少需要一个正文章节。");
  return errors;
}

function validateTocPlacement(chapter: Chapter, kind: ReturnType<typeof chapterKind>, errors: string[], omitted: boolean): void {
  const blocks = chapter.blocks ?? [];
  const tocIndexes = blocks.flatMap((block, index) => block.type === "toc" ? [index] : []);
  if (kind !== "frontMatter") {
    if (tocIndexes.length) errors.push(`目录组件只能出现在“序”中：“${chapter.title || chapter.id}”包含目录。`);
    return;
  }
  if (omitted && tocIndexes.length > 0) {
    errors.push("项目已关闭自动目录，但“序”仍包含目录组件。");
    return;
  }
  if (tocIndexes.length === 0 && !omitted) errors.push("“序”缺少自动目录组件。");
  if (tocIndexes.length > 1) errors.push("“序”只能包含一个目录组件。");
  const lastIndex = tocIndexes.at(-1);
  if (lastIndex !== undefined && lastIndex !== blocks.length - 1) errors.push("目录必须位于“序”的末尾。");
}

function validateBlock(block: Block, project: Project, errors: string[]): void {
  if (block.type === "heading" && !block.text?.trim()) errors.push(`标题块“${block.id}”内容为空。`);
  if (block.type === "table") {
    if (!block.headers.length) errors.push(`表格“${block.id}”至少需要一列。`);
    block.rows.forEach((row, index) => { if (row.length !== block.headers.length) errors.push(`表格“${block.id}”第 ${index + 1} 行列数不匹配。`); });
  }
  if (block.type === "statBlock") {
    for (const issue of sheetIssues(block)) errors.push(`生物资料块“${block.name || block.id}”：${issue}。`);
    if (!block.name?.trim()) errors.push(`生物资料块“${block.id}”名称不能为空。`);
    if ((block.abilities?.length ?? 0) > 6) errors.push(`生物资料块“${block.id}”的能力值不能超过六项。`);
  }
  if (block.type === "image" && !project.assets.some((asset) => asset.id === block.assetId)) errors.push(`图片块“${block.id}”引用的资源不存在：${block.assetId}。`);
}
