import { fieldLabels, passiveFieldOrder, visibleStatField } from "./creatureSheet";
import { assetFileName, blockIndentMm, chapterHeadingTitle, chapterKind, chapterOpeningImageMaxHeightMm, chapterTocEntryTitle, dividerColors, findFrontMatterChapter, hasCustomHeadingUnderline, headingUnderlineDefaults, imageLayoutDefaults, imageRenderSettings, imageSpansColumns, imageWidthFactor, inlineSizes, migrateHeadingLevelScheme, pageDimensions, resolveCalloutMarker, resolveDivider, resolveHeadingUnderline, resolveImageLayout, resolveStatFieldGroup, richFieldRuns, richFlowIsSingleParagraph, richFlowLines, runsArePlain, sliceRichRuns, statAbilities } from "./model";
import type { Block, CalloutBlock, DividerBlock, HeadingBlock, HeadingLevel, ImageAsset, ImageBlock, InlineRun, Project, RichText, StatBlock, StatActionKind, TableBlock } from "./model";
import { renderReferenceProject } from "../scripts/reference-renderer";
import type { ReferenceProject } from "../scripts/reference-renderer";
import type { LayoutTemplate, PagePlan } from "./layout/types";
import { layoutDocumentFromProject, renderLatex, templateFromProject } from "./layout/backends/latex";
import { imageDataUrlSize, registerLayoutEmitHooks } from "./layout/measurement";
import type { BlockEmitContext, LayoutEmitOptions } from "./layout/measurement";

/** Escape and render an authored field through its structured inline runs. */
export function inlineLatex(runs: RichText): string {
  return runs.map(inlineRunLatex).join("");
}

/**
 * Breakable underline: each CJK character and Latin word gets its own
 * `\underline` box with `\allowbreak` between them, so a long underlined run can
 * wrap instead of producing one oversized unbreakable hbox.
 */
function underlineLatex(text: string): string {
  const parts = text.match(/[\u2E80-\u9FFF\uF900-\uFAFF]|[A-Za-z0-9]+|[\s\S]/gu) ?? [text];
  return parts.map((part) => `\\underline{${escapeLatex(part)}}`).join("\\allowbreak{}");
}

function inlineRunLatex(run: InlineRun): string {
  let latex = escapeLatex(run.text);
  const marks = run.marks ?? [];
  // Formats nest as colour → size → bold → italic → underline → strike so every
  // run stays an independent group.
  if (marks.includes("strike")) latex = `\\sout{${latex}}`;
  // LaTeX's `\underline` is one unbreakable hbox, so a long underlined rich run in
  // a narrow column becomes a huge Overfull \hbox (paragraph-390). Underline every
  // CJK character / Latin word separately and allow a line break between the boxes:
  // the rules stay contiguous within a line and the run can wrap across lines.
  if (marks.includes("underline")) latex = underlineLatex(run.text);
  if (marks.includes("italic")) latex = `\\textit{${latex}}`;
  if (marks.includes("bold")) latex = `\\textbf{${latex}}`;
  if (marks.includes("regular")) latex = `\\textmd{${latex}}`;
  if (run.size && run.size !== "md") {
    const size = inlineSizes[run.size];
    latex = `{\\fontsize{${size.pt}pt}{${size.leadingPt}pt}\\selectfont ${latex}}`;
  }
  if (run.color) latex = `\\textcolor{dnd${run.color}}{${latex}}`;
  return latex;
}

/**
 * LaTeX for one authored text field.
 *
 * Unformatted fields keep the historic `escapeLatex(value)` output byte for
 * byte, so projects without rich runs render exactly as before.
 *
 * @param block Block that owns the field.
 * @param field Rich field path (`text`, `title`, `rows[0][1]`, …).
 * @param plain Plain field value.
 * @returns Escaped text or LaTeX with inline formatting commands.
 */
export function fieldLatex(block: Block, field: string, plain: string): string {
  const runs = richFieldRuns(block, field, plain);
  return runsArePlain(runs) ? escapeLatex(plain) : inlineLatex(runs);
}

/**
 * LaTeX for a multi-line field: Enter-separated lines become natural paragraphs
 * (`\par`), blank lines stay as empty paragraphs, and `- ` / `1. ` line prefixes
 * become itemize/enumerate lists. Single-line fields keep the historic output.
 *
 * @param block Block owning the field.
 * @param field Field path.
 * @param plain Plain field value.
 * @returns LaTeX for the whole field.
 */
export function fieldFlowLatex(block: Block, field: string, plain: string): string {
  const lines = richFlowLines(block, field, plain);
  if (block.type === "statBlock") {
    // Editors commonly leave a trailing newline. The card macro ends the
    // entry itself; retain intentional blank paragraphs inside its text.
    while (lines[lines.length - 1]?.kind === "blank") lines.pop();
  }
  if (richFlowIsSingleParagraph(lines)) return fieldLatex(block, field, plain);
  const parts: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.kind === "blank") {
      parts.push("\\leavevmode\\par");
      index += 1;
      continue;
    }
    if (line.kind === "paragraph") {
      parts.push(`${inlineLatex(line.runs)}\\par`);
      index += 1;
      continue;
    }
    const kind = line.kind;
    const environment = kind === "ordered" ? "enumerate" : "itemize";
    const items: string[] = [];
    while (index < lines.length && lines[index].kind === kind) {
      items.push(`\\item ${inlineLatex(lines[index].runs)}`);
      index += 1;
    }
    parts.push(`\\begin{${environment}}${items.join("\n")}\\end{${environment}}\\par`);
  }
  return parts.join("\n");
}

function millimetresToPt(indentMm: number): number {
  return indentMm * 72 / 25.4;
}

/** Blocks whose content can carry a left indent. */
function isIndentableBlock(block: Block): boolean {
  return block.type === "paragraph" || block.type === "list" || block.type === "callout" || block.type === "table" || block.type === "statBlock";
}

/**
 * The theme owns component internals, while the flow renderer owns the gap
 * between adjacent semantic components. Keeping this boundary here avoids
 * zero-distance callout/table/stat stacks in the historic flow path.
 */
function needsFlowComponentGap(previous: Block | undefined, current: Block): boolean {
  if (!previous || previous.type === "heading" || current.type === "heading" || previous.type === "pageBreak" || current.type === "pageBreak") return false;
  const component = (block: Block): boolean => block.type === "callout" || block.type === "table" || block.type === "statBlock";
  return component(previous) || component(current);
}

/** Wrap block content in a left-indent box when the block requests one. */
function withHangingIndent(block: Block, latex: string): string {
  if (!block.hangingIndent) return latex;
  return `\begingroup\parindent=0pt\hangindent=1.5em\hangafter=1 ${latex}\par\endgroup`;
}

function withIndent(block: Block, latex: string): string {
  const indentMm = blockIndentMm(block);
  if (indentMm <= 0) return latex;
  return `\\begin{adjustwidth}{${millimetresToPt(indentMm).toFixed(2)}pt}{0pt}${latex}\\end{adjustwidth}`;
}

function headingLatex(block: HeadingBlock): string {
  const chinese = fieldLatex(block, "text", block.text);
  const english = fieldLatex(block, "english", block.english ?? "");
  const indentMm = blockIndentMm(block);
  const customUnderline = hasCustomHeadingUnderline(block);
  if (indentMm <= 0 && !customUnderline) {
    if (block.level === 0) return `\\clearpage\n\\DNDModuleTitle{${chinese}}{${english}}`;
    return `\\DNDHeading{${block.level}}{${chinese}}{${english}}`;
  }
  const underline = resolveHeadingUnderline(block);
  const indent = indentMm > 0 ? `${millimetresToPt(indentMm).toFixed(2)}pt` : "0pt";
  return `\\DNDHeadingStyled{${block.level}}{${chinese}}{${english}}{${indent}}{${underline.enabled ? 1 : 0}}{${underline.thicknessPt.toFixed(2)}}{dnd${underline.color}}{${underline.style}}`;
}

function tocEntryLevel(level: HeadingLevel): "section" | "subsection" | "subsubsection" | "paragraph" | null {
  return level === 0 ? null : level === 1 ? "section" : level === 2 ? "subsection" : level === 3 ? "subsubsection" : "paragraph";
}

export interface RenderOptions {
  includeComments?: boolean;
  /**
   * Column engine for the legacy flow path. `"multicols"` (default) keeps the
   * historic byte-for-byte output; `"native"` uses LaTeX's own `\twocolumn`
   * with `figure*`/`table*[t]` double floats (M6). Single-column projects always
   * use the historic renderer.
   */
  columnFlow?: "multicols" | "native";
  /**
   * Legacy flow only: keep cross-column images inside the current column flow
   * instead of forcing them onto a page top. Used for the front-matter guidance
   * flow, where the reference keeps decorative images inline after the cover.
   */
  flowWideImages?: boolean;
  /**
   * Native two-column only: render cross-column images as `\twocolumn[{...}]`
   * one-column bands at the block position (page break, image page-top, body
   * continues below) instead of `figure*[t]` floats. Used for front matter and
   * appendices, where a deferred float would otherwise be flushed to a trailing
   * image-only page; body chapters keep the float queue.
   */
  nativeWideImageBand?: boolean;
  /**
   * Native two-column body/appendix only: render single-column images as
   * column-width `figure[!htbp]` floats so body text fills before/after them.
   * Front matter keeps the inline `\DNDKeepIfFits` flow (prologue layout is
   * user-owned and must not change).
   */
  nativeColumnImageFloat?: boolean;
  /**
   * When set, the renderer emits the document through the page-aware LaTeX
   * backend (`src/layout/backends/latex.ts`) instead of the legacy flow path.
   * The plan comes from the WP1 composer; without it every existing caller keeps
   * the historic `multicols` flow byte for byte.
   */
  layoutPlan?: PagePlan;
  /** Page template paired with `layoutPlan`; derived from the project when absent. */
  layoutTemplate?: LayoutTemplate;
  /**
   * Page-break strategy for the planned backend. `"plan"` honours the plan's
   * page boundaries; `"structural"` only breaks for chapters, full-width
   * page-top bands and explicit page breaks.
   */
  layoutPageBreaks?: "plan" | "structural" | "plan-fixed";
  /** Emit invisible `DND-PAGE-<n>` overlays for plan<->PDF verification. */
  debugPageMarkers?: boolean;
  /**
   * Native appendix flow: measured tall stat strips start on a fresh page so a
   * strip never runs past the content bottom (M10-1 p40/p44).
   */
  nativeAppendixFlow?: boolean;
  /**
   * Internal native-flow state: a column-width image float is pending. The next
   * full-width cuted strip flushes it first, because cuted cannot package a strip
   * while a column float is pending (M9-3/M10-1).
   */
  pendingColumnFloat?: boolean;
  /**
   * Internal native-flow state: a full-width image float was already emitted and
   * may still occupy the current page. The next wide image starts a fresh page so
   * every wide image is page-top (M10 follow-up, p44).
   */
  pendingWideImage?: boolean;
  /** PDF outline offset for headings in the current chapter. */
  bookmarkLevelOffset?: number;
}

/**
 * LaTeX contract for rich headings and inline formatting.
 *
 * The theme owns the visual defaults; the renderer only reaches for a themed
 * macro when the document needs more than the default.
 *
 * Headings (`HeadingBlock.level`, editor: 0=模块标题, 1=章节, 2=节, 3=条, 4=款):
 * - level 0 → `\clearpage` + `\DNDModuleTitle{中文}{英文}`
 * - levels 1-4 without overrides → `\DNDHeading{level}{中文}{英文}`
 * - any indent or underline override →
 *   `\DNDHeadingStyled{level}{中文}{英文}{indent-pt}{underline-on}{thickness-pt}{color}{style}`
 *   where `indent-pt` is a decimal point length (`0pt`, `14.17pt`), `underline-on`
 *   is `1`/`0`, `color` is a theme token (`dndwine|dndgold|dndblue|dndink|dndsand`)
 *   and `style` is `solid|dashed|dotted` (the theme may also accept its fade
 *   styles; the editor only offers the three line styles).
 *
 * Inline runs:
 * - bold/italic/underline/strike → `\textbf`, `\textit`, `\underline`, `\sout`
 *   (the renderer adds `\usepackage[normalem]{ulem}` when a strike run exists)
 * - colour → `\textcolor{dnd<color>}{…}`
 * - size → `{\fontsize{pt}{leading}\selectfont …}` for sm/lg/xl; `md` is the
 *   surrounding size and emits nothing
 * - commands nest as colour → size → bold → italic → underline → strike.
 *
 * Indented flow blocks (paragraph/list/callout/table/statBlock):
 * `\begin{adjustwidth}{<indent-pt>}{0pt}…\end{adjustwidth}` with
 * `\usepackage{changepage}` added only when the document uses an indent.
 */

export function escapeLatex(value: string): string {
  const sentinel = "\u0000";
  const escaped = value
    .replace(/\\/g, sentinel)
    .replace(/([#$%&_{}])/g, "\\$1")
    .replace(new RegExp(sentinel, "g"), "\\textbackslash{}")
    .replace(/~/g, "\\textasciitilde{}")
    .replace(/\^/g, "\\textasciicircum{}")
    .replace(/−/g, "\\ensuremath{-}")
    .replace(/♦/g, "\\ensuremath{\\blacklozenge}");
  // Long underscore-separated identifiers otherwise produce unbreakable words
  // and overfull lines; allow a break after the escaped underscore.
  return escaped.replace(/\\_/g, "\\_\\allowbreak{}");
}

/**
 * Render a project as LaTeX.
 *
 * Without `options.layoutPlan` this is the historic flow renderer (byte for
 * byte); with a plan it emits the same document through the page-aware LaTeX
 * backend, so the editor preview and the PDF can share one `PagePlan`.
 *
 * @param project Project to render.
 * @param options Render options; `layoutPlan` switches to the planned backend.
 * @returns Complete `.tex` source.
 */
export function renderProject(project: Project, options: RenderOptions = {}): string {
  // Legacy projects are shifted once to the rich heading-level scheme; renderer
  // callers outside the editor (scripts, fixtures) get the same output as the app.
  project = migrateHeadingLevelScheme(project);
  if (project.settings.layoutMode === "source-positioned" && hasReferenceCoordinates(project)) {
    return renderReferenceProject(project as unknown as ReferenceProject);
  }
  if (options.layoutPlan) {
    // Structural mode is the documented M2 fallback: the plan supplies ordering,
    // chapter/full-width hints and diagnostics, but pagination is delegated to
    // the flow LaTeX renderer (natural page breaks), so the PDF equals the flow
    // baseline. Strict mode keeps the plan's page boundaries.
    if (options.layoutPageBreaks === "structural") return renderFlowProject(project, options);
    const template = options.layoutTemplate ?? templateFromProject(project);
    return renderLatex(options.layoutPlan, layoutDocumentFromProject(project), template, project, {
      includeComments: options.includeComments,
      pageBreaks: options.layoutPageBreaks,
      debugPageMarkers: options.debugPageMarkers,
    });
  }
  return renderFlowProject(project, options);
}

/** Route the flow path to multicols (historic default) or native `\twocolumn` (M6). */
function renderFlowProject(project: Project, options: RenderOptions): string {
  if (options.columnFlow === "native" && project.settings.twoColumn) {
    return renderNativeTwoColumnProject(project, options);
  }
  return renderLegacyProject(project, options);
}

/** Preamble lines through `\begin{document}\DNDBodySetup`. */
function documentHeadLines(project: Project, nativeTwoColumn = false): string[] {
  const lines: string[] = [
    "% Generated by D&D Module Studio. The structured project is the source of truth.",
    `\\documentclass[10pt,${project.settings.pageSize === "letter" ? "letterpaper" : "a4paper"}]{ctexart}`,
    `\\usepackage[${project.settings.pageSize === "letter" ? "letterpaper" : "a4paper"},left=54pt,right=54pt,top=54pt,bottom=54pt]{geometry}`,
  ];
  const allBlocks = project.chapters.flatMap((chapter) => chapter.blocks);
  if (allBlocks.some((block) => isIndentableBlock(block) && blockIndentMm(block) > 0)) lines.push("\\usepackage{changepage}");
  // ulem supplies both \sout (strike) and the line-breaking \uline (underline);
  // loading it whenever either mark exists keeps long underlined runs breakable.
  if (allBlocks.some((block) => Object.values(block.rich ?? {}).some((runs) => runs.some((run) => run.marks?.includes("strike") || run.marks?.includes("underline"))))) lines.push("\\usepackage[normalem]{ulem}");
  // M9-3: full-width blocks stay inline `cuted` strips (dense flow). Single-column
  // images are `figure[!htbp]` floats; the float queue is flushed with \clearpage
  // before a strip so a pending float cannot break cuted's strip packaging.
  if (nativeTwoColumn) lines.push(
    "\\usepackage{stfloats}",
    "\\usepackage{afterpage}",
    "\\usepackage{cuted}",
    "\\setlength{\\stripsep}{18pt plus 1pt minus 1pt}",
    "\\makeatletter",
    // cuted 2.0 can discard the intervening columns when another strip
    // arrives before its held strip ships. Flush only that pending state.
    "\\AtBeginDocument{\\BeforeBeginEnvironment{strip}{\\@ifundefined{hold@viper}{}{\\ifvoid\\hold@viper\\else\\clearpage\\fi}}}",
    "\\newsavebox{\\dndinlinewidebox}",
    "\\newcommand{\\DNDInlineWideImage}[2]{%",
    "  \\par\\begingroup\\sbox{\\dndinlinewidebox}{#1}%",
    "  \\dimen@=\\dimexpr\\ht\\dndinlinewidebox+\\dp\\dndinlinewidebox+\\stripsep+\\stripsep+12pt\\relax%",
    "  \\if@firstcolumn\\else\\advance\\dimen@ by \\baselineskip\\fi%",
    "  \\dimen@ii=\\pagegoal\\ifdim\\dimen@ii>\\textheight\\dimen@ii=\\textheight\\fi%",
    "  \\advance\\dimen@ii by -\\pagetotal%",
    "  \\ifdim\\dimen@>\\dimen@ii%",
    "    \\ifnum#2=1\\relax\\begin{figure*}[!tp]\\centering\\usebox{\\dndinlinewidebox}\\end{figure*}%",
    "    \\else\\clearpage\\begin{strip}\\centering\\usebox{\\dndinlinewidebox}\\end{strip}\\fi%",
    "  \\else\\begin{strip}\\centering\\usebox{\\dndinlinewidebox}\\end{strip}\\fi%",
    "  \\endgroup}",
    "\\makeatother",
  );
  if (project.settings.theme === "official-5e") {
    lines.push(`\\def\\DNDOfficialScale{${project.settings.officialLayout === "strict" ? "strict" : "adapted"}}`);
  }
  if (project.settings.theme !== "official-5e" && project.settings.allowMissingSimHeiSubstitute === true) {
    lines.push("\\def\\DNDAllowNotoHeading{1}");
  }
  lines.push("\\usepackage[hidelinks,bookmarks=true,bookmarksopen=false,bookmarksnumbered=false]{hyperref}", "\\usepackage{dnd-module}", "\\begin{document}", "\\DNDBodySetup", "\\textblockorigin{0pt}{0pt}");
  if (nativeTwoColumn) {
    // Double-float tuning from the Elsevier cas-common and IEEEtran templates
    // (M6-1 notes): let top floats fill the page instead of floating alone.
    lines.push(
      "\\setcounter{topnumber}{4}",
      "\\setcounter{bottomnumber}{3}",
      "\\setcounter{totalnumber}{5}",
      "\\setcounter{dbltopnumber}{1}",
      "\\renewcommand{\\topfraction}{.9}",
      "\\renewcommand{\\bottomfraction}{.9}",
      "\\renewcommand{\\dbltopfraction}{.9}",
      "\\renewcommand{\\dblfloatpagefraction}{.95}",
      "\\renewcommand{\\floatpagefraction}{.9}",
      "\\renewcommand{\\textfraction}{.05}",
      "\\setlength{\\dblfloatsep}{10pt plus 2pt minus 2pt}",
      "\\setlength{\\dbltextfloatsep}{12pt plus 2pt minus 2pt}",
      // Native columns are slightly narrower than multicols' measured width and
      // the reference font pairs CJK with Latin words; allow more stretch instead
      // of a handful of 0.3-9.7pt overfull lines.
      "\\setlength{\\emergencystretch}{3em}",
      "\\tolerance=2000",
      // M7-2: keep at least two lines of a paragraph on each side of a column
      // break instead of leaving a one-line orphan/widow (audit paragraph-split).
      "\\clubpenalty=10000",
      "\\widowpenalty=10000",
      // Page-top alignment for double-float pages: the kernel default centers
      // deferred wide floats vertically (\@dblfptop/bot glue); image/stat pages
      // must keep their object at the text-area top (M6-2).
      "\\makeatletter",
      "\\setlength{\\@dblfptop}{0pt}",
      "\\setlength{\\@dblfpbot}{0pt plus 1fil}",
      "\\makeatother",
    );
  }
  return lines;
}

/** Title page content (cover or title block); the caller owns the page break. */
function titlePageLines(project: Project, chapterGap = false): string[] {
  const lines: string[] = [];
  const cover = resolveCoverImage(project);
  if (cover) renderCover(project, lines, cover, chapterGap);
  else renderTitleBlock(project, lines, 8, chapterGap);
  return lines;
}

/** Title page, front matter content and table of contents (before planned pages). */
function frontMatterLines(project: Project, options: RenderOptions): string[] {
  const lines: string[] = [];
  if (project.settings.omitFrontMatter && !findFrontMatterChapter(project.chapters)) return lines;
  const frontMatter = findFrontMatterChapter(project.chapters);
  const tocEnabled = frontMatter
    ? frontMatter.blocks.some((block) => block.type === "toc")
    : Boolean(project.settings.includeTableOfContents);
  if (frontMatter) {
    // The front matter owns the cover/title page, host guidance and the
    // automatic contents. It is a structural chapter, not a numbered chapter,
    // so it never emits \DNDChapter or a table-of-contents entry.
    lines.push(...titlePageLines(project));
    // A detected cover image is rendered as the bleed title-page image; the same
    // block must not appear again in the guidance flow.
    const coverBlockId = resolveCoverImage(project)?.skipBlockId;
    const guidance = frontMatter.blocks.filter((block) => block.type !== "toc" && block.id !== coverBlockId);
    if (guidance.length > 0) {
      if (project.settings.twoColumn) lines.push("\\begin{multicols}{2}");
      guidance.forEach((block) => renderBlock(block, lines, project, options));
      if (project.settings.twoColumn) lines.push("\\end{multicols}");
    }
    if (tocEnabled) {
      lines.push("\\clearpage");
      if (project.settings.includeHeadingEntries) lines.push("\\setcounter{tocdepth}{4}");
      lines.push("\\tableofcontents", "\\clearpage");
    }
  } else {
    // Legacy projects without a front matter chapter keep the historic title
    // page + optional table of contents before the body.
    lines.push(...titlePageLines(project));
    lines.push("\\clearpage");
    if (project.settings.includeTableOfContents) {
      if (project.settings.includeHeadingEntries) lines.push("\\setcounter{tocdepth}{4}");
      lines.push("\\tableofcontents", "\\clearpage");
    }
  }
  return lines;
}

/** Native two-column renderer helpers (M6-2, feature flag `columnFlow: "native"`). */

/**
 * Chapter opening as a one-column band for `\twocolumn[<band>]`.
 *
 * The optional opening image is a paper-width bleed pinned to the page top; the
 * reserve puts the chapter title below it, then the two columns start under the
 * band on the same page.
 */
function nativeChapterBandLatex(chapter: Project["chapters"][number], project: Project, bookmark: string): string {
  const parts: string[] = [];
  const opening = chapter.openingImageAssetId
    ? project.assets.find((candidate) => candidate.id === chapter.openingImageAssetId)
    : undefined;
  if (opening) {
    // Reference chapter opening: image is the complete artwork at the paper width
    // (natural aspect, 599px/150dpi ≈ 399.5pt tall), title starts ~2pt below the
    // image. The 0.42 cap clipped the bottom, so 0.475 keeps the natural height and
    // `bleedImageLatex` no longer clips the artwork.
    const heightPt = bleedImageHeightPt(opening, project, 0.5);
    parts.push(bleedImageLatex(opening, project, heightPt), bleedReserveLatex(heightPt, 2));
  }
  parts.push(`\\DNDBandAnchor{${bookmark}}`, chapterNoPageLatex(chapter, project));
  // M9-3: the chapter title box's descender/rule must not share vertical space
  // with the first body column. An explicit strut + reserve puts the two-column
  // body strictly below the title (same page), fixing the p20 overlap where a
  // callout started at the title's baseline.
  parts.push("\\par\\null");
  return parts.join("\n");
}

function bookmarkAnchor(prefix: string, id: string): string {
  return `${prefix}-${id.replace(/[^A-Za-z0-9_-]+/g, "-")}`;
}

/** Outline level for an authored heading: section=1, subsection=2, clause=3. */
function headingBookmarkLevel(block: HeadingBlock, offset = 0): number {
  const base = block.level === 0 ? 0 : Math.max(0, block.level - 1);
  return Math.min(3, base + offset);
}

function headingBookmarkLatex(block: HeadingBlock, offset = 0): string {
  const title = [block.text, block.english].filter(Boolean).join(" ");
  return `\\DNDPdfBookmark[${headingBookmarkLevel(block, offset)}]{${escapeLatex(title)}}{${bookmarkAnchor("dnd-h", block.id)}}`;
}

/** Full-width table for a `table*[t]` double float (one logical table, no longtable). */
function nativeFullTableLatex(block: TableBlock, measuredRow?: number): string {
  const columns = block.headers.map(() => "X").join("");
  const header = block.headers.map((cell, index) => `\\DNDTableHeaderCell{${fieldLatex(block, `headers[${index}]`, cell)}}`).join(" & ");
  const rows = (measuredRow === undefined ? block.rows : [block.rows[measuredRow]]).map((row, index) => tableRow(block, row, measuredRow ?? index)).join("\n");
  const caption = measuredRow === undefined && block.caption?.trim() ? `\\DNDTableCaption{${fieldFlowLatex(block, "caption", block.caption.trim())}}` : "";
  return `${caption}\\begingroup\\DNDTableSetup\\begin{center}\\begin{tabularx}{\\linewidth}{${columns}}\\DNDTableHeaderStart ${header} \\\\ \\DNDTableHeaderEnd ${rows}\\DNDTableTail\\end{tabularx}\\end{center}\\endgroup`;
}

/** Keep cell formatting while cutting exceptionally tall cells into page-safe row fragments. */
function overflowCellFragments(block: TableBlock, rowIndex: number, columnIndex: number): string[] {
  const plain = block.rows[rowIndex]?.[columnIndex] ?? "";
  const runs = richFieldRuns(block, `rows[${rowIndex}][${columnIndex}]`, plain);
  const fragments: InlineRun[][] = [];
  let current: InlineRun[] = [];
  let length = 0;
  const flush = (): void => {
    if (current.length) fragments.push(current);
    current = [];
    length = 0;
  };
  for (const run of runs) {
    for (const character of run.text) {
      if (character === "\n") {
        flush();
        continue;
      }
      if (length >= 100) flush();
      const last = current[current.length - 1];
      if (last && last.marks === run.marks && last.color === run.color && last.size === run.size) last.text += character;
      else current.push({ ...run, text: character });
      length += 1;
    }
  }
  flush();
  return fragments.length ? fragments.map(inlineLatex) : [""];
}

/** Breakable longtable whose continuation rows retain the source columns. */
function overflowFullTableLatex(block: TableBlock): string {
  const caption = block.caption?.trim() ? `\\DNDTableCaption{${fieldFlowLatex(block, "caption", block.caption.trim())}}` : "";
  const header = block.headers.map((cell, index) => `\\DNDTableHeaderCell{${fieldLatex(block, `headers[${index}]`, cell)}}`).join(" & ");
  const width = Math.max(0.05, 0.92 / Math.max(1, block.headers.length));
  const columns = block.headers.map(() => `>{\\raggedright\\arraybackslash}m{${width.toFixed(3)}\\textwidth}`).join("");
  const rows = block.rows.map((row, rowIndex) => {
    const fragments = block.headers.map((_, columnIndex) => overflowCellFragments(block, rowIndex, columnIndex));
    const count = Math.max(...fragments.map(cell => cell.length));
    return Array.from({ length: count }, (_, segmentIndex) => {
      const cells = fragments.map((cell, columnIndex) => {
        if (cell[segmentIndex] !== undefined) return cell[segmentIndex];
        return segmentIndex > 0 && columnIndex === 0
          ? `\\DNDTableContinuationCell{${fieldLatex(block, `rows[${rowIndex}][0]`, row[0] ?? "")}}`
          : "";
      });
      return `\\DNDTableRowShade{${rowIndex}}${cells.join(" & ")} \\\\`;
    }).join("\n");
  }).join("\n");
  return `${caption}\\begingroup\\DNDLongTableSetup\\begin{longtable}{@{}${columns}@{}}\\DNDLongTableHeaderStart ${header} \\\\ \\DNDLongTableFirstHeadEnd\\DNDLongTableHeaderStart ${header} \\\\ \\DNDLongTableHeaderEnd ${rows}\\DNDLongTableTail\\end{longtable}\\DNDLongTableEnd\\endgroup`;
}

/** Measure the composed table with TeX; the tall fallback permits a cell to cross pages. */
function measuredFullTableLatex(block: TableBlock, normal: string, native: boolean): string {
  const probe = nativeFullTableLatex(block);
  const overflow = overflowFullTableLatex(block);
  const tall = native ? `\\onecolumn\n${overflow}\n\\twocolumn` : overflow;
  const ordinary = native ? `\\begin{strip}\n${normal}\n\\end{strip}` : normal;
  const longTable = native ? `\\clearpage\n\\onecolumn\n${renderTable(block)}\n\\clearpage\n\\twocolumn` : normal;
  const rowProbes = block.rows.map((_, index) => [
    `\\sbox{\\dndcomponentbox}{\\begin{minipage}{\\textwidth}${nativeFullTableLatex(block, index)}\\end{minipage}}`,
    "\\ifdim\\dimexpr\\ht\\dndcomponentbox+\\dp\\dndcomponentbox\\relax>\\dndtablemaxrowheight",
    "\\dndtablemaxrowheight=\\dimexpr\\ht\\dndcomponentbox+\\dp\\dndcomponentbox\\relax",
    "\\fi",
  ].join("\n")).join("\n");
  return [
    "\\begingroup",
    `\\sbox{\\dndcomponentbox}{\\begin{minipage}{\\textwidth}${probe}\\end{minipage}}`,
    "\\typeout{DND-FULL-TABLE-MEASURE height=\\the\\dimexpr\\ht\\dndcomponentbox+\\dp\\dndcomponentbox\\relax, limit=\\the\\textheight}",
    "\\ifdim\\dimexpr\\ht\\dndcomponentbox+\\dp\\dndcomponentbox\\relax>\\textheight",
    "\\dndtablemaxrowheight=0pt",
    rowProbes,
    "\\typeout{DND-FULL-TABLE-MAX-ROW height=\\the\\dndtablemaxrowheight}",
    "\\ifdim\\dndtablemaxrowheight>\\textheight",
    "\\typeout{DND-FULL-TABLE-OVERFLOW}",
    tall,
    "\\else",
    "\\typeout{DND-FULL-TABLE-LONG}",
    longTable,
    "\\fi",
    "\\else",
    "\\typeout{DND-FULL-TABLE-ORDINARY}",
    ordinary,
    "\\fi",
    "\\endgroup",
  ].join("\n");
}

/** Move each bleed image in front of its immediately preceding paragraph. */
function reorderBleedImageBeforeParagraph(blocks: readonly Block[]): Block[] {
  const order = [...blocks];
  for (let index = 1; index < order.length; index += 1) {
    const block = order[index];
    const previous = order[index - 1];
    if (block.type !== "image" || previous?.type !== "paragraph") continue;
    if ((block as ImageBlock & { bleed?: boolean }).bleed !== true) continue;
    order.splice(index, 1);
    order.splice(index - 1, 0, block);
  }
  return order;
}

/**
 * Native stream renderer: `\twocolumn` body, one-column bands for the title page
 * and chapter openings, `figure*`/`table*[t]` double floats for cross-column
 * blocks. The historic multicols renderer stays the default (`columnFlow`
 * omitted) and the single-column path is untouched.
 */
function headingNeighbors(block: Block, blocks: readonly Block[], index: number, project: Project, lines: string[]): void {
  if (block.type !== "heading" || project.settings.theme !== "storm-isle") return;
  const component = (b?: Block) => b?.type === "table" || b?.type === "statBlock" || b?.type === "callout" ||
    (b?.type === "image" && resolveImageLayout(b).positionMode !== "absolute");
  lines.push("\\DNDHeadingNeighbors{" + Number(component(blocks[index - 1])) + "}{" + Number(component(blocks[index + 1])) + "}");
}

function renderNativeTwoColumnProject(project: Project, options: RenderOptions): string {
  const nativeOptions: RenderOptions = { ...options, columnFlow: "native" };
  const lines = documentHeadLines(project, true);
  const numbered = Boolean(project.settings.headingNumbering);
  const frontMatter = findFrontMatterChapter(project.chapters);
  const tocEnabled = frontMatter
    ? frontMatter.blocks.some((block) => block.type === "toc")
    : Boolean(project.settings.includeTableOfContents);

  // Page 1 band: cover bleed + module title; the front-matter guidance follows in
  // two columns on the same page.
  if (frontMatter || !project.settings.omitFrontMatter) lines.push(`\\twocolumn[{\\DNDPdfBookmark[0]{${escapeLatex(project.title || "起始套组")}}{dnd-frontmatter}\n${titlePageLines(project, true).join("\n")}}]`);
  const coverBlockId = resolveCoverImage(project)?.skipBlockId;
  const guidance = frontMatter
    ? frontMatter.blocks.filter((block) => block.type !== "toc" && block.id !== coverBlockId)
    : [];
  const frontOptions: RenderOptions = { ...nativeOptions, bookmarkLevelOffset: 1 };
  guidance.forEach((block, index) => {
    headingNeighbors(block, guidance, index, project, lines);
    renderBlock(block, lines, project, frontOptions);
  });

  if (tocEnabled) {
    lines.push("\\clearpage", "\\onecolumn");
    if (project.settings.includeHeadingEntries) lines.push("\\setcounter{tocdepth}{4}");
    lines.push("\\tableofcontents", "\\clearpage");
  }

  for (const chapter of project.chapters.filter((candidate) => chapterKind(candidate) !== "frontMatter")) {
    const chapterOutlineTitle = [chapterTocEntryTitle(project.chapters, chapter, numbered), chapter.english].filter(Boolean).join(" ");
    const bookmark = `\\DNDPdfBookmark[0]{${escapeLatex(chapterOutlineTitle)}}{${bookmarkAnchor("dnd-chapter", chapter.id)}}`;
    lines.push("\\clearpage", `\\twocolumn[{${nativeChapterBandLatex(chapter, project, bookmark)}}]`);
    lines.push(`\\DNDAddTocEntry{toc}{section}{${escapeLatex(chapterOutlineTitle)}}`);
    // A bleed image is page-top artwork: emitting it after its preceding
    // paragraph lets LaTeX defer the float to a separate page, leaving the
    // paragraph and its following text before the image and an empty page after.
    // Move only bleed images one block earlier than their immediately preceding
    // paragraph; ordinary column images keep their authored position.
    const chapterBlocks = reorderBleedImageBeforeParagraph(chapter.blocks);
    // A stat directly after a wide figure* cannot rely on the column-room test
    // (the float page resets the column state, which previously clipped Ghoul's
    // actions). Such stats are rendered as a complete full-width float, and the
    // chain continues until an ordinary body block.
    let forceFullStat = false;
    // Body and appendix wide images stay floats: text after an image can fill
    // the preceding page, which is the dense-pack invariant. Only the cover and
    // chapter-opening bands are forced page-top one-column material. Single-column
    // body/appendix images use measured in-column placement (front matter keeps the
    // user-owned inline flow), and appendix stat strips get the tall-strip guard.
    const chapterOptions: RenderOptions = {
      ...nativeOptions,
      nativeColumnImageFloat: chapterKind(chapter) !== "appendix",
      nativeAppendixFlow: chapterKind(chapter) === "appendix",
    };
    chapterBlocks.forEach((block, blockIndex) => {
      if (block.type === "pageBreak") {
        // Give an explicitly empty page material to ship on consecutive breaks.
        lines.push("\\par\\ifdim\\pagetotal=0pt\\relax\\null\\fi\\clearpage");
        forceFullStat = false;
        return;
      }
      if (tocEnabled && project.settings.includeHeadingEntries && block.type === "heading") {
        const level = tocEntryLevel(block.level);
        if (level) {
          const chinese = fieldLatex(block, "text", block.text);
          const english = block.english ? ` ${fieldLatex(block, "english", block.english)}` : "";
          lines.push(`\\DNDAddTocEntry{toc}{${level}}{${chinese}${english}}`);
        }
      }
      const previous = chapterBlocks[blockIndex - 1];
      headingNeighbors(block, chapterBlocks, blockIndex, project, lines);
      // One 18pt gap between flow blocks, never one on each side. Headings own
      // their spacing; a wide block/body boundary adds a single starred gap.
      const boundaryWide = (candidate: Block | undefined): boolean => Boolean(candidate && (candidate.type === "table" || candidate.type === "callout" || candidate.type === "statBlock"));
      if (previous && block.type !== "heading" && previous.type !== "heading" && (boundaryWide(block) || boundaryWide(previous))) lines.push("\\par\\vspace*{12pt}");
      const previousTallStat = previous?.type === "statBlock" && isOverTallColumnStat(previous);
      // A stat after a wide figure or after a tall stat cannot rely on the
      // column-room test: the float/output routine resets the column state and a
      // column stat would overflow the page bottom (the 55.39pt Overfull vbox on
      // the Winged Kobold / Owlbear stat page is this case). Render the whole
      // run as complete full-width page-top stats.
      // An explicit `column` span wins over the automatic float-page guards:
      // otherwise a stat placed after an image silently becomes full-width and
      // the inspector's single-column choice appears to do nothing.
      const explicitColumnStat = block.type === "statBlock" && block.span === "column";
      if (block.type === "statBlock" && !explicitColumnStat && (forceFullStat || previousTallStat || (previous?.type === "image" && imageSpansColumns(previous.layout)))) {
        if (nativeOptions.includeComments) lines.push(`% block:${block.id}`);
        renderNativeWideBlock(block, lines, project, withIndent(block, renderStatBlock(block, project)), true, isOverTallColumnStat(block) || estimatedSplitStatHeightPt(block) > 350);
        forceFullStat = true;
        return;
      }
      if (block.type !== "statBlock") forceFullStat = false;
      else if (explicitColumnStat) forceFullStat = false;
      // A cuted strip restores the output state without always updating the
      // column room; a heading directly after a full-width strip could then be
      // typeset past the content bottom (p41 "枭熊 Owlbear" at y820). Force a
      // column break at that boundary; the heading starts the next column/page.
      const previousStrip = previous && ((previous.type === "statBlock" && previous.span === "full") || (previous.type === "table" && previous.span === "full"));
      if (block.type === "heading" && previousStrip) lines.push("\\par\\penalty-10000");
      const next = chapterBlocks[blockIndex + 1];
      // A column image can only reflow surrounding text when another flow block
      // follows it. Images directly before a heading/stat/strip have nothing to
      // slide back, so the measured inline macro is denser and avoids float pages.
      const imageCanReflow = block.type === "image" && (next?.type === "paragraph" || next?.type === "callout" || next?.type === "list");
      if (block.type === "image") chapterOptions.nativeColumnImageFloat = imageCanReflow;
      renderBlock(block, lines, project, chapterOptions);
    });
  }
  lines.push("\\end{document}");
  return lines.join("\n");
}

/** Native-mode wide-block emission (`figure*`/`table*[t]`, long-table fallback). */
function renderNativeWideBlock(block: CalloutBlock | TableBlock | StatBlock, lines: string[], project: Project, latex: string, forceFull = false, figureFloat = false): void {
  const fullWidth = block.span === "full" || forceFull;
  if (!fullWidth) {
    lines.push(latex);
    return;
  }
  if (block.type === "callout" && block.placement === "bottom") {
    // A strip can rebalance the preceding columns past the page bottom.
    // Measure at full width; oversized callouts need normal breakable page flow.
    lines.push("\\begingroup", "\\sbox{\\dndcomponentbox}{\\begin{minipage}{\\textwidth}", latex, "\\end{minipage}}",
      "\\ifdim\\dimexpr\\ht\\dndcomponentbox+\\dp\\dndcomponentbox\\relax>\\textheight",
      "\\onecolumn", latex, "\\twocolumn",
      "\\else", "\\begin{figure*}[!b]", "\\usebox{\\dndcomponentbox}", "\\end{figure*}", "\\FloatBarrier",
      "\\fi", "\\endgroup");
    return;
  }
  if (block.type === "table" && isLongTable(block) && block.rows.length > 12) {
    // longtable cannot live in a double float: give it a dedicated one-column
    // page region, then resume the two-column body.
    lines.push("\\clearpage", "\\onecolumn", measuredFullTableLatex(block, latex, false), "\\clearpage", "\\twocolumn");
    return;
  }
  const content = block.type === "table"
    ? nativeFullTableLatex(block)
    : block.type === "statBlock"
      // A full-width stat is one non-breakable box; the split interior keeps a
      // tall stat around half a page, matching the reference full-width layout.
      ? `\\begingroup\\makeatletter\\tcbset{breakable/.style={breakable@false}}\\makeatother ${renderSplitStatBlock(block, project)} \\endgroup`
      : latex;
  if (block.type === "statBlock") {
    const shortPlacement = figureFloat
      ? `\\begin{figure*}[t]\\centering ${content} \\end{figure*}`
      : `\\begin{strip}${content}\\end{strip}`;
    // The split stat contains minipages and cannot break. TeX measures the
    // actual typeset box at full width; only an oversized box switches to the
    // ordinary breakable stat, where even one long action can span pages.
    lines.push(`\\DNDStatWideMeasured{${content}}{${shortPlacement}}{\\clearpage\\onecolumn ${renderStatBlock(block, project)} \\clearpage\\twocolumn}`);
    return;
  }
  if (block.type === "table") {
    lines.push(measuredFullTableLatex(block, content, true));
    return;
  }
  // M9-3: full-width stat/table material stays inline in a cuted strip (dense
  // flow); single-column images float and are flushed before a strip.
  // cuted owns the strip's before/after separation through \stripsep; adding
  // vertical material inside the strip or another \addvspace here corrupts
  // cuted's packaging (`\bx@T` at \end{strip}).
  lines.push("\\begin{strip}", content, "\\end{strip}");
}

/** Historic flow renderer: one `multicols` run per chapter. */
function renderLegacyProject(project: Project, options: RenderOptions): string {
  const lines = documentHeadLines(project);
  lines.push(...frontMatterLines(project, options));
  const numbered = Boolean(project.settings.headingNumbering);
  const frontMatter = findFrontMatterChapter(project.chapters);
  const tocEnabled = frontMatter
    ? frontMatter.blocks.some((block) => block.type === "toc")
    : Boolean(project.settings.includeTableOfContents);
  project.chapters.filter((chapter) => chapterKind(chapter) !== "frontMatter").forEach((chapter) => {
    const chapterTitle = chapterHeadingTitle(project.chapters, chapter, numbered);
    const tocTitle = chapterTocEntryTitle(project.chapters, chapter, numbered);
    const opening = chapter.openingImageAssetId
      ? project.assets.find((candidate) => candidate.id === chapter.openingImageAssetId)
      : undefined;
    if (opening) {
      // The opening art owns the top of the chapter page (bleed through the top
      // and side margins); the chapter title follows below it. The title macro
      // must not clear the page again after the image.
      const openingHeightPt = bleedImageHeightPt(opening, project, 0.5);
      lines.push("\\clearpage", bleedImageLatex(opening, project, openingHeightPt), bleedReserveLatex(openingHeightPt, 2));
      lines.push(chapterNoPageLatex(chapter, project));
      // Absorb the small residual overflow caused by the bleed reserve + title
      // box on chapters with a full-page opening band.
      lines.push("\\vspace*{-5pt}");
    } else {
      lines.push(chapter.tocTitle?.trim()
        ? `\\DNDChapterWithToc{${escapeLatex(chapterTitle)}}{${escapeLatex(chapter.english ?? "")}}{${escapeLatex(tocTitle)}}`
        : `\\DNDChapter{${escapeLatex(chapterTitle)}}{${escapeLatex(chapter.english ?? "")}}`);
    }
    lines.push(`\\DNDAddTocEntry{toc}{section}{${escapeLatex(tocTitle)} ${escapeLatex(chapter.english ?? "")}}`);
    if (project.settings.twoColumn) lines.push("\\begin{multicols}{2}");
    chapter.blocks.forEach((block, blockIndex) => {
      const previous = blockIndex > 0 ? chapter.blocks[blockIndex - 1] : undefined;
      if (needsFlowComponentGap(previous, block)) lines.push("\\par\\vspace*{12pt}");
      if (project.settings.twoColumn && block.type === "heading") {
        const keepLines = headingKeepLines(chapter.blocks[blockIndex + 1], project);
        if (keepLines > 0) lines.push(`\\needspace{${keepLines}\\baselineskip}`);
      }
      // A heading immediately before a full-width component must not be left
      // at the bottom of the current column while the component moves out of
      // the multicols environment. Start the heading in the next column so
      // the transition remains readable in ordinary flow documents. A page
      // break is deliberate here: the following full-width block must leave
      // the multicols environment, so a column break alone can still strand
      // the heading at the bottom of the page.
      if (project.settings.twoColumn && block.type === "heading" && isWideFollowingBlock(chapter.blocks[blockIndex + 1], project)) {
        lines.push("\\clearpage");
      }
      if (tocEnabled && project.settings.includeHeadingEntries && block.type === "heading") {
        const level = tocEntryLevel(block.level);
        if (level) {
          const chinese = fieldLatex(block, "text", block.text);
          const english = block.english ? ` ${fieldLatex(block, "english", block.english)}` : "";
          lines.push(`\\DNDAddTocEntry{toc}{${level}}{${chinese}${english}}`);
        }
      }
      renderBlock(block, lines, project, options);
    });
    if (project.settings.twoColumn) lines.push("\\end{multicols}");
  });
  lines.push("\\end{document}");
  return lines.join("\n");
}

/** Chapter heading plus optional opening image, as the planned backend needs it. */
function chapterEmissionLines(chapter: Project["chapters"][number], project: Project): string[] {
  const lines: string[] = [];
  const numbered = Boolean(project.settings.headingNumbering);
  const chapterTitle = chapterHeadingTitle(project.chapters, chapter, numbered);
  const tocTitle = chapterTocEntryTitle(project.chapters, chapter, numbered);
  lines.push(chapter.tocTitle?.trim()
    ? `\\DNDChapterWithToc{${escapeLatex(chapterTitle)}}{${escapeLatex(chapter.english ?? "")}}{${escapeLatex(tocTitle)}}`
    : `\\DNDChapter{${escapeLatex(chapterTitle)}}{${escapeLatex(chapter.english ?? "")}}`);
  if (chapter.openingImageAssetId) renderOpeningImage(chapter.openingImageAssetId, lines, project);
  return lines;
}

/** Chapter heading content without the page break, used inside fixed-height bands. */
function chapterHeadingBandLatex(chapter: Project["chapters"][number], project: Project): string {
  const numbered = Boolean(project.settings.headingNumbering);
  const chapterTitle = chapterHeadingTitle(project.chapters, chapter, numbered);
  const tocTitle = chapterTocEntryTitle(project.chapters, chapter, numbered);
  const english = chapter.english ?? "";
  const tocEntry = chapter.tocTitle?.trim() ? tocTitle : chapterTitle;
  // Same expansion as \DNDChapterWithToc minus its leading \clearpage.
  return `\\section*{\\DNDTitle{${escapeLatex(chapterTitle)}}{${escapeLatex(english)}}}`;
}

/** Chapter opening image content, used inside fixed-height bands. */
function chapterOpeningImageBandLatex(chapter: Project["chapters"][number], project: Project): string {
  if (!chapter.openingImageAssetId) return "";
  const lines: string[] = [];
  renderOpeningImage(chapter.openingImageAssetId, lines, project);
  return lines.join("\n");
}

/** Content stream for one planned block (no page/column flow decisions). */
function planBlockLatex(block: Block, project: Project, options: RenderOptions, context: BlockEmitContext): string {
  const comment = options.includeComments ? `% block:${block.id}\n` : "";
  return `${comment}${planBlockBody(block, project, options, context)}`;
}

function planBlockBody(block: Block, project: Project, options: RenderOptions, context: BlockEmitContext): string {
  const fixed = context.fixed === true;
  switch (block.type) {
    case "paragraph":
      return withIndent(block, fieldFlowLatex(block, "text", block.text));
    case "heading":
      return headingLatex(block);
    case "list": {
      const items = block.items.map((item, index) => `\\item ${fieldLatex(block, `items[${index}]`, item)}`);
      return withIndent(block, [block.ordered ? "\\begin{enumerate}" : "\\begin{itemize}", ...items, block.ordered ? "\\end{enumerate}" : "\\end{itemize}"].join("\n"));
    }
    case "callout": {
      const keepKey = calloutEnvironment(block);
      const latex = withIndent(block, calloutLatex(block));
      // Fixed-height frames cannot move content to another column/page, so the
      // flow keep helpers are omitted there.
      if (fixed) return latex;
      // Read-aloud boxes are compact and may split; the other variants keep with
      // their content exactly like the flow renderer.
      return block.variant === "readAloud" ? latex : `\\DNDKeepIfFits{${keepKey}}{${latex}}`;
    }
    case "table": {
      if (fixed) return withIndent(block, renderFixedTable(block));
      const latex = withIndent(block, renderTable(block));
      if (isLongTable(block)) return latex;
      // The composer already measured and placed this table. A second
      // needspace reservation here can reject a table that fits the remaining
      // column and leaves a large, avoidable blank region in appendices.
      return latex;
    }
    case "statBlock":
      return fixed ? withIndent(block, renderStatBlock(block, project)) : `\\DNDKeepIfFits{stat}{${withIndent(block, renderStatBlock(block, project))}}`;
    case "image":
      return planImageLatex(block, project, context.span, fixed);
    case "divider": {
      const divider = resolveDivider(block);
      return `\\DNDDivider{${dividerColors[divider.color].token}}{${divider.thicknessPt}pt}{${divider.style}}`;
    }
    case "pageBreak":
    case "toc":
      return "";
    default:
      return "";
  }
}

/** Table content for fixed-height frames: tabularx at the surrounding line width. */
function renderFixedTable(block: TableBlock): string {
  const columns = block.headers.map(() => "X").join("");
  const header = block.headers.map((cell, index) => `\\DNDTableHeaderCell{${fieldLatex(block, `headers[${index}]`, cell)}}`).join(" & ");
  const rows = block.rows.map((row, index) => tableRow(block, row, index)).join("\n");
  const caption = block.caption?.trim() ? `\\DNDTableCaption{${fieldFlowLatex(block, "caption", block.caption.trim())}}` : "";
  return `${caption}\\begingroup\\DNDTableSetup\\begin{center}\\begin{tabularx}{\\linewidth}{${columns}}\\DNDTableHeaderStart ${header} \\\\ \\DNDTableHeaderEnd ${rows}\\DNDTableTail\\end{tabularx}\\end{center}\\endgroup`;
}

/** Image content for the planned backend; the plan owns page/column placement. */
function planImageLatex(block: ImageBlock, project: Project, span: BlockEmitContext["span"], fixed = false): string {
  const asset = project.assets.find((candidate) => candidate.id === block.assetId);
  if (!asset) return `\\begin{dndnotebox}图片资源缺失：${escapeLatex(block.assetId)}\\end{dndnotebox}`;
  const settings = resolveImageLayout(block);
  if (settings.positionMode === "absolute") {
    const absolute = imageRenderSettings(block, project.settings.pageSize);
    const content = imageLatexContent(block, assetFileName(asset, project.assets.indexOf(asset)), `${absolute.widthMm.toFixed(2)}mm`, absolute.heightMm ? `${absolute.heightMm.toFixed(2)}mm` : undefined);
    return `\\par\\begin{textblock*}{${absolute.widthMm.toFixed(2)}mm}(${absolute.pageXmm.toFixed(2)}mm,${absolute.pageYmm.toFixed(2)}mm)${content}\\end{textblock*}`;
  }
  const width = `${imageWidthFactor(block).toFixed(3)}${span === "full" ? "\\textwidth" : "\\columnwidth"}`;
  const height = imageMaxHeight(settings.maxHeight);
  const content = imageLatexContent(block, assetFileName(asset, project.assets.indexOf(asset)), width, height);
  const alignment = settings.alignment === "left" ? "flushleft" : settings.alignment === "right" ? "flushright" : "center";
  const flowImage = `\\par\\begin{${alignment}}\\noindent${content}\\end{${alignment}}`;
  if (!fixed && span === "full") return `\\DNDWideImage{${content}}`;
  if (!fixed && span === "column") return `\\DNDColumnImage{${flowImage}}`;
  if (!fixed && block.keepTogether && span === "column") return `\\begin{samepage}${flowImage}\\end{samepage}`;
  return flowImage;
}

/** Register the renderer's LaTeX emitters for the plan backend and TeX measurement pass. */
registerLayoutEmitHooks({
  documentHead: (project) => documentHeadLines(project),
  title: (project: Project) => titlePageLines(project),
  block: (block, project, emitOptions: LayoutEmitOptions, context: BlockEmitContext) =>
    planBlockLatex(block, project, { includeComments: emitOptions.includeComments }, context),
  chapter: (chapter, project) => chapterEmissionLines(chapter, project),
  chapterHeadingBand: (chapter, project) => chapterHeadingBandLatex(chapter, project),
  chapterOpeningImageBand: (chapter, project) => chapterOpeningImageBandLatex(chapter, project),
});


/**
 * Reserve enough room for a heading and the first part of an adjacent semantic
 * component.  Multicols can otherwise place the heading in the current column
 * and move a keep-together box to the next column, leaving an orphan title.
 * The reservation is intentionally local to component adjacency; ordinary
 * heading/body flow keeps the theme's smaller default needspace value.
 */
function headingKeepLines(block: Block | undefined, project: Project): number {
  if (!block || !project.settings.twoColumn) return 0;
  if (block.type === "table") return block.rows.length === 0 ? 11 : block.rows.length > 12 ? 16 : 12;
  if (block.type === "statBlock") return block.actions.length > 4 ? 18 : 14;
  if (block.type === "callout") return block.text.split(/\n\s*\n/).length > 2 ? 16 : 12;
  if (block.type === "image") return imageSpansColumns(block.layout) ? 16 : 12;
  return 0;
}

function isWideFollowingBlock(block: Block | undefined, project: Project): boolean {
  if (!block || !project.settings.twoColumn) return false;
  // Full-width stat blocks render in compact column flow, so a preceding heading
  // may stay in its column.
  if (block.type === "statBlock") return false;
  if (block.type === "callout" || block.type === "table") return block.span === "full";
  return block.type === "image" && imageSpansColumns(block.layout);
}

const ptPerMm = 72 / 25.4;

function paperSizePt(project: Project): { widthPt: number; heightPt: number } {
  const { width, height } = pageDimensions(project.settings.pageSize);
  return { widthPt: width * ptPerMm, heightPt: height * ptPerMm };
}

/** Height of a top-bleed image: natural aspect ratio, capped by `maxRatio`. */
function bleedImageHeightPt(asset: ImageAsset, project: Project, maxRatio: number): number {
  const { widthPt, heightPt } = paperSizePt(project);
  const size = imageDataUrlSize(asset.dataUrl);
  const aspect = size && size.width > 0 ? size.height / size.width : 0.55;
  return Math.round(Math.min(widthPt * aspect, heightPt * maxRatio) * 100) / 100;
}

/** Full-paper-width image pinned to the top page edge (bleeds through the margin). */
/**
 * Full-paper-width image pinned to the top page edge (bleeds through the margin).
 *
 * The width must use the TeX dimension `\paperwidth`, never the numeric PDF-point
 * value: ctexart's `\paperwidth` is 597.508pt = 595.276bp, so `595.28pt` would be
 * 2.23bp too narrow and leave a gap on the right edge. The TikZ unit is `bp` for
 * the same reason (the height comes from PDF-point arithmetic). The artwork is not
 * clipped: chapter opening images must show the complete image, so the height is
 * the natural aspect height (capped only to keep the page usable).
 */
function bleedImageLatex(asset: ImageAsset, project: Project, heightPt: number): string {
  return `% dnd-page-bleed\n\\begin{tikzpicture}[remember picture,overlay]\\node[anchor=north west,inner sep=0pt] at (current page.north west) {\\includegraphics[width=\\paperwidth]{assets/${assetFileName(asset, project.assets.indexOf(asset))}}};\\end{tikzpicture}%`;
}

/** Vertical skip that places following text below a bleed image pinned at y=0. */
function bleedReserveLatex(heightPt: number, gapPt = 0): string {
  // heightPt is PDF-point arithmetic; subtract the 54pt TeX top margin in a
  // dimension expression so TeX converts bp/pt instead of a hard-coded ratio.
  const gap = gapPt > 0 ? `+${gapPt}pt` : "";
  return `\\vspace*{\\dimexpr${heightPt.toFixed(2)}bp-54pt${gap}\\relax}`;
}

/** The cover asset (explicit, or auto-detected from the first front-matter image). */
interface CoverImage {
  asset: ImageAsset;
  /** Front-matter block that must leave the flow to avoid a duplicate image. */
  skipBlockId?: string;
}

function resolveCoverImage(project: Project): CoverImage | undefined {
  if (project.coverImageAssetId) {
    const asset = project.assets.find((candidate) => candidate.id === project.coverImageAssetId);
    if (asset) return { asset };
  }
  const frontMatter = findFrontMatterChapter(project.chapters);
  const first = frontMatter?.blocks.find((block) => block.type !== "toc");
  if (first?.type !== "image" || !imageSpansColumns(first.layout)) return undefined;
  const asset = project.assets.find((candidate) => candidate.id === first.assetId);
  return asset ? { asset, skipBlockId: first.id } : undefined;
}

/** Chapter title without a leading page break; a bleed opening image broke already. */
function chapterNoPageLatex(chapter: Project["chapters"][number], project: Project): string {
  const numbered = Boolean(project.settings.headingNumbering);
  const chapterTitle = chapterHeadingTitle(project.chapters, chapter, numbered);
  const tocTitle = chapterTocEntryTitle(project.chapters, chapter, numbered);
  const english = chapter.english ?? "";
  const tocEntry = chapter.tocTitle?.trim() ? tocTitle : chapterTitle;
  return `\\section*{\\DNDTitle{${escapeLatex(chapterTitle)}}{${escapeLatex(english)}}}`;
}

function renderOpeningImage(assetId: string, lines: string[], project: Project): void {
  const asset = project.assets.find((candidate) => candidate.id === assetId);
  if (!asset) return;
  lines.push(`\\begin{center}\\includegraphics[width=\\textwidth,height=${chapterOpeningImageMaxHeightMm}mm,keepaspectratio]{assets/${assetFileName(asset, project.assets.indexOf(asset))}}\\end{center}\\vspace{4pt}`);
}

function hasReferenceCoordinates(project: Project): boolean {
  return project.chapters.some((chapter) => chapter.blocks.some((block) => {
    const candidate = block as unknown as { sourcePage?: unknown; sourceBox?: unknown };
    return typeof candidate.sourcePage === "number" && typeof candidate.sourceBox === "object" && candidate.sourceBox !== null;
  }));
}

function renderCover(project: Project, lines: string[], cover: CoverImage, chapterGap = false): void {
  const heightPt = bleedImageHeightPt(cover.asset, project, 0.62);
  lines.push("\\thispagestyle{empty}", bleedImageLatex(cover.asset, project, heightPt), bleedReserveLatex(heightPt));
  renderTitleBlock(project, lines, 10, chapterGap);
  if (chapterGap) return;
  // The bleed reserve plus title block can land a few points over the first
  // page's text height on long front-matter content. Pull the following flow up
  // by the measured overflow instead of shrinking or overlapping the cover.
  lines.push("\\vspace*{-5pt}");
}

function renderTitleBlock(project: Project, lines: string[], spacing: number, chapterGap = false): void {
  // M9-2: the title page honours the per-project author/version visibility flags;
  // an absent flag keeps the historic behaviour (shown) for old projects.
  const author = project.settings.showTitleAuthor !== false && project.author?.trim() ? `\\par\\vspace{3pt}\\small\\mdseries ${escapeLatex(project.author.trim())}` : "";
  const version = project.settings.showTitleVersion !== false && project.version?.trim() ? `\\par\\scriptsize ${escapeLatex(project.version.trim())}` : "";
  // M6-3: the module title and its English subtitle share the H0 20.05pt bold
  // treatment. By default they stay on separate lines (reference layout); the
  // `titleInlineEnglish` setting keeps them on one line.
  const subtitle = project.subtitle?.trim() ? escapeLatex(project.subtitle.trim()) : "";
  const inline = project.settings.titleInlineEnglish === true;
  const english = subtitle
    ? inline
      ? `\\hspace{0.35em}{\\dndenglish\\bfseries ${subtitle}}`
      : `\\par{\\dndenglish\\bfseries ${subtitle}}`
    : "";
  const effectiveSpacing = chapterGap ? 24 : spacing;
  lines.push(`\\begin{center}\\dndheading\\color{dndwine}\\fontsize{20.05pt}{24pt}\\selectfont\\bfseries ${escapeLatex(project.title)}${english}${author}${version}\\end{center}\\vspace{${effectiveSpacing}pt}`);
}

function renderBlock(block: Block, lines: string[], project: Project, options: RenderOptions): void {
  if (options.includeComments) lines.push(`% block:${block.id}`);
  if (block.keepTogether) lines.push("\\begin{samepage}");
  switch (block.type) {
    case "paragraph": lines.push(withIndent(block, withHangingIndent(block, fieldFlowLatex(block, "text", block.text))), ""); break;
    case "heading": lines.push(`\\DNDNextHeadingAnchor{${headingBookmarkLatex(block, options.bookmarkLevelOffset)}}`, headingLatex(block)); break;
    case "list": {
      const items = block.items.map((item, index) => `\\item ${fieldLatex(block, `items[${index}]`, item)}`);
      const list = [block.ordered ? "\\begin{enumerate}" : "\\begin{itemize}", ...items, block.ordered ? "\\end{enumerate}" : "\\end{itemize}"].join("\n");
      lines.push(withIndent(block, list));
      break;
    }
    case "callout": renderWideBlock(block, lines, project, withIndent(block, calloutLatex(block)), false, options); break;
    case "table": renderWideBlock(block, lines, project, withIndent(block, renderTable(block, project.settings.twoColumn && block.span === "column" && block.rows.length > 12 && options.columnFlow !== "native")), isLongTable(block), options); break;
    case "statBlock": renderWideBlock(block, lines, project, withIndent(block, renderStatBlock(block, project)), false, options); break;
    case "image": renderImage(block, lines, project, options); break;
    case "pageBreak": lines.push("\\clearpage"); break;
    case "toc": lines.push("\\tableofcontents"); break;
    case "divider": {
      const divider = resolveDivider(block);
      lines.push(`\\DNDDivider{${dividerColors[divider.color].token}}{${divider.thicknessPt}pt}{${divider.style}}`);
      break;
    }
  }
  if (block.keepTogether) lines.push("\\end{samepage}");
}

function renderWideBlock(block: CalloutBlock | TableBlock | StatBlock, lines: string[], project: Project, latex: string, allowColumnBreak = false, options: RenderOptions = {}): void {
  // Native two-column: every stat block is first measured as one non-breakable
  // box. A box that fits the current column stays in the column flow kept
  // together (short stats fill the page beside body text); a box taller than the
  // current column room is re-typeset complete as a page-top `figure*[t]`
  // (never truncated, never split into a "（续）" continuation).
  if (options.columnFlow === "native" && project.settings.twoColumn) {
    // cuted cannot package a strip while a column image float is pending: flush
    // the float queue before emitting a full-width strip.
    const flushColumnFloat = (): void => {
      if (options.pendingColumnFloat) {
        lines.push("\\clearpage");
        options.pendingColumnFloat = false;
        options.pendingWideImage = false;
      }
    };
    if (block.type === "statBlock") {
      // Authored full-width stats use the dense inline strip with the split
      // interior; a stat too tall for one strip page falls back to a page-top
      // split `figure*` so the strip never overflows the page. Appendix strips
      // whose measured height cannot fit the remaining page start on a fresh page.
      if (block.span === "full") {
        flushColumnFloat();
        // Dense flow: keep stats as inline strips unless the split box is close to
        // a full page. The appendix guard below gives near-tall strips a fresh page
        // first, so converting them to float pages is unnecessary and leaves gaps.
        const stripHeuristic = isOverTallColumnStat(block) || estimatedSplitStatHeightPt(block) > 350;
        // Dense flow: strips that cannot fit the remaining page start on a fresh
        // page. The 200pt guard catches short strips that would otherwise be
        // placed at the page bottom and overflow the content area by a few points.
        if (options.nativeAppendixFlow && !stripHeuristic && estimatedSplitStatHeightPt(block) > 300) lines.push("\\clearpage");
        renderNativeWideBlock(block, lines, project, latex, true, stripHeuristic);
        return;
      }
      // M12-1: a single-column stat is allowed to split across columns/pages so
      // it can fill the remaining column instead of forcing a whole-block keep or
      // a full-width float. The breakable tcolorbox handles the split; the six
      // ability cells stay in one unbreakable row inside the box.
      lines.push("\\par\\vspace*{18pt}", latex, "\\par\\addvspace{18pt}");
      return;
    }
    if (block.span === "full") flushColumnFloat();
    renderNativeWideBlock(block, lines, project, latex, false);
    return;
  }
  const placement = "placement" in block ? block.placement : "here";
  const fullSpan = block.span === "full";
  if (block.type === "table" && fullSpan) latex = measuredFullTableLatex(block, latex, false);
  const bottomColumn = placement === "bottom" && project.settings.twoColumn && block.span === "column";
  const bottomPage = placement === "bottom" && !bottomColumn;
  const bottomPageFresh = bottomPage && fullSpan;
  // Single-column stat blocks that fit a column are kept together so a split
  // does not separate the title band from the first fields. Stat blocks taller
  // than a whole column stay breakable and flow across the multicols boundary:
  // wrapping them in `\DNDKeepIfFits` forced `\needspace`/`\clearpage` and left
  // large column whitespace next to stat blocks (M4 PDF p40/p41/p44). Full-width
  // stat blocks are already outside multicols and stay breakable.
  const tallColumnStat = project.settings.twoColumn
    && placement === "here"
    && block.type === "statBlock"
    && block.span === "column"
    && isOverTallColumnStat(block);
  if (block.type === "callout" && !bottomPage && block.variant !== "readAloud") {
    latex = `\\DNDKeepIfFits{${calloutEnvironment(block)}}{${latex}}`;
  }
  if (block.type === "statBlock" && !bottomPage && !tallColumnStat) {
    latex = `\\DNDKeepIfFits{stat}{${latex}}`;
  }
  if (placement === "newPage") lines.push("\\clearpage");
  if (placement === "top") lines.push("\\FloatBarrier");
  // Bottom placement is a flow instruction, not a float barrier.  In a
  // two-column document a single-column box must fill the remaining space in
  // its current column and then hand subsequent content to the next column;
  // a full-width box is already outside `multicols`, so it fills the current
  // page instead.  The theme macros keep these details out of the renderer.
  if (bottomColumn) lines.push("\\DNDBottomColumnStart");
  const longColumnTable = block.type === "table" && project.settings.twoColumn && block.span === "column" && block.rows.length > 12;
  if (longColumnTable) {
    // multicols balances its collected material at page breaks, which can
    // place a later table chunk beside an earlier one.  A local paracol flow
    // keeps the chunks in explicit left/right reading order while retaining
    // the single-column width requested by the block.
    lines.push("\\end{multicols}", "\\begin{paracol}{2}", latex, "\\end{paracol}", "\\begin{multicols}{2}");
  } else if (project.settings.twoColumn && fullSpan) {
    lines.push("\\end{multicols}");
    if (bottomPageFresh) {
      lines.push(`\\DNDBottomFullPageBlock{${latex}}`);
    } else {
      lines.push(latex);
    }
    lines.push("\\begin{multicols}{2}");
  }
  else if (bottomPageFresh) lines.push(`\\DNDBottomFullPageBlock{${latex}}`);
  else if (bottomPage) lines.push(`\\DNDBottomPageBlock{${latex}}`);
  else if (block.type !== "table") lines.push(latex);
  else if (project.settings.twoColumn && block.span === "column" && !allowColumnBreak) lines.push("\\begin{samepage}", latex, "\\end{samepage}");
  else if (project.settings.twoColumn && block.span === "column") lines.push(latex);
  else if (!(project.settings.twoColumn && fullSpan)) lines.push(latex);
  if (bottomColumn) lines.push("\\DNDBottomColumnEnd");
  if (placement === "bottom") lines.push("\\FloatBarrier");
}

function calloutEnvironment(block: CalloutBlock): "dndreadbox" | "dndnotebox" | "dndwarningbox" | "dndstorybox" | "dndimportantbox" {
  return block.variant === "readAloud"
    ? "dndreadbox"
    : block.variant === "dmNote"
      ? "dndnotebox"
      : block.variant === "warning"
        ? "dndwarningbox"
        : block.variant === "story"
          ? "dndstorybox"
          : "dndimportantbox";
}

function calloutLatex(block: CalloutBlock): string {
  const environment = calloutEnvironment(block);
  return `\\DNDCallout{${environment}}{${fieldLatex(block, "title", block.title)}}{${withHangingIndent(block, fieldFlowLatex(block, "text", block.text))}}{dnd-marker-${resolveCalloutMarker(block)}}`;
}

function tableRow(block: TableBlock, row: string[], rowIndex: number): string {
  // The theme owns row shading (the reference theme stripes even rows, the
  // official theme follows the book's tablecolor parity).
  const cells = row.map((cell, columnIndex) => fieldFlowLatex(block, `rows[${rowIndex}][${columnIndex}]`, cell));
  return `\\DNDTableRowShade{${rowIndex}}${cells.join(" & ")} \\\\`;
}

/**
 * Column-table column spec with content-proportional widths.
 *
 * Reference tables in a 233pt column use a narrow first column (e.g. the D10
 * column ~42pt) and give the descriptive column the remaining width. Equal `XX`
 * columns squeeze the descriptive text into narrow lines. Width comes from the
 * average cell length of each column, clamped to a 12% minimum and renormalised.
 */
function columnTableSpec(block: TableBlock): string {
  const columnCount = Math.max(1, block.headers.length);
  const weights = Array.from({ length: columnCount }, (_, columnIndex) => {
    const values = [block.headers[columnIndex] ?? "", ...block.rows.map((row) => row[columnIndex] ?? "")];
    const average = values.reduce((sum, value) => sum + [...value].length, 0) / Math.max(1, values.length);
    return Math.max(6, average);
  });
  const total = weights.reduce((sum, value) => sum + value, 0);
  // Reference 2-3 column tables keep the shortest (dice/label) column at roughly
  // 18% of the table width (D10 ≈42pt of a 233pt column) and give the rest to the
  // descriptive column. Tabularx X columns are ordered by their `\hsize` factor;
  // the factors must sum to the column count, so scale each weight into that range.
  const minFactor = columnCount <= 3 ? 0.18 : 0.12;
  const factors = weights.map((value) => Math.max(minFactor * columnCount, (value / total) * columnCount));
  const factorSum = factors.reduce((sum, value) => sum + value, 0);
  return factors
    .map((factor) => `>{\\raggedright\\arraybackslash\\hsize=${(factor / factorSum * columnCount).toFixed(3)}\\hsize}X`)
    .join("");
}

function renderTable(block: TableBlock, useParacol = false): string {
  // Long column tables are emitted as explicit 8-row chunks. Tabularx's
  // `\hsize`-weighted X columns are not stable under that manual chunk/header
  // repetition, so keep the historical equal-width X spec for this path; short
  // content-shaped tables use the reference-proportioned spec.
  const columns = block.span === "column" && block.rows.length > 12
    ? block.headers.map(() => "X").join("")
    : columnTableSpec(block);
  const header = block.headers.map((cell, index) => `\\DNDTableHeaderCell{${fieldLatex(block, `headers[${index}]`, cell)}}`).join(" & ");
  const rows = block.rows.map((row, index) => tableRow(block, row, index)).join("\n");
  const caption = block.caption?.trim() ? `\\DNDTableCaption{${fieldFlowLatex(block, "caption", block.caption.trim())}}` : "";
  if (block.span === "column" && block.rows.length > 12) {
    return renderChunkedColumnTable(block, columns, header, useParacol, caption);
  }
  if (block.span === "full") {
    const unit = "\\textwidth";
    const width = Math.max(0.05, 0.92 / Math.max(1, block.headers.length));
    const longColumns = block.headers.map(() => `>{\\raggedright\\arraybackslash}m{${width.toFixed(3)}${unit}}`).join("");
    // A longtable repeats its header block: first head for page 1, then the
    // running head for later pages. Both header styles come from the theme.
    return `${caption}\\begingroup\\DNDLongTableSetup\\begin{longtable}{@{}${longColumns}@{}}\\DNDLongTableHeaderStart ${header} \\\\ \\DNDLongTableFirstHeadEnd\\DNDLongTableHeaderStart ${header} \\\\ \\DNDLongTableHeaderEnd ${rows}\\DNDLongTableTail\\end{longtable}\\DNDLongTableEnd\\endgroup`;
  }
  return `${caption}\\begingroup\\DNDTableSetup\\begin{center}\\begin{tabularx}{\\linewidth}{${columns}}\\DNDTableHeaderStart ${header} \\\\ \\DNDTableHeaderEnd ${rows}\\DNDTableTail\\end{tabularx}\\end{center}\\endgroup`;
}

function isLongTable(block: TableBlock): boolean {
  return block.span === "full" || block.rows.length > 12;
}

// A single-column stat block whose text no longer fits the 233pt column box
// (around 700 characters plus action-heading overhead). Only the keep wrapper
// decision uses this heuristic: tall stat blocks stay breakable in the flow
// instead of being forced onto a fresh page.
const overTallColumnStatThreshold = 700;

function isOverTallColumnStat(block: StatBlock): boolean {
  const text = [
    block.name,
    block.english ?? "",
    block.creatureType ?? "",
    block.lines.map((line) => `${line.label}${line.value}`).join(""),
    block.actions.map((action) => `${action.name}${action.text}`).join(""),
  ].join("");
  return text.length + block.actions.length * 24 > overTallColumnStatThreshold;
}

/**
 * Approximate printed height of a full-width split stat inside one cuted strip.
 *
 * The split interior has two columns of compact stat body text, so a long stat
 * (e.g. Sinensa with its many actions) can still exceed the page height even
 * after the two-column split. A strip is unbreakable, so such stats must fall
 * back to a page-top `figure*[t]`; the estimate keeps that fallback conservative.
 */
function estimatedSplitStatHeightPt(block: StatBlock): number {
  const text = [
    block.name,
    block.english ?? "",
    block.creatureType ?? "",
    block.lines.map((line) => `${line.label}${line.value}`).join(""),
    (block.abilities ?? []).map((ability) => `${ability.label}${ability.value}`).join(""),
    block.actions.map((action) => `${action.name}${action.text}`).join(""),
  ].join("");
  // Two compact 8pt columns fit roughly 55 CJK characters per line together.
  const lines = Math.ceil(text.length / 55) + 6;
  return 90 + lines * 10.8 + 40;
}

function renderChunkedColumnTable(block: TableBlock, columns: string, header: string, useParacol: boolean, caption = ""): string {
  const chunks: string[] = [];
  for (let start = 0; start < block.rows.length; start += 8) {
    const chunkRows = block.rows.slice(start, start + 8).map((row, index) => tableRow(block, row, start + index)).join("\n");
    const chunkCaption = start === 0 ? caption : "";
    chunks.push(`${chunkCaption}\\begingroup\\DNDTableSetup\\begin{center}\\begin{tabularx}{\\linewidth}{${columns}}\\DNDTableHeaderStart ${header} \\\\ \\DNDTableHeaderEnd ${chunkRows}\\DNDTableTail\\end{tabularx}\\end{center}\\endgroup`);
  }
  if (!useParacol) return chunks.join("\\par\\smallskip\\allowbreak\\par");
  return chunks.map((chunk, index) => {
    if (index === chunks.length - 1) return chunk;
    // Flush after a left/right pair so a short chunk cannot share a page
    // with a later pair and make the physical reading order ambiguous.
    return `${chunk}${index % 2 === 0 ? "\\switchcolumn" : "\\flushpage\\switchcolumn"}`;
  }).join("");
}

function renderStatBlock(block: StatBlock, project: Project): string {
  const name = fieldLatex(block, "name", block.name);
  const english = fieldLatex(block, "english", block.english ?? "");
  const creatureType = block.creatureType ? `\\DNDCreatureType{${fieldLatex(block, "creatureType", block.creatureType)}}` : "";
  const abilityCells = statAbilities(block).map((ability, index) => `\\textbf{${ability.label}} ${fieldLatex(block, `abilities[${index}].value`, ability.value)}`);
  while (abilityCells.length < 6) abilityCells.push("{}");
  const abilityRow = `\\DNDAbilityRow{${abilityCells.join("}{")}}`;
  const { traits: actionTraits, actions } = renderStatActions(block);
  const { coreFields, otherFields, legacyTraits } = renderStatFields(block, project);
  const traits = [legacyTraits, actionTraits].filter(Boolean).join(" ");
  if (project.settings.theme === "official-5e") {
    const renderedActions = [traits, actions].filter(Boolean).join(" ");
    return `\\DNDStatBegin{${name}}{${english}}${creatureType || "\\DNDStatRule"}${coreFields}\\DNDAbilityRow{${abilityCells.join("}{")}}${otherFields}\\DNDStatActionsBegin ${renderedActions}\\DNDStatEnd`;
  }
  return `\\DNDStatBegin{${name}}{${english}}${creatureType || "\\DNDStatRule"}${coreFields}\\DNDStatAbilitiesBegin${abilityRow}\\DNDStatPassiveBegin${otherFields}${traits ? `\\DNDStatTraitBegin ${traits}` : ""}\\DNDStatActionBegin ${actions}\\DNDStatEnd`;
}

function renderStatFields(block: StatBlock, project: Project): { coreFields: string; otherFields: string; legacyTraits: string } {
  const core: string[] = [];
  const other: string[] = [];
  const legacyTraits: string[] = [];
  const ordered = new Map<string, string[]>();
  const orderedInline = new Map<string, string[]>();
  let legacyTraitSection = false;
  for (const [index, line] of block.lines.entries()) {
    if (!visibleStatField(line)) continue;
    const label = line.label.replace(/[：:]$/, "").trim();
    // Older imported cards store whole rows in the label and introduce traits
    // with an explicit section heading. Preserve rich runs across the split.
    if (project.settings.theme === "storm-isle" && !block.sheet && !line.value.trim()) {
      const runs = richFieldRuns(block, `lines[${index}].label`, line.label);
      if (/^(?:特性\s*(?:Traits)?|Traits)[：:]?$/i.test(line.label.trim())) {
        legacyTraitSection = true;
        legacyTraits.push(`\\DNDStatSection{${inlineLatex(runs)}}`);
        continue;
      }
      const separator = legacyTraitSection ? /[。．]|\.(?=\s)/ : /[：:]/;
      const at = line.label.search(separator);
      const name = inlineLatex(sliceRichRuns(runs, 0, at < 0 ? line.label.length : at));
      const value = at < 0 ? "" : inlineLatex(sliceRichRuns(runs, at + 1, line.label.length));
      if (legacyTraitSection) {
        legacyTraits.push(`\\DNDStatAction{${name}}{${value}}`);
      } else {
        const target = resolveStatFieldGroup(line, project.settings.theme) === "core" ? core : other;
        target.push(at < 0 ? `\\DNDStatUnlabelled{${name}}` : `\\DNDStatField{${name}}{${value}}`);
      }
      continue;
    }
    const isLegacyTrait = project.settings.theme === "storm-isle" && block.sheet && !line.sheetField &&
      !Object.values(fieldLabels).some((name) => name === label) && resolveStatFieldGroup(line, project.settings.theme) !== "core";
    if (isLegacyTrait) {
      legacyTraits.push(`\\DNDStatAction{${fieldLatex(block, `lines[${index}].label`, label)}}{${fieldFlowLatex(block, `lines[${index}].value`, line.value)}}`);
      continue;
    }
    const field = line.sheetField ?? (Object.entries(fieldLabels).find(([, name]) => name === label)?.[0] as typeof passiveFieldOrder[number] | undefined);
    const structured = project.settings.theme === "storm-isle" && block.sheet && field && passiveFieldOrder.includes(field);
    const rendered = structured
      ? `\\DNDStatField{${escapeLatex(label.replace(/[：:]$/, ""))}}{${fieldFlowLatex(block, `lines[${index}].value`, line.value)}}`
      : `\\DNDStatField{${fieldLatex(block, `lines[${index}].label`, line.label)}}{${fieldFlowLatex(block, `lines[${index}].value`, line.value)}}`;
    if (structured && field) {
      const list = ordered.get(field) ?? [];
      list.push(rendered);
      ordered.set(field, list);
      const inline = `\\DNDStatInlineField{${escapeLatex(label.replace(/[：:]$/, ""))}}{${fieldFlowLatex(block, `lines[${index}].value`, line.value)}}`;
      const inlineList = orderedInline.get(field) ?? [];
      inlineList.push(inline);
      orderedInline.set(field, inlineList);
    } else {
      (resolveStatFieldGroup(line, project.settings.theme) === "core" ? core : other).push(rendered);
    }
  }
  if (project.settings.theme === "storm-isle" && block.sheet) {
    for (const field of passiveFieldOrder) {
      const values = ordered.get(field) ?? [];
      if (!values.length) continue;
      if (field === "cr") {
        const proficiency = orderedInline.get("proficiency") ?? [];
        const challenge = orderedInline.get("cr") ?? [];
        other.push(proficiency.length ? `${challenge[0]}\\hspace{1.5em}${proficiency[0]}\\par` : values[0]);
      } else if (field !== "proficiency") {
        other.push(values.join(" "));
      }
    }
  }
  return { coreFields: core.join(" "), otherFields: other.join(" "), legacyTraits: legacyTraits.join(" ") };
}

function renderStatActions(block: StatBlock): { traits: string; actions: string } {
  const traits: string[] = [];
  const actions: string[] = [];
  let previousKind: StatActionKind | undefined;
  for (const [index, action] of block.actions.entries()) {
    const kind = action.kind ?? "action";
    const target = kind === "trait" ? traits : actions;
    const heading = kind !== "trait" && kind !== previousKind && kind !== "action" ? `\\DNDStatSection{${statActionKindLabel(kind)}}` : "";
    const metadata = [
      action.uses ? `使用：${escapeLatex(action.uses)}` : "",
      action.roll ? `掷骰：${escapeLatex(action.roll)}` : "",
      action.formula ? `公式：${escapeLatex(action.formula)}` : "",
    ].filter(Boolean).join("；");
    const body = `${metadata ? `\\textbf{${metadata}}\\quad ` : ""}${fieldFlowLatex(block, `actions[${index}].text`, action.text)}`;
    target.push(`${heading}\\DNDStatAction{${fieldLatex(block, `actions[${index}].name`, action.name)}}{${body}}`);
    previousKind = kind;
  }
  return { traits: traits.join(" "), actions: actions.join(" ") };
}

/**
 * Full-width split stat for native `cuted` strips: the tcolorbox title and
 * creature type span the strip, then fields/abilities sit in a left minipage and
 * actions in a right minipage. This keeps one box and roughly halves the height
 * of text-heavy stats (reference Runara layout on p38).
 */
function renderSplitStatBlock(block: StatBlock, project: Project): string {
  const name = fieldLatex(block, "name", block.name);
  const english = fieldLatex(block, "english", block.english ?? "");
  // The split stat's creature type sits on the full-width tcolorbox body before
  // the two columns; without ragged-right the short type line is justified across
  // the whole measure and the CJK characters get huge gaps (p44 Sinensa).
  const creatureType = block.creatureType
    ? `{\\raggedright \\DNDCreatureType{${fieldLatex(block, "creatureType", block.creatureType)}}\\par}`
    : "";
  const abilityCells = statAbilities(block).map((ability, index) => `\\textbf{${ability.label}} ${fieldLatex(block, `abilities[${index}].value`, ability.value)}`);
  while (abilityCells.length < 6) abilityCells.push("{}");
  const abilityRow = `\\DNDAbilityRow{${abilityCells.join("}{")}}`;
  const { traits: actionTraits, actions } = renderStatActions(block);
  const { coreFields, otherFields, legacyTraits } = renderStatFields(block, project);
  const traits = [legacyTraits, actionTraits].filter(Boolean).join(" ");
  if (project.settings.theme === "official-5e") {
    const fields = block.lines.map((line, index) => `\\DNDStatField{${fieldLatex(block, `lines[${index}].label`, line.label)}}{${fieldFlowLatex(block, `lines[${index}].value`, line.value)}}`).join(" ");
    const renderedActions = [traits, actions].filter(Boolean).join(" ");
    return `\\DNDStatBegin{${name}}{${english}}${creatureType || "\\DNDStatRule"}\\DNDStatSplitColumns{${fields}\\DNDAbilityRow{${abilityCells.join("}{")}}}{${renderedActions}}\\DNDStatEnd`;
  }
  return `\\DNDStatBegin{${name}}{${english}}${creatureType || "\\DNDStatRule"}${coreFields}\\DNDStatAbilitiesBegin${abilityRow}\\DNDStatPassiveBegin${otherFields}${traits ? `\\DNDStatTraitBegin ${traits}` : ""}\\DNDStatActionBegin ${actions}\\DNDStatEnd`;
}

function statActionKindLabel(kind: StatActionKind): string {
  return ({ trait: "特性", action: "动作", reaction: "反应", legendary: "传奇动作" } as const)[kind];
}

/** Printed height (pt) of a wide image at full text width; used for page-top policy. */
function wideImageHeightPt(block: ImageBlock, project: Project): number {
  const asset = project.assets.find((candidate) => candidate.id === block.assetId);
  const size = asset ? imageDataUrlSize(asset.dataUrl) : undefined;
  const { widthPt } = paperSizePt(project);
  const fullTextWidthPt = (widthPt - 108) * imageWidthFactor(block);
  return size && size.width > 0 ? fullTextWidthPt * (size.height / size.width) : fullTextWidthPt * 0.6;
}

function renderImage(block: ImageBlock, lines: string[], project: Project, options: RenderOptions = {}): void {
  const asset = project.assets.find((candidate) => candidate.id === block.assetId);
  if (!asset) { lines.push(`\\begin{dndnotebox}图片资源缺失：${escapeLatex(block.assetId)}\\end{dndnotebox}`); return; }
  const settings = resolveImageLayout(block);
  if (settings.positionMode === "absolute") {
    renderAbsoluteImage(block, lines, assetFileName(asset, project.assets.indexOf(asset)), project);
    return;
  }
  const span = imageSpansColumns(block.layout);
  const wideImage = project.settings.twoColumn && span;
  // Native two-column: a cross-column image is a `figure*[t]` double float, so it
  // lands at the top of a page while the previous page's body text fills normally.
  // The M6 contract is "cross-column image defaults to the full two-column width":
  // preset width factors and the imported maxHeight cap are ignored, the aspect
  // ratio is preserved, an explicit scalePercent narrows the object within the
  // measure (clamped to <=100%) and an explicitly authored heightMm is honoured.
  if (options.columnFlow === "native" && project.settings.twoColumn) {
    const requestedScale = settings.scalePercent;
    const pageWidth = pageDimensions(project.settings.pageSize).width;
    const textWidth = pageWidth - 108 * 25.4 / 72.27;
    const nativeScale = boundedNumber(requestedScale, 100, 10, 100 * (pageWidth - 10) / textWidth) / 100;
    const singleColumnTop = !span && (settings.placement === "top" || settings.placement === "newPage");
    const nativeWidth = `${span ? nativeScale.toFixed(3) : singleColumnTop ? "1.000" : imageWidthFactor(block).toFixed(3)}${span ? "\\textwidth" : "\\columnwidth"}`;
    // Height policy: the M11 cross-column contract is full two-column width. The
    // imported span maxHeight (e.g. 108mm on the user project's span-top images)
    // is a legacy preset cap; honouring it with keepaspectratio shrank those images
    // to 428pt = 88% of the measure (strict full-width FAIL). Only an explicitly
    // authored heightMm still constrains a cross-column image.
    const presetWidth = imageLayoutDefaults[block.layout].widthMm;
    const customWidth = block.widthMm !== undefined && block.widthMm > 0 && Math.abs(block.widthMm - presetWidth) > 0.01;
    const columnWidthMm = (pageWidth - 108 * 25.4 / 72.27) / 2 - 10.5 * 25.4 / 72.27;
    const explicitWidth = customWidth ? `${Math.min(block.widthMm!, wideImage ? pageWidth - 10 : singleColumnTop ? columnWidthMm : Infinity).toFixed(2)}mm` : undefined;
    const explicitHeight = block.heightMm !== undefined && block.heightMm > 0 ? `${block.heightMm.toFixed(2)}mm` : undefined;
    const requestedHeight = explicitHeight ?? (span ? undefined : imageMaxHeight(settings.maxHeight));
    const nativeContent = imageLatexContent(block, assetFileName(asset, project.assets.indexOf(asset)), explicitWidth ?? nativeWidth, requestedHeight);
    // M11-2 bleed option: a cross-column image can bleed through the page side
    // and top margins (not only cover/chapter openings). Controlled by the image
    // block field `bleed` (or edgeStyle "bleed") so the editor can expose it later.
    const bleedWide = wideImage && ((block as ImageBlock & { bleed?: boolean }).bleed === true
      || (block.edgeStyle as string) === "bleed");
    if (bleedWide) {
      const size = imageDataUrlSize(asset.dataUrl);
      const { widthPt: pageWidthPt } = paperSizePt(project);
      const naturalHeight = size && size.width > 0 ? pageWidthPt * (size.height / size.width) : pageWidthPt * 0.5;
      const bleedHeight = Math.round(Math.min(naturalHeight, (paperSizePt(project).heightPt - 108) * 0.72) * 100) / 100;
      const bleedGraphic = naturalHeight <= bleedHeight
        ? `\\includegraphics[width=\\paperwidth]{assets/${assetFileName(asset, project.assets.indexOf(asset))}}`
        : `\\includegraphics[width=\\paperwidth,trim=0 ${(naturalHeight - bleedHeight).toFixed(2)}bp 0 0,clip]{assets/${assetFileName(asset, project.assets.indexOf(asset))}}`;
      if (settings.reflow === "allow") {
        // Explicit opt-in: the image may be deferred so later body text can
        // refill the current page, but the float queue still owns its order.
        lines.push(`\\afterpage{\\begin{figure*}[t]\\vspace*{-54pt}\\centering\\makebox[\\textwidth][c]{${bleedGraphic}}\\end{figure*}}`, "");
      } else {
        // Default strict mode: flush preceding text, place the image at the
        // next physical page top, then flush it before following source blocks.
        // This prevents afterpage/figure* from crossing later headings or text.
        lines.push(
          "\\clearpage",
          `\\begin{figure*}[t]\\vspace*{-54pt}\\centering\\makebox[\\textwidth][c]{${bleedGraphic}}\\end{figure*}`,
          "\\clearpage",
          "",
        );
      }
      options.pendingColumnFloat = false;
      options.pendingWideImage = false;
      return;
    }
    if (wideImage) {
      if (settings.placement === "top" || settings.placement === "newPage") {
        // A cross-column top image is a real double-column float. `span-top`
        // must be allowed to move to the next page top so the current page can
        // keep filling with source-order body text. `page-top` is the explicit
        // full-page preset and retains its strict page break contract.
        if (settings.placement === "newPage") {
          lines.push("\\clearpage", "\\begin{figure*}[t]", "\\centering", nativeContent, "\\end{figure*}", "\\FloatBarrier", "");
        } else if (settings.reflow === "strict") {
          // Strict span-top keeps source order by flushing the preceding page and
          // the float queue before following blocks are emitted. The image keeps
          // the same figure* geometry as allow mode; only page ownership changes.
          lines.push("\\clearpage", "\\begin{figure*}[t]", "\\centering", nativeContent, "\\end{figure*}", "\\FloatBarrier", "");
        } else {
          // Do not place a barrier after span-top. The float remains ordered,
          // while following source text may fill the current page before the
          // image is emitted at the next double-column page top.
          lines.push("\\begin{figure*}[t]", "\\centering", nativeContent, "\\end{figure*}", "");
          options.pendingWideImage = true;
        }
        if (settings.placement === "newPage" || settings.reflow === "strict") options.pendingWideImage = false;
        return;
      }
      if (block.layout === "span-wide" || (customWidth ? block.widthMm! > textWidth : nativeScale > 1)) {
        // Reserve the complete painted box, including frame and caption.
        const band = `\\makebox[\\textwidth][c]{\\adjustbox{max totalheight=.85\\textheight}{${nativeContent}}}`;
        if (settings.reflow === "allow") {
          lines.push("\\begin{figure*}[tp]", "\\noindent" + band, "\\end{figure*}");
          options.pendingWideImage = true;
        } else {
          lines.push(`\\twocolumn[{${band}}]`);
          options.pendingWideImage = false;
        }
        return;
      }
      if (block.layout === "span-inline") {
        if (options.pendingColumnFloat || options.pendingWideImage) {
          lines.push("\\clearpage");
          options.pendingColumnFloat = false;
          options.pendingWideImage = false;
        }
        lines.push(`\\DNDInlineWideImage{${nativeContent}}{${settings.reflow === "allow" ? "1" : "0"}}`, "");
      } else {
        lines.push("\\begin{strip}", "\\centering", nativeContent, "\\end{strip}", "");
      }
      options.pendingWideImage = false;
      return;
    }
    if ((settings.placement === "top" || settings.placement === "newPage") && !wideImage) {
      // A single-column top image is a column float. `clearpage` would flush
      // both columns and create the large blank page seen with tall maps.
      // `newPage` remains an explicit page break, while `top` lets preceding
      // body text refill the current column before the image lands at a top.
      if (settings.placement === "newPage") lines.push("\\clearpage");
      lines.push("\\begin{figure}[!t]", "\\centering", nativeContent, "\\end{figure}", "");
      options.pendingColumnFloat = false;
      return;
    }
    if (options.nativeColumnImageFloat && settings.reflow === "allow") {
      // M13-1: a real column-width float. The `!htb` spec deliberately excludes the
      // `p` float class so a short image can never become an image-only float page;
      // body text fills the column before the image while the float moves to the
      // next column/page top, which is the refill behaviour the user expects.
      lines.push("\\begin{figure}[!htb]", "\\centering", nativeContent, "\\end{figure}", "");
      options.pendingColumnFloat = true;
      return;
    }
    lines.push("\\par", nativeContent, "\\par");
    return;
  }
  // Cross-column images belong at the top of their own page: leave the
  // multicols environment, then start a fresh page so the image is not drawn
  // below preceding text or headings. The front-matter guidance flow keeps
  // decorative images inline (the cover already owns the bleed position).
  if (wideImage) lines.push("\\end{multicols}");
  if (wideImage && options.flowWideImages !== true) lines.push("\\clearpage");
  else if (!wideImage && (settings.placement === "newPage" || settings.placement === "top")) lines.push("\\clearpage");
  if (settings.placement === "bottom") lines.push("\\vfill");
  const width = `${imageWidthFactor(block).toFixed(3)}${span ? "\\textwidth" : "\\columnwidth"}`;
  const height = imageMaxHeight(settings.maxHeight);
  const content = imageLatexContent(block, assetFileName(asset, project.assets.indexOf(asset)), width, height);
  const alignment = settings.alignment === "left" ? "flushleft" : settings.alignment === "right" ? "flushright" : "center";
  // Page-top cross-column images must start exactly at the text-area top (y=54pt):
  // no preset Y offset and no center/list topsep; cancel TeX's first-box \topskip.
  // Horizontal alignment and X offset still apply inside the text measure.
  const wideAlignment = alignment === "flushleft" ? "\\raggedright" : alignment === "flushright" ? "\\raggedleft" : "\\centering";
  const flowImage = wideImage
    ? `\\par\\vspace*{\\dimexpr-\\topskip\\relax}\\begingroup${wideAlignment}\\noindent\\hspace*{${formatMillimetres(settings.offsetXmm, 0, -50, 50)}}${content}\\par\\endgroup\\vspace*{-5pt}`
    : `\\par\\vspace*{${formatMillimetres(settings.offsetYmm, 0, -50, 50)}}\\begin{${alignment}}\\noindent\\hspace*{${formatMillimetres(settings.offsetXmm, 0, -50, 50)}}${content}\\end{${alignment}}`;
  // A normal single-column image is an indivisible minipage. Keep it together
  // when a two-column page has insufficient room in the current column; wide
  // presets retain their explicit multicols exit/return semantics.
  if (settings.placement === "here" && !span) lines.push(`\\DNDKeepIfFits{image}{${flowImage}}`);
  else lines.push(flowImage);
  if (project.settings.twoColumn && span) lines.push("\\begin{multicols}{2}");
}

function renderAbsoluteImage(block: ImageBlock, lines: string[], filename: string, project: Project): void {
  const settings = imageRenderSettings(block, project.settings.pageSize);
  const x = settings.pageXmm;
  const y = settings.pageYmm;
  const width = settings.widthMm;
  const height = settings.heightMm ? `${settings.heightMm.toFixed(2)}mm` : undefined;
  const content = imageLatexContent(block, filename, `${width.toFixed(2)}mm`, height);
  lines.push(`\\par\\begin{textblock*}{${width.toFixed(2)}mm}(${x.toFixed(2)}mm,${y.toFixed(2)}mm)${content}\\end{textblock*}`);
}

function imageMaxHeight(maxHeight: number): string | undefined {
  const height = boundedNumber(maxHeight, 0, 0, 260);
  return height > 0 ? `${height.toFixed(2)}mm` : undefined;
}

function imageLatexContent(block: ImageBlock, filename: string, width: string, height?: string): string {
  const settings = resolveImageLayout(block);
  const imageWidth = settings.edgeStyle === "line" ? "\\dimexpr\\linewidth-2\\fboxrule\\relax" : "\\linewidth";
  const options = [`width=${imageWidth}`];
  if (height) options.push(`height=${height}`);
  options.push("keepaspectratio");
  let image = settings.fit === "cover" && height
    ? `\\begin{tikzpicture}\\pgfmathsetlengthmacro{\\dndimagewidth}{${imageWidth}}\\pgfmathsetlengthmacro{\\dndimageheight}{${height}}\\path[use as bounding box,clip] (0,0) rectangle (\\dndimagewidth,\\dndimageheight);\\node[inner sep=0pt] at (0.5*\\dndimagewidth,0.5*\\dndimageheight) {\\adjustbox{min size={\\dndimagewidth}{\\dndimageheight}}{\\includegraphics[width=\\dndimagewidth]{assets/${filename}}}};\\end{tikzpicture}`
    : `\\includegraphics[${options.join(",")}]{assets/${filename}}`;
  if (settings.positionMode === "absolute") {
    const id = Array.from(new TextEncoder().encode(block.id), byte => byte.toString(16).padStart(2, "0")).join("");
    // Measure the painted graphic, excluding the surrounding minipage and caption.
    image = `\\begingroup\\setbox0=\\hbox{${image}}\\special{pdf:ann width \\the\\wd0 \\space height \\the\\ht0 \\space depth \\the\\dp0 \\space << /Subtype /Link /F 3 /Border [0 0 0] /Contents (DND-IMAGE-${id}) >>}\\box0\\endgroup`;
  }
  const framed = settings.edgeStyle === "line"
    ? `\\begingroup\\setlength{\\fboxsep}{0pt}\\fcolorbox{dndgold}{white}{${image}}\\endgroup`
    : settings.edgeStyle === "shadow"
      ? `\\begin{tcolorbox}[enhanced,frame hidden,boxrule=0pt,boxsep=0pt,drop shadow southeast={black!20!white},left=0pt,right=0pt,top=0pt,bottom=0pt]${image}\\end{tcolorbox}`
      : image;
  const caption = block.caption ? `\\par\\noindent\\small\\textit{${fieldLatex(block, "caption", block.caption)}}` : "";
  return `\\noindent\\begin{minipage}[t]{${width}}\\setlength{\\parindent}{0pt}\\centering\\noindent${framed}${caption}\\end{minipage}`;
}

function boundedNumber(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(maximum, Math.max(minimum, value as number));
}

function formatMillimetres(value: number | undefined, fallback: number, minimum: number, maximum: number): string {
  return `${boundedNumber(value, fallback, minimum, maximum).toFixed(2)}mm`;
}
