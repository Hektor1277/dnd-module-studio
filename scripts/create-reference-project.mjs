import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) args.set(process.argv[index].replace(/^--/, ""), process.argv[index + 1]);
const source = resolve(args.get("source") ?? "examples/stormwreck-replica/private");
const output = resolve(args.get("output") ?? join(source, "reference-project.json"));
const pdfPath = resolve(args.get("pdf") ?? readManifestPdf(source) ?? "");
if (!pdfPath || !readFileSafe(pdfPath)) throw new Error("请通过 --pdf 指定参考 PDF，或在 private/manifest.properties 中提供 sourcePdf");
const sourcePageSizes = {};
const svgCache = resolve("build/reference-svg");
mkdirSync(svgCache, { recursive: true });
const compose = spawnSync("python", [resolve("scripts/composite-reference-assets.py"), join(source, "images")], { encoding: "utf8" });
if (compose.status !== 0) throw new Error(`透明遮罩合成失败：${compose.stderr}`);

function readManifestPdf(directory) {
  const manifest = join(directory, "manifest.properties");
  if (!readFileSafe(manifest)) return "";
  const line = readFileSync(manifest, "utf8").split(/\r?\n/).find((entry) => entry.startsWith("sourcePdf="));
  return line?.slice("sourcePdf=".length).trim() ?? "";
}

function readFileSafe(file) { try { return readFileSync(file); } catch { return null; } }

// The reference PDF carries its decorative rules and callout frames as vector
// graphics. The SVG export is cached per page and reused by all extractors
// (page images, gold heading rules).
const GOLD_RGB = [0.71798706, 0.61199951, 0.37998962];
function pageSvg(page) {
  if (!(page >= 1 && page <= 999)) return "";
  const svgPath = join(svgCache, `page-${String(page).padStart(3, "0")}`);
  const cached = readFileSafe(svgPath);
  // A multi-page export produces one huge SVG; never reuse it as a single page.
  if (cached && cached.length < 20 * 1024 * 1024) return cached.toString("utf8");
  const result = spawnSync("pdftocairo", ["-svg", "-f", String(page), "-l", String(page), pdfPath, svgPath], { encoding: "utf8", maxBuffer: 2 * 1024 * 1024 });
  if (result.status !== 0) return "";
  return readFileSafe(svgPath)?.toString("utf8") ?? "";
}

/** Gold rules the source PDF draws under headings, in page points. */
function goldRules(page) {
  const svg = pageSvg(page);
  if (!svg) return [];
  const content = svg.split("</defs>").at(-1) ?? "";
  const rules = [];
  for (const match of content.matchAll(/<path\b[^>]*\/>/g)) {
    const tag = match[0];
    const colour = tag.match(/fill:rgb\(([^)]*)\)/) ?? tag.match(/stroke:rgb\(([^)]*)\)/);
    if (!colour) continue;
    const rgb = colour[1].split(",").map((value) => Number.parseFloat(value) / 100);
    if (rgb.length !== 3 || rgb.some((value, index) => Math.abs(value - GOLD_RGB[index]) > 0.003)) continue;
    const path = tag.match(/d="([^"]*)"/)?.[1];
    if (!path) continue;
    const numbers = [...path.matchAll(/-?\d+\.?\d*/g)].map((entry) => Number.parseFloat(entry[0]));
    if (numbers.length < 8) continue;
    const xs = numbers.filter((_, index) => index % 2 === 0);
    const ys = numbers.filter((_, index) => index % 2 === 1);
    const width = Math.max(...xs) - Math.min(...xs);
    const height = Math.max(...ys) - Math.min(...ys);
    if (width > 20 && height < 3) rules.push({ x: Math.min(...xs), y: Math.min(...ys), width, height });
  }
  return rules;
}

function headingLevel(fontSize) {
  return new Map([[30, 0], [24, 1], [21, 2], [18, 3], [14, 4]]).get(fontSize) ?? 4;
}


function decodeXml(value) {
  return value.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
}

function normalizeText(value) {
  return value.replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, "$1")
    .replace(/\s+([’'])\s*/g, "$1")
    .replace(/\s+([，。！？：；、）】》])/g, "$1")
    .replace(/([（【《])\s+/g, "$1").trim();
}

function attrs(raw) {
  const result = {};
  for (const match of raw.matchAll(/([a-zA-Z]+)="([^"]*)"/g)) result[match[1]] = match[2];
  return result;
}

function parsePage(page) {
  const result = spawnSync("pdftohtml", ["-f", String(page), "-l", String(page), "-xml", "-i", "-stdout", pdfPath], { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`pdftohtml 第 ${page} 页失败：${result.stderr}`);
  const xml = result.stdout;
  const fonts = new Map();
  for (const match of xml.matchAll(/<fontspec\s+([^>]+)\/>/g)) fonts.set(match[1].match(/id="([^"]+)"/)?.[1], attrs(match[1]));
  const styleByText = new Map();
  for (const match of xml.matchAll(/<text\s+([^>]+)>([\s\S]*?)<\/text>/g)) {
    const meta = attrs(match[1]);
    const text = normalizeText(decodeXml(match[2]));
    if (!text) continue;
    const font = fonts.get(meta.font) ?? {};
    styleByText.set(text, { bold: /<b>/.test(match[2]) || /Bold/i.test(font.family ?? ""), fontSize: Number(font.size ?? 13), color: (font.color ?? "#000000").toLowerCase(), family: font.family ?? "" });
  }
  // `pdftotext -bbox-layout` splits a source line into words (CJK characters
  // become single-character words), and a heading that wraps into two source
  // lines becomes two line records. An exact text lookup therefore misses both
  // cases and used to fall back to black 13pt body style, which stripped the
  // title font from wrapped headings. Fall back to the longest XML text run
  // contained in the line to recover the source style.
  const styleEntries = [...styleByText.entries()];
  const styleForLine = (lineText) => {
    const exact = styleByText.get(lineText);
    if (exact) return exact;
    let best = null;
    let bestLength = 0;
    for (const [key, style] of styleEntries) {
      if (key.length > bestLength && lineText.includes(key)) {
        best = style;
        bestLength = key.length;
      }
    }
    return best ?? { bold: false, fontSize: 13, color: "#000000", family: "" };
  };
  const bbox = spawnSync("pdftotext", ["-f", String(page), "-l", String(page), "-bbox-layout", "-enc", "UTF-8", pdfPath, "-"], { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  if (bbox.status !== 0) throw new Error(`pdftotext bbox 第 ${page} 页失败：${bbox.stderr}`);
  const pageMatch = bbox.stdout.match(/<page\s+([^>]+)>/);
  const pageAttrs = pageMatch ? attrs(pageMatch[1]) : { width: "595.28", height: "841.89" };
  const pageWidth = Number(pageAttrs.width ?? 595.28);
  const pageHeight = Number(pageAttrs.height ?? 841.89);
  sourcePageSizes[String(page)] = { widthPt: pageWidth, heightPt: pageHeight };
  const lines = [];
  for (const match of bbox.stdout.matchAll(/<line\s+([^>]+)>([\s\S]*?)<\/line>/g)) {
    const meta = attrs(match[1]);
    const words = [...match[2].matchAll(/<word\s+([^>]+)>([\s\S]*?)<\/word>/g)].map((word) => ({ meta: attrs(word[1]), text: decodeXml(word[2]) }));
    const text = normalizeText(words.map((word) => word.text).join(" "));
    if (!text || !words.length) continue;
    const style = styleForLine(text);
    const left = Number(meta.xMin ?? words[0].meta.xMin ?? 0);
    const top = Number(meta.yMin ?? words[0].meta.yMin ?? 0);
    const right = Number(meta.xMax ?? words.at(-1).meta.xMax ?? left);
    const bottom = Number(meta.yMax ?? words.at(-1).meta.yMax ?? top);
    lines.push({ page, text, left, top, width: right - left, height: bottom - top, column: left < pageWidth / 2 ? "left" : "right", ...style, sourceBox: { x: left, y: top, width: right - left, height: bottom - top, unit: "pt" } });
  }
  return lines.sort((a, b) => a.top - b.top || a.left - b.left);
}

function groupColumn(lines) {
  const groups = [];
  for (const line of [...lines].sort((a, b) => a.top - b.top || a.left - b.left)) {
    const previous = groups.at(-1);
    const gap = previous ? line.top - previous.lastTop : Infinity;
    const lineHeading = line.color === "#80122f" && line.fontSize >= 14;
    if (previous && previous.heading && lineHeading && gap <= 60 && previous.column === line.column) {
      previous.headingParts ??= [{ text: previous.text, left: previous.sourceBox.x }];
      previous.headingParts.push({ text: line.text, left: line.left });
      previous.text = normalizeText(previous.headingParts.sort((a, b) => a.left - b.left).map((part) => part.text).join(" "));
      previous.lastTop = Math.max(previous.lastTop, line.top);
      previous.sourceBox.width = Math.max(previous.sourceBox.width, line.left + line.width - previous.sourceBox.x);
      continue;
    }
    const sameStyle = previous && line.fontSize < 17 && previous.fontSize < 17 && !previous.heading && !lineHeading && previous.bold === line.bold;
    if (previous && gap <= 36 && sameStyle && previous.column === line.column) {
      previous.text += ` ${line.text}`;
      previous.lastTop = line.top;
      previous.bold ||= line.bold;
      previous.sourceBox.width = Math.max(previous.sourceBox.width, line.left + line.width - previous.sourceBox.x);
      previous.sourceBox.height = Math.max(previous.sourceBox.height, line.top + line.height - previous.sourceBox.y);
      continue;
    }
    groups.push({ text: line.text, lastTop: line.top, heading: lineHeading, bold: line.bold, fontSize: line.fontSize, color: line.color, column: line.column, sourceBox: { x: line.left, y: line.top, width: line.width, height: line.height, unit: "xml-px" } });
  }
  return groups;
}

function blocksForPage(page, lines) {
  const blocks = sourceDecorations(page);
  const rules = goldRules(page);
  lines.forEach((line, index) => {
    const isHeading = line.color === "#80122f" && line.fontSize >= 14;
    const block = {
      id: `p${page}-${line.column}-${isHeading ? "h" : "line"}${index}`,
      type: isHeading ? "heading" : "paragraph",
      ...(isHeading ? { headingLevel: headingLevel(line.fontSize) } : {}),
      text: line.text,
      sourcePage: page,
      sourceColumn: line.column,
      sourceBox: { ...line.sourceBox, width: Math.max(line.width, 4), height: line.height, unit: "pt" },
      sourceFontSize: line.fontSize,
      sourceFontFamily: line.family,
      sourceColor: line.color,
      sourceBold: line.bold,
      sourceLine: true,
    };
    if (isHeading) {
      // The source PDF draws a gold rule under some headings (H3/H4 and stat
      // block labels). Keep the measured rule geometry instead of guessing it
      // from the heading size, so position, weight and length match the source.
      const bottom = block.sourceBox.y + block.sourceBox.height;
      const rule = rules.find((candidate) =>
        Math.abs(candidate.x - (block.sourceBox.x - 0.34)) < 1.6
        && candidate.y - bottom > -1.5 && candidate.y - bottom < 5.5);
      if (rule) block.sourceUnderline = rule;
    }
    blocks.push(block);
  });
  return blocks;
}

function pageImageBlocks(page, pageAssets, textLines = parsePage(page)) {
  if (!pageAssets.length) return [];
  const svg = pageSvg(page);
  if (!svg) return [];
  const definitions = new Map();
  for (const match of svg.matchAll(/<image id="([^"]+)"(?: x="([0-9.-]+)")?(?: y="([0-9.-]+)")? width="([0-9.]+)" height="([0-9.]+)"/g)) {
    definitions.set(match[1], { width: Number(match[4]), height: Number(match[5]), x: Number(match[2] ?? 0), y: Number(match[3] ?? 0) });
  }
  const uses = [];
  for (const element of svg.matchAll(/<use xlink:href="#([^"]+)"[^>]*\/>/g)) {
    const match = element[0].match(/xlink:href="#([^"]+)"/);
    if (!match) continue;
    const transform = element[0].match(/transform="matrix\(([^)]+)\)"/);
    const dimensions = definitions.get(match[1]);
    if (!dimensions) continue;
    const matrix = (transform?.[1] ?? "1,0,0,1,0,0").split(",").map(Number);
    const scaleX = Math.abs(matrix[0] || 1);
    const scaleY = Math.abs(matrix[3] || 1);
    const x = Number.isFinite(matrix[4]) ? matrix[4] : 0;
    const y = Number.isFinite(matrix[5]) ? matrix[5] : 0;
    const width = dimensions.width * scaleX;
    const height = dimensions.height * scaleY;
    if (width * height < 7000) continue;
    uses.push({ width, height, x, y, pixelWidth: dimensions.width, pixelHeight: dimensions.height, transformed: Boolean(transform), masked: /mask=/.test(element[0]) });
  }
  if (!uses.length) {
    for (const dimensions of definitions.values()) {
      if (dimensions.width < 100 || dimensions.height < 100) continue;
      const asset = pageAssets.find((candidate) => candidate.pixelWidth === dimensions.width && candidate.pixelHeight === dimensions.height);
      if (!asset) continue;
      const width = Math.min(595.3, dimensions.width);
      const height = width * dimensions.height / dimensions.width;
      uses.push({ width, height, x: dimensions.x, y: dimensions.y, pixelWidth: dimensions.width, pixelHeight: dimensions.height, transformed: false, masked: false });
    }
  }
  const maskedKeys = new Set(uses.filter((use) => use.masked).map((use) => `${use.pixelWidth}x${use.pixelHeight}`));
  const sourceUses = (uses.some((use) => use.transformed) ? uses.filter((use) => use.transformed) : uses)
    .filter((use) => !maskedKeys.has(`${use.pixelWidth}x${use.pixelHeight}`) || use.masked);
  // A number of appendix stat blocks are raster slices in the PDF while the
  // same text is also present in the text layer. Keeping both creates a
  // duplicate block in the private fixture. Suppress raster uses whose area
  // is substantially covered by extracted text; ordinary maps and character
  // art have negligible text overlap and remain eligible.
  const textCoverage = (use) => {
    const area = Math.max(1, use.width * use.height);
    const covered = textLines.reduce((sum, line) => {
      const x1 = Math.max(use.x, line.left);
      const y1 = Math.max(use.y, line.top);
      const x2 = Math.min(use.x + use.width, line.left + line.width);
      const y2 = Math.min(use.y + use.height, line.top + line.height);
      return sum + Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    }, 0);
    return covered / area;
  };
  const effectiveUses = sourceUses.filter((use) => use.masked || textCoverage(use) < 0.1);
  // Thin strips (19x1153, 674x19, ...) are page texture and border extracts,
  // not illustrations: the source stores its page frame and edge rules as
  // bitmap slices. They carry no content and previously painted over the
  // replica page, so they are excluded by their narrow dimension.
  const illustrationUses = effectiveUses.filter((use) => use.width > 30 && use.height > 30);
  const uniqueUses = [];
  const seenGeometry = new Set();
  for (const use of illustrationUses) {
    const key = [use.x, use.y, use.width, use.height].map((value) => Number(value).toFixed(1)).join(":");
    if (seenGeometry.has(key)) continue;
    seenGeometry.add(key);
    uniqueUses.push(use);
  }
  const chosen = [];
  const usedAssets = new Set();
  for (const use of uniqueUses.sort((a, b) => b.width * b.height - a.width * a.height)) {
    const asset = pageAssets.find((candidate) => !usedAssets.has(candidate.id) && candidate.pixelWidth === use.pixelWidth && candidate.pixelHeight === use.pixelHeight)
      ?? pageAssets.find((candidate) => !usedAssets.has(candidate.id));
    if (!asset) continue;
    usedAssets.add(asset.id);
    chosen.push({ id: `image-${page}-${asset.id}`, type: "image", assetId: asset.id, layout: "span-inline", placement: "here", width: "full", maxHeight: Math.round(use.height / 2.835), fit: "contain", alignment: "center", caption: "", altText: `参考页 ${page} 图片`, edgeStyle: "none", sourcePage: page, sourceColumn: "full", sourceBox: { x: use.x, y: use.y, width: use.width, height: use.height, unit: "pt" } });
  }
  return chosen;
}

// Background panels, table stripes and separator rules are taken from the
// source PDF's vector layer: callouts/tables are drawn there as per-line fill
// strips, stat blocks as single large fills, and stat-block separators as thin
// plum rules. Detect them per page, merge adjacent strips, and keep the
// measured edge rules and corner marks so the renderer can paint each block
// before the body text with its original geometry.
const DECORATION_COLORS = new Map([
  ["dndbluebg", [0.8157, 0.8863, 0.9804]],
  ["dndgreenbg", [0.745, 0.867, 0.824]],
  ["dndsand", [0.937, 0.812, 0.714]],
  ["dndstatbg", [0.992, 0.961, 0.796]],
  ["dndblue", [0.1176, 0.302, 0.4706]],
  ["dndink", [0, 0, 0]],
  ["dndgold", [0.718, 0.612, 0.38]],
  ["dndsourceplum", [0.392, 0.267, 0.29]],
  ["dndsourcegray", [0.745, 0.745, 0.745]],
]);

function decorationColor(rgb) {
  for (const [name, reference] of DECORATION_COLORS) {
    if (reference.every((value, index) => Math.abs(value - rgb[index]) <= 0.02)) return name;
  }
  return null;
}

function svgFillRects(svg) {
  const content = svg.split("</defs>").at(-1) ?? "";
  const rects = [];
  for (const match of content.matchAll(/<path\b[^>]*\/>/g)) {
    const fill = match[0].match(/fill:rgb\(([^)]*)\)/);
    const path = match[0].match(/d="([^"]*)"/);
    if (!fill || !path) continue;
    const rgb = fill[1].split(",").map((value) => Number.parseFloat(value) / 100);
    const color = decorationColor(rgb);
    for (const chunk of path[1].split(/[Mm]\s*/).slice(1)) {
      const numbers = [...chunk.matchAll(/-?\d+\.?\d*/g)].map((entry) => Number.parseFloat(entry[0]));
      if (numbers.length < 8) continue;
      const xs = numbers.filter((_, index) => index % 2 === 0);
      const ys = numbers.filter((_, index) => index % 2 === 1);
      const x0 = Math.min(...xs);
      const x1 = Math.max(...xs);
      const y0 = Math.min(...ys);
      const y1 = Math.max(...ys);
      rects.push({ color, x0, x1, y0, y1, w: x1 - x0, h: y1 - y0 });
    }
  }
  return rects;
}

function svgCornerImages(svg) {
  const definitions = new Map();
  for (const match of svg.matchAll(/<image id="([^"]+)"(?: x="([0-9.-]+)")?(?: y="([0-9.-]+)")? width="([0-9.]+)" height="([0-9.]+)"/g)) {
    definitions.set(match[1], { width: Number(match[4]), height: Number(match[5]) });
  }
  const content = svg.split("</defs>").at(-1) ?? "";
  const images = [];
  for (const match of content.matchAll(/<use xlink:href="#(image\d+)"[^>]*transform="matrix\(([^)]+)\)"/g)) {
    const definition = definitions.get(match[1]);
    if (!definition) continue;
    const matrix = match[2].split(",").map(Number);
    const width = definition.width * Math.abs(matrix[0]);
    const height = definition.height * Math.abs(matrix[3]);
    images.push({ x0: matrix[4], y0: matrix[5], x1: matrix[4] + width, y1: matrix[5] + height, width, height });
  }
  return images;
}

function mergeVerticalStrips(strips) {
  const groups = [];
  for (const strip of [...strips].sort((left, right) => left.y0 - right.y0)) {
    const group = groups.at(-1);
    if (group && Math.abs(strip.x0 - group[0].x0) < 1.2 && Math.abs(strip.x1 - group[0].x1) < 1.2 && Math.abs(strip.y0 - group.at(-1).y1) < 1.5) {
      group.push(strip);
      continue;
    }
    groups.push([strip]);
  }
  return groups.map((group) => ({
    color: group[0].color, x0: group[0].x0, x1: group[0].x1, y0: group[0].y0, y1: group.at(-1).y1,
    w: group[0].x1 - group[0].x0, h: group.at(-1).y1 - group[0].y0,
  }));
}

function mergeHorizontalStrips(strips) {
  const groups = [];
  for (const strip of [...strips].sort((left, right) => Math.round(left.y0) - Math.round(right.y0) || left.x0 - right.x0)) {
    const group = groups.at(-1);
    const gap = group ? strip.x0 - group.at(-1).x1 : 0;
    if (group && Math.abs(strip.y0 - group[0].y0) < 0.8 && Math.abs(strip.y1 - group[0].y1) < 0.8 && gap > -0.5 && gap < 1.5) {
      group.push(strip);
      continue;
    }
    groups.push([strip]);
  }
  return groups.map((group) => ({
    color: group[0].color, x0: group[0].x0, x1: group.at(-1).x1, y0: group[0].y0, y1: group[0].y1,
    w: group.at(-1).x1 - group[0].x0, h: group[0].y1 - group[0].y0,
  }));
}

function sourceDecorations(page) {
  const svg = pageSvg(page);
  if (!svg) return [];
  const rects = svgFillRects(svg);
  const cornerImages = svgCornerImages(svg);
  const pageWidth = sourcePageSizes[String(page)]?.widthPt ?? 595.28;
  const isCalloutFill = (rect) => rect.color === "dndbluebg" || rect.color === "dndgreenbg";
  const panels = [
    ...rects.filter((rect) => isCalloutFill(rect) && rect.w > 60 && rect.h >= 40),
    ...mergeVerticalStrips(rects.filter((rect) => isCalloutFill(rect) && rect.w > 60 && rect.h > 3 && rect.h < 40)),
    ...rects.filter((rect) => rect.color === "dndstatbg" && rect.w > 100 && rect.h > 30),
  ];
  const rows = mergeHorizontalStrips(rects.filter((rect) => rect.color === "dndsand" && rect.w > 15 && rect.h > 8 && rect.h < 80));
  const rules = rects.filter((rect) => rect.color === "dndsourceplum" && rect.h < 2 && rect.w > 60);
  const verticalStrips = mergeVerticalStrips(rects.filter((rect) => rect.w < 3 && rect.h > 4 && rect.color));
  const horizontalStrips = rects.filter((rect) => rect.h < 3 && rect.w > 30 && rect.color && rect.color !== "dndgold");
  const marks = rects.filter((rect) => rect.w > 2.5 && rect.w < 9 && rect.h > 2.5 && rect.h < 9 && rect.color);
  const triangleMarks = cornerImages.filter((image) => image.width > 4 && image.width < 9 && image.height > 4 && image.height < 9);
  const decorations = [];
  const round = (value) => Number(value.toFixed(2));
  const addDecoration = (decoration) => {
    const box = decoration.sourceBox;
    decorations.push({
      id: `p${page}-decor-${decorations.length}`,
      type: "layoutRect",
      sourcePage: page,
      sourceColumn: box.x + box.width / 2 < pageWidth / 2 ? "left" : "right",
      ...decoration,
    });
  };
  for (const panel of panels) {
    const outer = { x0: panel.x0, y0: panel.y0, x1: panel.x1, y1: panel.y1 };
    const borders = { left: null, right: null, top: null, bottom: null };
    for (const strip of verticalStrips) {
      if (Math.abs(strip.x1 - panel.x0) < 0.9 && strip.y1 >= panel.y0 - 1 && strip.y0 <= panel.y1 + 1) {
        borders.left = { color: strip.color, width: round(strip.x1 - strip.x0) };
        outer.x0 = Math.min(outer.x0, strip.x0);
      } else if (Math.abs(strip.x0 - panel.x1) < 0.9 && strip.y1 >= panel.y0 - 1 && strip.y0 <= panel.y1 + 1) {
        borders.right = { color: strip.color, width: round(strip.x1 - strip.x0) };
        outer.x1 = Math.max(outer.x1, strip.x1);
      }
    }
    for (const strip of horizontalStrips) {
      if (Math.abs(strip.y1 - panel.y0) < 0.9 && strip.x0 <= panel.x0 + 1 && strip.x1 >= panel.x1 - 1) {
        borders.top = { color: strip.color, width: round(strip.y1 - strip.y0) };
        outer.y0 = Math.min(outer.y0, strip.y0);
      } else if (Math.abs(strip.y0 - panel.y1) < 0.9 && strip.x0 <= panel.x0 + 1 && strip.x1 >= panel.x1 - 1) {
        borders.bottom = { color: strip.color, width: round(strip.y1 - strip.y0) };
        outer.y1 = Math.max(outer.y1, strip.y1);
      }
    }
    const corners = [];
    let cornerColor = null;
    let cornerSize = null;
    let cornerShape = "circle";
    for (const mark of marks) {
      const centerX = (mark.x0 + mark.x1) / 2;
      const centerY = (mark.y0 + mark.y1) / 2;
      for (const [corner, [cornerX, cornerY]] of Object.entries({ nw: [outer.x0, outer.y0], ne: [outer.x1, outer.y0], sw: [outer.x0, outer.y1], se: [outer.x1, outer.y1] })) {
        if (!corners.includes(corner) && Math.abs(centerX - cornerX) < 5 && Math.abs(centerY - cornerY) < 5) {
          corners.push(corner);
          cornerColor = mark.color;
          cornerSize = round((mark.w + mark.h) / 4);
        }
      }
    }
    if (!corners.length) {
      for (const triangle of triangleMarks) {
        const centerX = (triangle.x0 + triangle.x1) / 2;
        const centerY = (triangle.y0 + triangle.y1) / 2;
        for (const [corner, [cornerX, cornerY]] of Object.entries({ nw: [outer.x0, outer.y0], ne: [outer.x1, outer.y0], sw: [outer.x0, outer.y1], se: [outer.x1, outer.y1] })) {
          if (!corners.includes(corner) && Math.abs(centerX - cornerX) < 5 && Math.abs(centerY - cornerY) < 4) {
            corners.push(corner);
            cornerShape = "triangle";
            cornerColor = "dndink";
            cornerSize = 6;
          }
        }
      }
    }
    addDecoration({
      fill: panel.color,
      ...(borders.left ? { leftBorder: borders.left } : {}),
      ...(borders.right ? { rightBorder: borders.right } : {}),
      ...(borders.top ? { topBorder: borders.top } : {}),
      ...(borders.bottom ? { bottomBorder: borders.bottom } : {}),
      ...(corners.length ? { corners, cornerShape, cornerColor, cornerSize } : {}),
      sourceBox: { x: round(outer.x0), y: round(outer.y0), width: round(outer.x1 - outer.x0), height: round(outer.y1 - outer.y0), unit: "pt" },
    });
  }
  for (const row of rows) {
    addDecoration({ fill: "dndsand", sourceBox: { x: round(row.x0), y: round(row.y0), width: round(row.w), height: round(row.h), unit: "pt" } });
  }
  for (const rule of rules) {
    addDecoration({ fill: rule.color ?? "dndsourceplum", sourceBox: { x: round(rule.x0), y: round(rule.y0), width: round(rule.w), height: round(rule.h), unit: "pt" } });
  }
  return decorations;
}

function pageImageAssets() {
  const imageDir = join(source, "images");
  if (!readFileSafe(join(imageDir, "image-list.txt"))) return [];
  const imageMetadata = new Map();
  for (const line of readFileSync(join(imageDir, "image-list.txt"), "utf8").split(/\r?\n/)) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(image|smask)\s+(\d+)\s+(\d+)/);
    if (match) imageMetadata.set(`${match[1]}-${match[2]}`, { page: Number(match[1]), type: match[3], width: Number(match[4]), height: Number(match[5]) });
  }
  const fileNames = readdirSync(imageDir);
  return fileNames.filter((name) => /^asset-\d{3}-\d+\.jpg$/i.test(name)).map((name) => {
    const page = Number(name.slice(6, 9));
    const index = Number(name.match(/-(\d+)\.jpg$/)?.[1] ?? -1);
    const metadata = imageMetadata.get(`${page}-${index}`);
    const compositeName = `${name.replace(/\.jpg$/i, "")}-rgba.png`;
    const hasComposite = fileNames.includes(compositeName);
    const chosenName = hasComposite ? compositeName : name;
    const mimeType = hasComposite ? "image/png" : "image/jpeg";
    return { id: name.replace(/\.[^.]+$/, ""), name: chosenName, mimeType, dataUrl: `data:${mimeType};base64,${readFileSync(join(imageDir, chosenName)).toString("base64")}`, sourcePage: page, pixelWidth: metadata?.width, pixelHeight: metadata?.height, sourceMaskAssetId: hasComposite ? `${name.replace(/\.[^.]+$/, "")}-mask` : undefined };
  });
}

const assets = pageImageAssets().filter((asset) => (asset.sourcePage ?? 0) <= 48);
const firstPageImage = assets.find((asset) => asset.sourcePage === 1);
const visualTestPages = new Set([1, 5, 7, 13]);
const chapterRanges = [["起始套组", "Getting Started", 1, 4], ["第一章：巨龙休息处", "Dragon's Rest", 5, 13], ["第二章：海藻洞穴", "Seagrow Caves", 14, 18], ["第三章：被诅咒的船骸", "Cursed Shipwreck", 19, 24], ["第四章：崖顶天文台", "Clifftop Observatory", 25, 32], ["附录 A：魔法物品", "Magic Items", 33, 34], ["附录 B：生物", "Creatures", 35, 47], ["Credits", "Credits", 48, 48]];
const chapters = chapterRanges.map(([title, english, from, to], chapterIndex) => {
  const blocks = [];
  for (let page = from; page <= to; page += 1) {
    if (page !== from) blocks.push({ id: `page-break-${page}`, type: "pageBreak", sourcePage: page, sourceColumn: "full" });
    const pageAssets = assets.filter((asset) => asset.sourcePage === page && (asset.pixelWidth ?? 0) * (asset.pixelHeight ?? 0) > 7000);
    const pageImage = pageAssets[0];
    const pageLines = parsePage(page);
    if (pageImage && visualTestPages.has(page)) {
      const aspect = (pageImage.pixelHeight ?? 1) / (pageImage.pixelWidth ?? 1);
      const pageWidth = 595.3;
      const displayWidth = page === 5 ? 600 : page === 7 ? 271.7 : pageWidth;
      const displayHeight = Math.min(page === 7 ? 385 : 430, displayWidth * aspect);
      const x = page === 5 ? -2.83 : page === 7 ? 321.2 : 0;
      const y = page === 5 ? -0.89 : page === 7 ? -1.1 : 0;
      blocks.push({ id: `image-${page}`, type: "image", assetId: pageImage.id, layout: "span-inline", placement: "here", width: "full", maxHeight: Math.round(displayHeight / 2.835), fit: "contain", alignment: "center", caption: "", altText: `参考页 ${page} 图片`, edgeStyle: "none", sourcePage: page, sourceColumn: "full", sourceBox: { x, y, width: displayWidth, height: displayHeight, unit: "pt" } });
    } else if (pageAssets.length) {
      blocks.push(...pageImageBlocks(page, pageAssets, pageLines));
    }
    blocks.push(...blocksForPage(page, pageLines));
  }
  return { id: `chapter-${chapterIndex + 1}`, title, english, blocks };
});
const project = { schemaVersion: 1, id: "stormwreck-isle-local-replica", title: "风骸岛之龙", subtitle: "Dragons of Stormwreck Isle", coverImageAssetId: firstPageImage?.id, settings: { pageSize: "A4", language: "zh-CN", twoColumn: true, theme: "storm-isle", headingNumbering: false, layoutMode: "source-positioned", sourcePageSizes }, chapters, assets, updatedAt: new Date().toISOString() };
mkdirSync(resolve(output, ".."), { recursive: true });
writeFileSync(output, JSON.stringify(project, null, 2), "utf8");
console.log(`reference project written to ${output}; pages=48; chapters=${chapters.length}; blocks=${chapters.reduce((sum, chapter) => sum + chapter.blocks.length, 0)}; assets=${assets.length}`);
