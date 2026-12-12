import { assetFileName } from "../src/model";

interface SourceBox { x: number; y: number; width: number; height: number; unit: "pt" | "xml-px"; }
interface ReferenceAsset { id: string; name: string; mimeType: string; dataUrl: string; }
type Corner = "nw" | "ne" | "sw" | "se";
interface SourceBorder { color: string; width: number; }
interface SourceUnderline { x: number; y: number; width: number; height: number; }
interface ReferenceBlock {
  id: string;
  type: "paragraph" | "heading" | "image" | "layoutRect" | "pageBreak";
  headingLevel?: 0 | 1 | 2 | 3 | 4;
  text?: string;
  assetId?: string;
  fill?: string;
  stroke?: string;
  /** Vertical rules of a callout background, drawn on the left and right edge. */
  sideBorder?: SourceBorder;
  /** Per-edge overrides when the left and right rules differ. */
  leftBorder?: SourceBorder;
  rightBorder?: SourceBorder;
  /** Horizontal rules of a callout background, drawn on the top and bottom edge. */
  topBorder?: SourceBorder;
  bottomBorder?: SourceBorder;
  /** Corner decorations of a callout background. */
  cornerShape?: "circle" | "triangle";
  cornerColor?: string;
  cornerSize?: number;
  corners?: Corner[];
  /** Gold rule the source PDF draws under this heading, in page points. */
  sourceUnderline?: SourceUnderline;
  sourcePage?: number;
  sourceColumn?: "left" | "right" | "full";
  sourceBox?: SourceBox;
  sourceFontSize?: number;
  sourceFontFamily?: string;
  sourceColor?: string;
  sourceBold?: boolean;
  sourceLine?: boolean;
}
export interface ReferenceProject {
  chapters: Array<{ id: string; title: string; blocks: ReferenceBlock[] }>;
  assets: ReferenceAsset[];
  settings: { sourcePageSizes?: Record<string, { widthPt: number; heightPt: number }> };
}

/**
 * `textblock*` positions the top-left corner of its content at (x, y) on the
 * page, so every source box is written in page coordinates exactly as
 * extracted from the PDF. The content is set with `\noindent` and a zero
 * paragraph indent: the source x of a line already includes any paragraph
 * indent, and the inherited 2em indent used to push headings right by their
 * own title size.
 */
const TEXT_Y_FINE_TUNE_PT = 0.4;

/**
 * Heading blocks use a `\parbox[t]`, whose first ink row sits higher inside the
 * box than the `\rlap` used for body lines. Shift headings down so their ink
 * top meets the reference heading ink; the source box top is the font-metric
 * top, not the ink top.
 */
const HEADING_Y_OFFSET_PT = 2.6;

/**
 * Source gold rules are painted at the reference rule position; after the
 * theme heading sizes and the heading ink shift, the ink-to-rule gap needs a
 * per-class correction to stay at the measured 1.9pt reference gap.
 */
const RULE_Y_OFFSET_PT = new Map([[18, 0.18], [21, 2.36]]);

/**
 * pdftotext/pdftohtml report page geometry in PDF big points (bp), while
 * `textblock*` takes TeX points (pt). 1pt = 72/72.27bp, so a 308.28bp x
 * coordinate has to be written as 309.44pt; writing it as 308.28pt lands the
 * content 1.15bp left of the source.
 */
const PT_PER_BP = 72.27 / 72;

// Reference PDF sizes (TeX points) per pdftohtml font-size class, used only to
// scale source line boxes when the theme heading size is larger.
const REFERENCE_FONT_SIZE_PT = new Map([[30, 20.15], [24, 16.11], [21, 14.09], [18, 12.04], [14, 9.03], [13, 8.53]]);

const CJK_CHARACTER = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef\u2018\u2019\u201c\u201d]/;
const HEADING_TOKEN = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef\u2018\u2019\u201c\u201d]+|\s+|[^\s]+/g;

function isCjkCharacter(character: string): boolean {
  return CJK_CHARACTER.test(character);
}

/**
 * Split a heading into CJK and Latin runs so each script uses its source font
 * (SimHei vs Candara). Whitespace inside a Latin run stays a normal space; a
 * space at the CJK/Latin boundary becomes the theme's 0.35em gap.
 */
function headingSegmentLatex(text: string): string {
  const segments: Array<{ kind: "cjk" | "latin"; text: string; gapBefore: boolean }> = [];
  let pendingGap = false;
  for (const token of text.match(HEADING_TOKEN) ?? []) {
    if (/^\s+$/.test(token)) {
      pendingGap = true;
      continue;
    }
    const kind = isCjkCharacter(token[0]) ? "cjk" : "latin";
    const previous = segments.at(-1);
    if (previous && previous.kind === kind) {
      previous.text += (pendingGap && kind === "latin" ? " " : "") + token;
      pendingGap = false;
      continue;
    }
    segments.push({ kind, text: token, gapBefore: segments.length > 0 && pendingGap });
    pendingGap = false;
  }
  return segments.map((segment) => {
    const family = segment.kind === "cjk" ? "\\dndsourceheading" : "\\dndenglish";
    const gap = segment.gapBefore ? "\\hspace{0.35em}" : "";
    return `${gap}{${family}\\bfseries{}${escapeLatex(segment.text)}}`;
  }).join("");
}

export function renderReferenceProject(project: ReferenceProject): string {
  const lines = [
    "% Private source-positioned reference fixture.",
    "\\documentclass[10pt,a4paper]{ctexart}",
    "\\usepackage[a4paper,left=54pt,right=54pt,top=54pt,bottom=54pt]{geometry}",
    "\\usepackage{dnd-module}",
    "\\definecolor{dndmuted}{HTML}{808080}",
    "\\definecolor{dndsourceplum}{RGB}{100,68,74}",
    "\\definecolor{dndsourcegray}{RGB}{190,190,190}",
    // The theme requests `FakeBold=` on a family that xeCJK ignores, so SimHei
    // headings render at regular weight. Define a heading family with the valid
    // AutoFakeBold feature; 3 matches the reference stroke density.
    "\\IfFontExistsTF{SimHei}{\\newCJKfontfamily{\\dndsourceheading}{SimHei}[AutoFakeBold=3]}{\\let\\dndsourceheading\\dndheading}",
    "\\begin{document}",
  ];
  const blocks = project.chapters.flatMap((chapter) => chapter.blocks);
  const pages = [...new Set(blocks.map((block) => block.sourcePage).filter((page): page is number => typeof page === "number"))].sort((a, b) => a - b);
  pages.forEach((page, index) => {
    if (index > 0) lines.push("\\clearpage");
    const pageSize = project.settings.sourcePageSizes?.[String(page)] ?? { widthPt: 595.28, heightPt: 841.89 };
    lines.push(
      `\\global\\pdfpagewidth=${pageSize.widthPt.toFixed(2)}bp`,
      `\\global\\pdfpageheight=${pageSize.heightPt.toFixed(2)}bp`,
      `\\paperwidth=${pageSize.widthPt.toFixed(2)}pt`,
      `\\paperheight=${pageSize.heightPt.toFixed(2)}pt`,
      "\\thispagestyle{empty}",
      "\\null",
    );
    const pageBlocks = blocks.filter((block) => block.sourcePage === page && block.type !== "pageBreak");
    // Backgrounds first: every layoutRect is painted before any text or image,
    // so a stripe/panel can never cover the body it belongs to.
    pageBlocks.filter((block) => block.type === "layoutRect").sort(sourceOrder).forEach((block) => renderPositionedBlock(block, project, lines));
    pageBlocks.filter((block) => block.type === "image").sort(sourceOrder).forEach((block) => renderPositionedBlock(block, project, lines));
    pageBlocks.filter((block) => block.type !== "image" && block.type !== "layoutRect").sort(sourceOrder).forEach((block) => renderPositionedBlock(block, project, lines));
  });
  lines.push("\\end{document}");
  return lines.join("\n");
}

function sourceOrder(left: ReferenceBlock, right: ReferenceBlock): number {
  return (left.sourceBox?.y ?? 0) - (right.sourceBox?.y ?? 0) || (left.sourceBox?.x ?? 0) - (right.sourceBox?.x ?? 0);
}

function renderPositionedBlock(block: ReferenceBlock, project: ReferenceProject, lines: string[]): void {
  const box = block.sourceBox;
  if (!box) return;
  const scale = (box.unit === "xml-px" ? 1 / 1.498 : 1) * PT_PER_BP;
  const x = (box.x * scale).toFixed(2);
  const headingOffset = block.type === "heading" ? HEADING_Y_OFFSET_PT : 0;
  const y = (box.y * scale + TEXT_Y_FINE_TUNE_PT + headingOffset).toFixed(2);
  const width = Math.max(8, box.width * scale);
  const height = Math.max(8, box.height * scale);
  let content = "";
  let blockWidth = width.toFixed(2);
  if (block.type === "layoutRect") {
    const geometry = layoutRectContent(block, width, height);
    blockWidth = geometry.width;
    content = geometry.content;
  } else if (block.type === "paragraph" || block.type === "heading") {
    const size = sourceFontSizePt(block.sourceFontSize, block.type === "heading" ? 10.5 : 8.5);
    const family = headingFamily(block.sourceFontFamily);
    const color = sourceColorName(block.sourceColor);
    const bold = block.type === "heading"
      ? /SimHei/i.test(block.sourceFontFamily ?? "")
      : Boolean(block.sourceBold);
    const leading = (size * (block.type === "heading" ? 1.2 : 1.8)).toFixed(2);
    const face = `\\begingroup${family}\\color{${color}}\\fontsize{${size.toFixed(2)}pt}{${leading}pt}\\selectfont`;
    // `{}` terminates the weight control word before the first CJK glyph;
    // xeCJK makes CJK characters letters, so `\bfseries文` would be parsed as
    // one undefined control sequence.
    const weightPrefix = bold ? "\\bfseries{}" : "\\mdseries{}";
    if (block.type === "heading") {
      // Headings wrap inside the source column instead of overflowing it. A
      // heading extracted from a left/right column can never use the opposite
      // column's width, even when its source font size maps to H1: the source
      // chapter-title pages are the only full-width headings.
      const pageTextRight = (595.28 - 54) * PT_PER_BP;
      const columnRight = box.x * scale < 297 * PT_PER_BP ? 287.28 * PT_PER_BP : pageTextRight;
      const rightLimit = block.sourceColumn === "full" ? pageTextRight : columnRight;
      const available = Math.max(8, rightLimit - box.x * scale);
      // The replica uses the theme's exact heading sizes, which are wider than
      // some source heading boxes (H1 +24%, H2 +13%); grow the wrap box with
      // the same ratio so one source line stays one rendered line, but never
      // past the containing column.
      const referenceSize = REFERENCE_FONT_SIZE_PT.get(block.sourceFontSize ?? 0) ?? 0;
      const widthRatio = referenceSize > 0 ? Math.max(1, size / referenceSize) : 1;
      const wrapWidth = Math.min(available + 6, Math.max(available * 0.5, width * widthRatio + 6));
      blockWidth = wrapWidth.toFixed(2);
      // Chinese runs use SimHei (\dndheading), English runs use Candara
      // (\dndenglish); both request bold so the theme's fake-bold settings
      // reproduce the reference stroke density.
      content = `\\parbox[t]{${wrapWidth.toFixed(2)}pt}{\\raggedright{\\color{${color}}\\fontsize{${size.toFixed(2)}pt}{${leading}pt}\\selectfont ${headingSegmentLatex(block.text ?? "")}}}`;
    } else {
      // A single source line keeps its measured width; `\rlap` keeps it out of
      // the paragraph width so sub-point glyph-bearing differences never
      // produce an Overfull hbox.
      content = `\\rlap{${face}${weightPrefix}\\mbox{${escapeLatex(block.text ?? "")}}\\endgroup}`;
    }
  } else if (block.type === "image" && block.assetId) {
    const asset = project.assets.find((candidate) => candidate.id === block.assetId);
    if (!asset) return;
    content = `\\includegraphics[width=${width.toFixed(2)}pt,height=${height.toFixed(2)}pt,keepaspectratio]{assets/${assetFileName(asset, project.assets.indexOf(asset))}}`;
  } else return;
  lines.push(`% block:${block.id}`, `\\begin{textblock*}{${blockWidth}pt}(${x}pt,${y}pt)\\parindent=0pt\\noindent${content}\\end{textblock*}`);
  if (block.type === "heading" && block.sourceUnderline) {
    const underline = block.sourceUnderline;
    const ruleX = (underline.x * PT_PER_BP).toFixed(2);
    const ruleOffset = RULE_Y_OFFSET_PT.get(block.sourceFontSize ?? 0) ?? 0;
    const ruleY = (underline.y * PT_PER_BP + ruleOffset).toFixed(2);
    const ruleWidth = (underline.width * PT_PER_BP).toFixed(2);
    const ruleHeight = (underline.height * PT_PER_BP).toFixed(2);
    lines.push(
      `% underline:${block.id}`,
      `\\begin{textblock*}{${ruleWidth}pt}(${ruleX}pt,${ruleY}pt)\\parindent=0pt\\noindent\\textcolor{dndgold}{\\rule{${ruleWidth}pt}{${ruleHeight}pt}}\\end{textblock*}`,
    );
  }
}

/**
 * Draw a callout background as one TikZ picture: fill first, then the source's
 * edge rules, then the corner decorations. The picture baseline is the bottom
 * of the box, so the rectangle covers `y .. y + height` from the block's top.
 */
function layoutRectContent(block: ReferenceBlock, width: number, height: number): { content: string; width: string } {
  const fill = block.fill ?? "white";
  const left = block.leftBorder ?? block.sideBorder;
  const right = block.rightBorder ?? block.sideBorder;
  const top = block.topBorder;
  const bottom = block.bottomBorder;
  const leftWidth = (left?.width ?? 0) * PT_PER_BP;
  const rightWidth = (right?.width ?? 0) * PT_PER_BP;
  const topWidth = (top?.width ?? 0) * PT_PER_BP;
  const bottomWidth = (bottom?.width ?? 0) * PT_PER_BP;
  const points: string[] = [];
  // Fix the picture bounding box to the panel itself: corner dots are centred
  // on the corners and would otherwise widen the box by their radius, pushing
  // the whole panel right by that amount.
  points.push(`\\useasboundingbox (0,0) rectangle (${width.toFixed(2)},${height.toFixed(2)});`);
  const fillLeft = leftWidth;
  const fillRight = Math.max(fillLeft + 0.1, width - rightWidth);
  const fillBottom = bottomWidth;
  const fillTop = Math.max(fillBottom + 0.1, height - topWidth);
  points.push(`\\path[fill=${fill}] (${fillLeft.toFixed(2)},${fillBottom.toFixed(2)}) rectangle (${fillRight.toFixed(2)},${fillTop.toFixed(2)});`);
  if (left) {
    points.push(`\\path[fill=${left.color}] (0,0) rectangle (${leftWidth.toFixed(2)},${height.toFixed(2)});`);
  }
  if (right) {
    points.push(`\\path[fill=${right.color}] (${(width - rightWidth).toFixed(2)},0) rectangle (${width.toFixed(2)},${height.toFixed(2)});`);
  }
  if (top) {
    points.push(`\\path[fill=${top.color}] (0,${(height - topWidth).toFixed(2)}) rectangle (${width.toFixed(2)},${height.toFixed(2)});`);
  }
  if (bottom) {
    points.push(`\\path[fill=${bottom.color}] (0,0) rectangle (${width.toFixed(2)},${bottomWidth.toFixed(2)});`);
  }
  const cornerColor = block.cornerColor ?? block.stroke ?? fill;
  const cornerSize = (block.cornerSize ?? 3) * PT_PER_BP;
  for (const corner of block.corners ?? []) {
    if (block.cornerShape === "triangle") {
      const leg = cornerSize;
      const triangles: Record<Corner, string> = {
        nw: `(0,${height.toFixed(2)}) -- (${leg.toFixed(2)},${height.toFixed(2)}) -- (0,${(height - leg).toFixed(2)}) -- cycle`,
        ne: `(${width.toFixed(2)},${height.toFixed(2)}) -- (${(width - leg).toFixed(2)},${height.toFixed(2)}) -- (${width.toFixed(2)},${(height - leg).toFixed(2)}) -- cycle`,
        sw: `(0,0) -- (${leg.toFixed(2)},0) -- (0,${leg.toFixed(2)}) -- cycle`,
        se: `(${width.toFixed(2)},0) -- (${(width - leg).toFixed(2)},0) -- (${width.toFixed(2)},${leg.toFixed(2)}) -- cycle`,
      };
      points.push(`\\fill[${cornerColor}] ${triangles[corner]};`);
    } else {
      const centers: Record<Corner, string> = {
        nw: `(0,${height.toFixed(2)})`, ne: `(${width.toFixed(2)},${height.toFixed(2)})`,
        sw: `(0,0)`, se: `(${width.toFixed(2)},0)`,
      };
      points.push(`\\fill[${cornerColor}] ${centers[corner]} circle[radius=${cornerSize.toFixed(2)}pt];`);
    }
  }
  const content = `\\smash{\\makebox[0pt][l]{\\begin{tikzpicture}[x=1pt,y=1pt,baseline=0pt]${points.join("")}\\end{tikzpicture}}}`
    + `\\rule{0pt}{${height.toFixed(2)}pt}\\hspace{${width.toFixed(2)}pt}`;
  return { content, width: width.toFixed(2) };
}

function headingFamily(sourceFamily: string | undefined): string {
  if (/SimHei/i.test(sourceFamily ?? "")) return "\\dndheading";
  if (/Candara/i.test(sourceFamily ?? "")) return "\\dndenglish";
  if (/TimesNewRoman/i.test(sourceFamily ?? "")) return "\\dndtimes";
  return "";
}

function sourceColorName(sourceColor: string | undefined): string {
  if (sourceColor === "#80122f") return "dndwine";
  if (sourceColor === "#404040") return "dndcalloutink";
  if (/^#7e7e7e(?:ff)?$|^#808080(?:ff)?$/i.test(sourceColor ?? "")) return "dndmuted";
  return "black";
}

function sourceFontSizePt(xmlSize: number | undefined, fallback: number): number {
  if (!xmlSize) return fallback;
  // Source-positioned pages keep the PDF's measured heading geometry. These are
  // the actual rendered sizes, not the theme's streaming H0/H1 styles: 24 -> 16
  // and 21 -> 14 keep a source heading on its original single line, while the
  // theme's 20.05/15.95 values would wrap it into the following body text.
  const sourceSizes = new Map([[30, 20.05], [24, 16], [21, 14], [18, 12], [14, 9], [13, 8.5]]);
  return sourceSizes.get(xmlSize) ?? Math.max(6, xmlSize / 1.5);
}

function escapeLatex(value: string): string {
  return value.replace(/\\/g, "\\textbackslash{}").replace(/([#$%&_{}])/g, "\\$1").replace(/~/g, "\\textasciitilde{}").replace(/\^/g, "\\textasciicircum{}").replace(/−/g, "\\ensuremath{-}").replace(/♦/g, "\\ensuremath{\\blacklozenge}");
}
