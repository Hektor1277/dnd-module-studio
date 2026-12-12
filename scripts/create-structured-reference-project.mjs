/**
 * Build the natural-flow, editable replica project from the extracted
 * source-positioned material.
 *
 * The source-positioned fixture keeps one absolutely placed block per PDF line.
 * This generator rewrites that material into ordinary document structure:
 * front matter for the opening chapter, merged paragraphs in reading order,
 * callouts/tables/images as semantic blocks, and inline runs for body
 * bold/italic. The output uses `layoutMode: "flow"` and no source coordinates.
 *
 * Usage: node scripts/create-structured-reference-project.mjs \
 *   --source build/private-reference/full --output build/private-reference/structured/reference-structured-project.json
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 2) args.set(process.argv[index].replace(/^--/, ""), process.argv[index + 1]);
const source = args.get("source") ?? "build/private-reference/full";
const output = args.get("output") ?? join(source, "reference-structured-project.json");
const pdfPath = args.get("pdf") ?? readManifestPdf(source);
if (!pdfPath) throw new Error("请通过 --pdf 指定参考 PDF，或在 manifest.properties 中提供 sourcePdf");

function readManifestPdf(directory) {
  try {
    const text = readFileSync(join(directory, "manifest.properties"), "utf8").replace(/^\uFEFF/, "");
    const line = text.split(/\r?\n/).find((entry) => entry.startsWith("sourcePdf="));
    return line?.slice("sourcePdf=".length).trim() ?? "";
  } catch {
    return "";
  }
}

const sourceProject = JSON.parse(readFileSync(join(source, "reference-project.json"), "utf8"));
const sourceBlocks = sourceProject.chapters.flatMap((chapter) => chapter.blocks);
const assets = sourceProject.assets;
const assetsById = new Map(assets.map((asset) => [asset.id, asset]));

/**
 * Front-matter section titles that must render as H2 (level 2) even when the
 * reference PDF imported them at a smaller font size (for example the
 * 14pt "Running the Adventure" / "Adventure Sites" group). Sub-headings under
 * them keep their imported H4 level.
 */
const FRONT_MATTER_H2_TITLES = [
  "运作冒险",
  "概述",
  "冒险地点",
  "魔法物品和怪物",
  "开始",
  "被遗忘国度",
  "冒险背景",
  "地下城主",
];

const CHAPTER_RANGES = [
  { kind: "frontMatter", title: "起始套组", english: "", from: 1, to: 4 },
  { kind: "chapter", title: "第一章：巨龙休息处", english: "Dragon's Rest", from: 5, to: 13 },
  { kind: "chapter", title: "第二章：海藻洞穴", english: "Seagrow Caves", from: 14, to: 18 },
  { kind: "chapter", title: "第三章：被诅咒的船骸", english: "Cursed Shipwreck", from: 19, to: 24 },
  { kind: "chapter", title: "第四章：崖顶天文台", english: "Clifftop Observatory", from: 25, to: 32 },
  { kind: "appendix", title: "附录 A：魔法物品", english: "Magic Items", from: 33, to: 34 },
  { kind: "appendix", title: "附录 B：生物", english: "Creatures", from: 35, to: 47 },
  { kind: "appendix", title: "Credits", english: "", from: 48, to: 48 },
];

function decodeXml(value) {
  return value
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function normalizeText(value) {
  return value.replace(/\s+/g, " ").trim();
}

const CJK = "\\u3000-\\u303f\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\uff00-\\uffef\\u2018\\u2019\\u201c\\u201d";
const CJK_EDGE = new RegExp(`[${CJK}]`, "u");
const CJK_ONLY = new RegExp(`^[${CJK}]+$`, "u");

function isCjk(character) {
  return CJK_EDGE.test(character ?? "");
}

function joinText(left, right) {
  if (!left) return right;
  if (!right) return left;
  const last = left.at(-1);
  const first = right[0];
  if (isCjk(last) || isCjk(first)) return left + right;
  return `${left} ${right}`;
}

// ---------------------------------------------------------------------------
// Page text extraction (bbox lines + rich runs from pdftohtml XML)
// ---------------------------------------------------------------------------

const pageCache = new Map();

function xmlElements(page) {
  const result = spawnSync("pdftohtml", ["-f", String(page), "-l", String(page), "-xml", "-i", "-stdout", pdfPath], { encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  if (result.status !== 0) return { fonts: new Map(), elements: [] };
  const xml = result.stdout;
  const fonts = new Map();
  for (const match of xml.matchAll(/<fontspec\s+([^>]+)\/>/g)) {
    const meta = Object.fromEntries([...match[1].matchAll(/([a-zA-Z]+)="([^"]*)"/g)].map((entry) => [entry[1], entry[2]]));
    fonts.set(meta.id, meta);
  }
  const elements = [];
  for (const match of xml.matchAll(/<text\s+([^>]+)>([\s\S]*?)<\/text>/g)) {
    const meta = Object.fromEntries([...match[1].matchAll(/([a-zA-Z]+)="([^"]*)"/g)].map((entry) => [entry[1], entry[2]]));
    const raw = match[2];
    const text = normalizeText(decodeXml(raw));
    if (!text) continue;
    elements.push({
      text,
      top: Number(meta.top ?? 0) / 1.5,
      left: Number(meta.left ?? 0) / 1.5,
      width: Number(meta.width ?? 0) / 1.5,
      font: fonts.get(meta.font) ?? {},
      bold: /<b>/.test(raw) || /Bold|Black|Semibold/i.test(fonts.get(meta.font)?.family ?? ""),
      italic: /<i>/.test(raw) || /Italic|Oblique/i.test(fonts.get(meta.font)?.family ?? ""),
    });
  }
  return { fonts, elements };
}

function pageXml(page) {
  if (!pageCache.has(page)) pageCache.set(page, xmlElements(page));
  return pageCache.get(page);
}

function fallbackColors(color) {
  return color === "#80122f" ? "wine" : color === "#404040" ? "ink" : undefined;
}

/** Build runs whose concatenation equals the block text, or null when alignment fails. */
function richRunsForLine(page, block) {
  const elements = pageXml(page).elements
    .filter((element) => Math.abs(element.top - block.sourceBox.y) < 3.4
      && element.left < block.sourceBox.x + block.sourceBox.width + 2
      && element.left + element.width > block.sourceBox.x - 2)
    .sort((left, right) => left.left - right.left);
  if (elements.length === 0) return null;
  const plain = block.text;
  const plainNoSpace = plain.replace(/\s+/g, "");
  let search = 0;
  const runs = [];
  for (const element of elements) {
    const needle = element.text.replace(/\s+/g, "");
    if (!needle) continue;
    const found = plainNoSpace.indexOf(needle, search);
    if (found < 0) return null;
    search = found + needle.length;
    runs.push({ needle, element, noSpaceIndex: found });
  }
  // map no-space indices back to original text indices
  const indexMap = [];
  for (let index = 0; index < plain.length; index += 1) {
    if (!/\s/.test(plain[index])) indexMap.push(index);
  }
  if (indexMap.length !== plainNoSpace.length) return null;
  const result = [];
  for (let index = 0; index < runs.length; index += 1) {
    const entry = runs[index];
    const start = indexMap[entry.noSpaceIndex];
    const nextEntry = runs[index + 1];
    const endLookup = nextEntry ? indexMap[nextEntry.noSpaceIndex] : plain.length;
    const text = plain.slice(start, endLookup);
    const marks = [];
    if (entry.element.bold) marks.push("bold");
    if (entry.element.italic) marks.push("italic");
    const color = fallbackColors((entry.element.font.color ?? "").toLowerCase());
    const run = { text, ...(marks.length ? { marks } : {}), ...(color ? { color } : {}) };
    const previous = result.at(-1);
    if (previous && JSON.stringify(previous.marks ?? []) === JSON.stringify(run.marks ?? []) && previous.color === run.color) {
      previous.text += run.text;
    } else {
      result.push(run);
    }
  }
  return result;
}

function withRich(block, field = "text") {
  const runs = richRunsForLine(block.sourcePage, block);
  if (!runs || !runs.some((run) => (run.marks ?? []).length > 0)) return block;
  if (runs.map((run) => run.text).join("") !== block[field]) return block;
  return { ...block, rich: { ...(block.rich ?? {}), [field]: runs } };
}

// ---------------------------------------------------------------------------
// Reading-order model
// ---------------------------------------------------------------------------

const pageNumbers = [...new Set(sourceBlocks.map((block) => block.sourcePage))].sort((left, right) => left - right);

function blocksOnPage(page) {
  return sourceBlocks.filter((block) => block.sourcePage === page);
}

function splitHeading(text) {
  const trimmed = text.trim();
  const characters = [...trimmed];
  const cjkLetters = characters.filter((character) => CJK_EDGE.test(character) && /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(character));
  if (cjkLetters.length === 0) return { chinese: "", english: trimmed };
  // The English part is the trailing Latin run; a leading Latin prefix such as
  // "A1." stays with the Chinese label.
  let boundary = -1;
  for (let index = 0; index < characters.length; index += 1) {
    const character = characters[index];
    if (!/[A-Za-z]/.test(character)) continue;
    const previous = index > 0 ? characters[index - 1] : "";
    if (previous && !/[A-Za-z0-9 .,'\"’:;!?()（）\-–—/&]/.test(previous)) continue;
    const suffix = characters.slice(index).join("");
    if (/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/.test(suffix)) continue;
    boundary = index;
    break;
  }
  if (boundary < 0) return { chinese: trimmed, english: "" };
  return { chinese: trimmed.slice(0, boundary).trim(), english: trimmed.slice(boundary).trim() };
}

function columnOf(block) {
  const center = block.sourceBox.x + block.sourceBox.width / 2;
  return center < (sourceProject.settings.sourcePageSizes?.[String(block.sourcePage)]?.widthPt ?? 595.28) / 2 ? "left" : "right";
}

const ABILITY_LABEL = /^(力量|敏捷|体质|智力|感知|魅力)\s*/;
const STAT_FIELD_LABEL = /^(护甲等级|生命值|速度|豁免|技能|易伤[，,、 ]*抗性[，,、 ]*免疫|伤害免疫|伤害抗性|伤害易伤|状态免疫|感官|语言|挑战等级|熟练加值)\s*(.*)$/;

/** Split a stat field row into label/value; the Speed row may omit the colon. */
function parseStatFieldText(text) {
  const colon = text.indexOf("：");
  if (colon > 0) return { label: text.slice(0, colon).trim(), value: text.slice(colon + 1).trim(), labelEnd: colon + 1 };
  const match = text.match(STAT_FIELD_LABEL);
  if (!match) return null;
  const label = match[1].trim();
  const rawStart = match[0].length - match[2].length;
  return { label, value: match[2].trim(), labelEnd: rawStart };
}

/** True when a row should be parsed as stat fields (colored, colon or known label). */
function isStatFieldText(text) {
  return text.includes("：") || STAT_FIELD_LABEL.test(text);
}

function sourceRuns(block) {
  const rich = withRich(block);
  return rich.rich?.text ?? [{ text: block.text }];
}

function sliceRuns(runs, start, end) {
  const result = [];
  let offset = 0;
  for (const run of runs) {
    const runStart = offset;
    const runEnd = offset + run.text.length;
    offset = runEnd;
    if (runEnd <= start || runStart >= end) continue;
    const text = run.text.slice(Math.max(0, start - runStart), Math.min(run.text.length, end - runStart));
    if (!text) continue;
    result.push({ text, ...(run.marks ? { marks: run.marks } : {}), ...(run.color ? { color: run.color } : {}) });
  }
  return result;
}

function attachRuns(rich, path, runs) {
  if (!runs || runs.length === 0) return;
  if (runs.every((run) => (run.marks ?? []).length === 0)) return;
  rich[path] = runs;
}

/** Parse the text of one stat-block panel (or half of a full-width panel). */
function parseStatPanel(page, blocks, panel, region, claimed, span) {
  const box = panel.sourceBox;
  const pageWidth = sourceProject.settings.sourcePageSizes?.[String(page)]?.widthPt ?? 595.28;
  const inside = (block) => {
    const centerX = block.sourceBox.x + block.sourceBox.width / 2;
    const centerY = block.sourceBox.y + block.sourceBox.height / 2;
    return centerX >= region.x0 - 3 && centerX <= region.x1 + 3 && centerY >= box.y - 3 && centerY <= box.y + box.height + 3;
  };
  const contained = blocks
    .filter((block) => (block.type === "paragraph" || block.type === "heading") && inside(block) && !claimed.has(block.id))
    .sort((left, right) => {
      if (span === "full") {
        const leftColumn = left.sourceBox.x + left.sourceBox.width / 2 < pageWidth / 2 ? 0 : 1;
        const rightColumn = right.sourceBox.x + right.sourceBox.width / 2 < pageWidth / 2 ? 0 : 1;
        if (leftColumn !== rightColumn) return leftColumn - rightColumn;
      }
      return left.sourceBox.y - right.sourceBox.y || left.sourceBox.x - right.sourceBox.x;
    });
  let nameBlock = contained.find((block) => block.type === "heading" && (block.sourceFontSize ?? 0) >= 21)
    ?? contained.find((block) => block.type === "heading");
  if (!nameBlock) return null;
  claimed.add(nameBlock.id);
  const nameIds = new Set([nameBlock.id]);
  let nameText = nameBlock.text;
  // Wrapped stat-block names are split into two heading blocks; join them.
  for (const candidate of contained) {
    if (candidate.id === nameBlock.id || candidate.type !== "heading") continue;
    const gap = candidate.sourceBox.y - nameBlock.sourceBox.y;
    if (gap <= 0 || gap > nameBlock.sourceBox.height * 2.2) continue;
    if (candidate.sourceFontSize !== nameBlock.sourceFontSize) continue;
    nameText = joinText(nameText, candidate.text);
    claimed.add(candidate.id);
    nameIds.add(candidate.id);
  }
  nameBlock = { ...nameBlock, text: nameText };
  const nameSplit = splitHeading(nameText);
  const stat = {
    kind: "statBlock",
    y: nameBlock.sourceBox.y,
    column: columnOf(panel),
    name: nameSplit.chinese,
    english: nameSplit.english,
    creatureType: "",
    lines: [],
    abilities: [],
    actions: [],
    span,
    rich: {},
  };
  const nameRuns = sourceRuns(nameBlock);
  attachRuns(stat.rich, "name", sliceRuns(nameRuns, 0, nameBlock.text.length - nameSplit.english.length));
  if (nameSplit.english) attachRuns(stat.rich, "english", sliceRuns(nameRuns, nameSplit.chinese.length, nameBlock.text.length));
  const rest = contained.filter((block) => !nameIds.has(block.id));
  const rows = [];
  for (const block of rest) {
    const row = rows.at(-1);
    if (row && Math.abs(block.sourceBox.y - row[0].sourceBox.y) < 3.5) row.push(block);
    else rows.push([block]);
  }
  let mode = "fields";
  let actionKind = "action";
  let currentAction = null;
  let gotType = false;
  const pushActionText = (text, firstBlock) => {
    if (!text) return;
    const period = text.indexOf("。");
    const candidate = period > 0 ? text.slice(0, period) : "";
    const rest = period > 0 ? text.slice(period + 1).trim() : "";
    const previousFinished = !currentAction || /[。！？!?]\s*$/.test(currentAction.text.trim());
    const isName = candidate && candidate.length <= 40 && rest.length > 0
      && !/[：:]/.test(candidate) && !/^[0-9]/.test(candidate) && previousFinished;
    if (isName) {
      currentAction = { name: candidate.trim(), text: rest, kind: actionKind };
      stat.actions.push(currentAction);
      const actionIndex = stat.actions.length - 1;
      if (firstBlock) {
        const runs = sourceRuns(firstBlock);
        attachRuns(stat.rich, `actions[${actionIndex}].name`, sliceRuns(runs, 0, period));
        attachRuns(stat.rich, `actions[${actionIndex}].text`, sliceRuns(runs, period + 1, text.length));
      }
      return;
    }
    if (!currentAction) {
      currentAction = { name: "", text, kind: actionKind };
      stat.actions.push(currentAction);
    } else {
      currentAction.text = joinText(currentAction.text, text);
    }
  };
  for (const row of rows) {
    const sorted = [...row].sort((left, right) => left.sourceBox.x - right.sourceBox.x);
    const sectionHeading = sorted.find((block) => block.type === "heading");
    if (sectionHeading) {
      for (const block of sorted) claimed.add(block.id);
      const headingText = sorted.map((block) => block.text).join("");
      if (/传奇/.test(headingText)) actionKind = "legendary";
      else if (/反应/.test(headingText)) actionKind = "reaction";
      else if (/特性/.test(headingText)) actionKind = "trait";
      else actionKind = "action";
      mode = "actions";
      currentAction = null;
      continue;
    }
    const rowText = sorted.map((block) => block.text).join("");
    if (!gotType && mode === "fields") {
      const allPlain = sorted.every((block) => block.type === "paragraph");
      if (allPlain && rowText && !/[：:]/.test(rowText) && !ABILITY_LABEL.test(rowText) && rowText.length <= 40) {
        stat.creatureType = rowText;
        for (const block of sorted) claimed.add(block.id);
        gotType = true;
        continue;
      }
    }
    if (mode === "fields") {
      const allAbilities = sorted.every((block) => ABILITY_LABEL.test(block.text) && !block.text.includes("："));
      if (allAbilities) {
        for (const block of sorted) {
          const match = block.text.match(ABILITY_LABEL);
          const index = stat.abilities.length;
          stat.abilities.push({ label: match[1], value: block.text.slice(match[0].length).trim() });
          const runs = sourceRuns(block);
          attachRuns(stat.rich, `abilities[${index}].value`, sliceRuns(runs, match[0].length, block.text.length));
          claimed.add(block.id);
        }
        continue;
      }
      const allFields = sorted.every((block) => block.type === "paragraph" && block.sourceColor === "#80122f" && isStatFieldText(block.text));
      if (allFields) {
        for (const block of sorted) {
          const field = parseStatFieldText(block.text);
          if (!field) continue;
          const index = stat.lines.length;
          stat.lines.push({ label: field.label, value: field.value });
          const runs = sourceRuns(block);
          attachRuns(stat.rich, `lines[${index}].label`, sliceRuns(runs, 0, field.labelEnd));
          attachRuns(stat.rich, `lines[${index}].value`, sliceRuns(runs, field.labelEnd, block.text.length));
          claimed.add(block.id);
        }
        continue;
      }
      mode = "actions";
      currentAction = null;
    }
    for (const block of sorted) claimed.add(block.id);
    pushActionText(rowText, sorted[0]);
  }
  // Very tall creature entries cannot be laid out as breakable boxes inside a
  // narrow multicols column (the theme repeats its continuation title for each
  // fragment). Keep them full width, where the box splits cleanly.
  const actionChars = stat.actions.reduce((sum, action) => sum + (action.name + action.text).length, 0);
  const fieldChars = stat.lines.reduce((sum, line) => sum + (line.label + line.value).length, 0);
  if (span === "column" && (stat.actions.length > 0 || actionChars + fieldChars > 300)) stat.span = "full";
  return stat;
}

function tableItemsOnPage(page, blocks, claimed) {
  const statPanels = blocks.filter((block) => block.type === "layoutRect" && block.fill === "dndstatbg");
  const insideStat = (block) => statPanels.some((panel) => {
    const box = panel.sourceBox;
    const centerX = block.sourceBox.x + block.sourceBox.width / 2;
    const centerY = block.sourceBox.y + block.sourceBox.height / 2;
    return centerX >= box.x - 3 && centerX <= box.x + box.width + 3 && centerY >= box.y - 3 && centerY <= box.y + box.height + 3;
  });
  const sand = blocks.filter((block) => block.type === "layoutRect" && block.fill === "dndsand" && !insideStat(block) && !claimed.has(block.id));
  const paragraphs = blocks.filter((block) => block.type === "paragraph");
  const items = [];
  const sorted = [...sand].sort((left, right) => left.sourceBox.y - right.sourceBox.y);
  const clusters = [];
  for (const fill of sorted) {
    const cluster = clusters.find((candidate) => Math.abs(fill.sourceBox.x - candidate.x0) < 8
      && Math.abs(fill.sourceBox.x + fill.sourceBox.width - candidate.x1) < 8
      && fill.sourceBox.y - candidate.lastBottom < Math.max(64, fill.sourceBox.height * 3.2));
    if (cluster) {
      cluster.fills.push(fill);
      cluster.lastBottom = Math.max(cluster.lastBottom, fill.sourceBox.y + fill.sourceBox.height);
    } else {
      clusters.push({ fills: [fill], x0: fill.sourceBox.x, x1: fill.sourceBox.x + fill.sourceBox.width, lastBottom: fill.sourceBox.y + fill.sourceBox.height });
    }
  }
  for (const cluster of clusters) {
    const firstY = cluster.fills[0].sourceBox.y;
    const lastY = cluster.lastBottom;
    // Shaded fills cover one or more data rows, so their height is not the line
    // pitch. Derive the pitch from distinct paragraph line positions instead;
    // otherwise a tall zebra fill merges header/continuation bands and the
    // header row is swallowed into the first data row.
    const lineYs = [...new Set(paragraphs
      .filter((line) => !claimed.has(line.id)
        && line.sourceBox.x >= cluster.x0 - 8
        && line.sourceBox.x + line.sourceBox.width <= cluster.x1 + 18
        && line.sourceBox.y >= firstY - 40
        && line.sourceBox.y <= lastY + 80)
      .map((line) => Math.round(line.sourceBox.y * 100) / 100))].sort((left, right) => left - right);
    const gaps = lineYs.map((y, index) => index === 0 ? Infinity : y - lineYs[index - 1]).filter((gap) => gap > 6 && gap < 40);
    gaps.sort((left, right) => left - right);
    const pitch = gaps.length > 0 ? Math.min(30, Math.max(12, gaps[Math.floor(gaps.length / 2)])) : Math.min(24, Math.max(12, cluster.fills[0].sourceBox.height / 2));
    const candidateLines = paragraphs.filter((line) => !claimed.has(line.id)
      && line.sourceBox.x >= cluster.x0 - 8
      && line.sourceBox.x + line.sourceBox.width <= cluster.x1 + 18
      && line.sourceBox.y >= firstY - pitch * 3
      && line.sourceBox.y <= lastY + pitch * 5);
    const bands = [];
    for (const line of candidateLines.sort((left, right) => left.sourceBox.y - right.sourceBox.y)) {
      const band = bands.at(-1);
      if (band && Math.abs(line.sourceBox.y - band[0].sourceBox.y) < pitch * 0.42) band.push(line);
      else bands.push([line]);
    }
    // header: nearest band above the first shaded row with at least two cells
    let headerIndex = -1;
    for (let index = bands.length - 1; index >= 0; index -= 1) {
      const bandY = bands[index][0].sourceBox.y;
      if (bandY >= firstY) continue;
      if (firstY - bandY > pitch * 2.6) break;
      if (bands[index].length >= 2) {
        headerIndex = index;
        break;
      }
    }
    // caption: short band above the header
    let caption = "";
    const captionLimit = headerIndex >= 0 ? bands[headerIndex][0].sourceBox.y : firstY;
    for (let index = headerIndex - 1; index >= 0; index -= 1) {
      const band = bands[index];
      const bandY = band[0].sourceBox.y;
      if (captionLimit - bandY > pitch * 2.6) break;
      const captionText = [...band].sort((left, right) => left.sourceBox.x - right.sourceBox.x).map((line) => line.text).join("");
      if (band.length <= 2 && captionText.length <= 32 && !/[。；！？]$/.test(captionText)) {
        caption = captionText;
        for (const line of band) claimed.add(line.id);
        break;
      }
    }
    const rowStart = headerIndex >= 0 ? headerIndex : bands.findIndex((band) => band[0].sourceBox.y >= firstY - pitch * 1.4);
    if (rowStart < 0) continue;
    const headerBand = headerIndex >= 0 && headerIndex === rowStart ? bands[headerIndex] : null;
    // Column anchors come from bands that actually contain several cells and are
    // computed before collecting data rows so the table-end heuristic can tell a
    // first-column body line from a wrapped cell. Using every band would let
    // single-cell continuation lines collapse both columns onto one x.
    const anchorBands = bands
      .slice(rowStart + (headerBand ? 1 : 0))
      .filter((band) => band.length >= 2);
    const columnSourceBands = anchorBands.length > 0 ? anchorBands : headerBand ? [headerBand] : [];
    const dataColumnCount = columnSourceBands.length > 0 ? Math.max(...columnSourceBands.map((band) => Math.min(band.length, 6))) : 0;
    const columns = dataColumnCount >= 2 ? dataColumnCount : Math.max(headerBand?.length ?? 0, dataColumnCount);
    if (columns < 2) continue;
    const anchors = [];
    for (let column = 0; column < columns; column += 1) {
      const xs = columnSourceBands
        .map((band) => [...band].sort((left, right) => left.sourceBox.x - right.sourceBox.x)[column]?.sourceBox.x)
        .filter((value) => typeof value === "number");
      if (xs.length > 0) {
        anchors.push(xs.sort((left, right) => left - right)[Math.floor(xs.length / 2)]);
      } else if (headerBand) {
        const cells = [...headerBand].sort((left, right) => left.sourceBox.x - right.sourceBox.x);
        anchors.push(cells[column]?.sourceBox.x ?? null);
      } else {
        anchors.push(null);
      }
    }
    const dataBands = [];
    let previousY = null;
    const tableEnd = cluster.lastBottom + pitch * 1.5;
    for (let index = rowStart + (headerBand ? 1 : 0); index < bands.length; index += 1) {
      const band = bands[index];
      const bandY = band[0].sourceBox.y;
      if (previousY !== null && bandY - previousY > pitch * 2.2) break;
      // Flowing body text after the table starts in the first column with a long
      // single cell; wrapped table cells continue in a later column.
      if (band.length === 1 && previousY !== null && anchors[0] !== null) {
        const cell = band[0];
        const firstColumn = Math.abs(cell.sourceBox.x - anchors[0]) < 12;
        if (firstColumn && cell.text.length > 24) break;
      }
      // Rows after the last shaded row are only kept for wrapped-cell
      // continuations; other flowing text after the table ends the table.
      if (bandY > tableEnd && !(band.length === 1 && dataBands.length > 0)) break;
      dataBands.push(band);
      previousY = bandY;
    }
    if (dataBands.length === 0) continue;
    let headers = Array.from({ length: columns }, () => "");
    let extraCaption = "";
    const headerBlocks = [];
    if (headerBand) {
      const cells = [...headerBand].sort((left, right) => left.sourceBox.x - right.sourceBox.x);
      for (let column = 0; column < columns; column += 1) {
        const cell = anchors[column] === null
          ? undefined
          : cells.find((candidate) => Math.abs(candidate.sourceBox.x - anchors[column]) < 9);
        if (cell) {
          headers[column] = cell.text;
          headerBlocks.push(cell);
        }
      }
      extraCaption = cells.filter((cell) => !headerBlocks.includes(cell)).map((cell) => cell.text).join("");
      if (!headers.some((header) => header.trim())) {
        headers = Array.from({ length: columns }, (_, index) => cells[index]?.text ?? "");
        headerBlocks.length = 0;
      }
      const headerLooksLikeData = headers.some((header) => header.length > 16 || /[。；！？]$/.test(header));
      if (headerLooksLikeData) {
        headers = Array.from({ length: columns }, () => "");
        headerBlocks.length = 0;
        dataBands.unshift(headerBand);
      }
    }
    const rows = [];
    const rowBlocks = [];
    for (const band of dataBands) {
      const sortedCells = [...band].sort((left, right) => left.sourceBox.x - right.sourceBox.x);
      const row = Array.from({ length: columns }, () => "");
      const blocksOfRow = Array.from({ length: columns }, () => null);
      for (const cell of sortedCells) {
        let bestColumn = -1;
        let bestDistance = Infinity;
        anchors.forEach((anchor, column) => {
          if (anchor === null) return;
          const distance = Math.abs(cell.sourceBox.x - anchor);
          if (distance < bestDistance) {
            bestDistance = distance;
            bestColumn = column;
          }
        });
        if (bestColumn >= 0 && bestDistance < 18) {
          row[bestColumn] = joinText(row[bestColumn], cell.text);
          if (!blocksOfRow[bestColumn]) blocksOfRow[bestColumn] = cell;
        }
      }
      const filled = row.filter((value) => value).length;
      if (filled === 0) continue;
      if (filled === 1 && rows.length > 0) {
        const column = row.findIndex((value) => value);
        rows[rows.length - 1][column] = joinText(rows[rows.length - 1][column], row[column]);
        if (!rowBlocks[rowBlocks.length - 1][column]) rowBlocks[rowBlocks.length - 1][column] = blocksOfRow[column];
        continue;
      }
      rows.push(row);
      rowBlocks.push(blocksOfRow);
    }
    if (rows.length === 0) continue;
    if (extraCaption) caption = joinText(caption, extraCaption);
    const rich = {};
    headers.forEach((header, index) => {
      const source = headerBlocks[index];
      if (source) attachRuns(rich, `headers[${index}]`, sourceRuns(source));
    });
    rowBlocks.forEach((blocksOfRow, rowIndex) => {
      blocksOfRow.forEach((block, columnIndex) => {
        if (block) attachRuns(rich, `rows[${rowIndex}][${columnIndex}]`, sourceRuns(block));
      });
    });
    for (const block of [...dataBands.flat(), ...(headerBand ?? [])]) claimed.add(block.id);
    items.push({
      kind: "table",
      y: caption ? captionLimit - pitch * 1.4 : firstY - (headerBand ? pitch : 0),
      column: columnOf(cluster.fills[0]),
      headers,
      rows,
      span: cluster.x1 - cluster.x0 > 280 ? "full" : "column",
      caption,
      rich,
    });
  }
  return items;
}

function pageItems(page) {
  const blocks = blocksOnPage(page);
  const lines = blocks.filter((block) => block.type === "paragraph");
  const headings = blocks.filter((block) => block.type === "heading");
  const images = blocks.filter((block) => block.type === "image");
  const callouts = blocks.filter((block) => block.type === "layoutRect" && (block.fill === "dndbluebg" || block.fill === "dndgreenbg"));
  const statPanels = blocks.filter((block) => block.type === "layoutRect" && block.fill === "dndstatbg");
  const inside = (block, box) => {
    const centerX = block.sourceBox.x + block.sourceBox.width / 2;
    const centerY = block.sourceBox.y + block.sourceBox.height / 2;
    return centerX >= box.x - 2 && centerX <= box.x + box.width + 2 && centerY >= box.y - 2 && centerY <= box.y + box.height + 2;
  };
  const claimed = new Set();
  const calloutItems = callouts.map((callout) => {
    const box = callout.sourceBox;
    const containedLines = lines.filter((line) => inside(line, box) && !claimed.has(line.id)).sort((left, right) => left.sourceBox.y - right.sourceBox.y);
    const containedHeadings = headings.filter((line) => inside(line, box) && !claimed.has(line.id)).sort((left, right) => left.sourceBox.y - right.sourceBox.y);
    for (const item of [...containedLines, ...containedHeadings]) claimed.add(item.id);
    const contained = [...containedLines, ...containedHeadings].sort((left, right) => left.sourceBox.y - right.sourceBox.y);
    const titleLine = contained.find((line) => line.sourceBox.y <= box.y + 30
      && (line.type === "heading" || (line.sourceFontSize ?? 0) >= 14)
      && line.text.length <= 60
      && line.sourceBox.width < box.width * 0.9) ?? null;
    if (titleLine) claimed.add(titleLine.id);
    const bodyLines = containedLines.filter((line) => !titleLine || line.sourceBox.y > titleLine.sourceBox.y + titleLine.sourceBox.height - 1);
    const paragraphs = [];
    let current = null;
    for (const line of bodyLines) {
      if (!current) { current = { text: line.text, lastY: line.sourceBox.y, height: line.sourceBox.height }; continue; }
      const gap = line.sourceBox.y - current.lastY;
      if (gap > current.height * 2.1 || line.sourceBox.x > box.x + 12) {
        paragraphs.push(current.text);
        current = { text: line.text, lastY: line.sourceBox.y, height: line.sourceBox.height };
        continue;
      }
      current.text = joinText(current.text, line.text);
      current.lastY = line.sourceBox.y;
    }
    if (current) paragraphs.push(current.text);
    return {
      kind: "callout",
      y: titleLine ? titleLine.sourceBox.y : box.y,
      column: columnOf(callout),
      variant: callout.fill === "dndgreenbg" ? "dmNote" : "readAloud",
      title: titleLine ? titleLine.text : "",
      text: paragraphs.join("\n\n"),
      span: box.width > 260 ? "full" : "column",
    };
  });
  const statItems = [];
  for (const panel of statPanels) {
    const box = panel.sourceBox;
    const full = box.width > 300;
    const stat = parseStatPanel(page, blocks, panel, { x0: box.x, x1: box.x + box.width }, claimed, full ? "full" : "column");
    if (stat) statItems.push(stat);
  }
  const tableItems = tableItemsOnPage(page, blocks, claimed);
  const lineItems = lines.filter((line) => !claimed.has(line.id));
  const headingItems = headings.filter((heading) => !claimed.has(heading.id));
  return { lineItems, headingItems, images, calloutItems, tableItems, statItems };
}

function mergeParagraphs(items) {
  const blocks = [];
  let paragraph = null;
  const flush = () => {
    if (paragraph) blocks.push(paragraph);
    paragraph = null;
  };
  for (const item of items) {
    if (item.kind === "callout" || item.kind === "table" || item.kind === "image" || item.kind === "heading" || item.kind === "statBlock") {
      flush();
      blocks.push(item);
      continue;
    }
    const line = item;
    if (!paragraph) {
      paragraph = { kind: "paragraph", text: line.text, blocks: [line], lastY: line.sourceBox.y, lastHeight: line.sourceBox.height, lastLeft: line.sourceBox.x, lastWidth: line.sourceBox.width };
      continue;
    }
    const gap = line.sourceBox.y - paragraph.lastY;
    const indented = line.sourceBox.x > paragraph.lastLeft + 4;
    const previousShort = paragraph.lastWidth < 233 * 0.8;
    const tooFar = gap > paragraph.lastHeight * 1.95;
    if (indented || previousShort || tooFar) {
      flush();
      paragraph = { kind: "paragraph", text: line.text, blocks: [line], lastY: line.sourceBox.y, lastHeight: line.sourceBox.height, lastLeft: line.sourceBox.x, lastWidth: line.sourceBox.width };
      continue;
    }
    paragraph.text = joinText(paragraph.text, line.text);
    paragraph.blocks.push(line);
    paragraph.lastY = line.sourceBox.y;
    paragraph.lastWidth = line.sourceBox.width;
  }
  flush();
  return blocks;
}

function mergeRichParagraph(blocks) {
  const runs = [];
  let plain = "";
  let hasMarks = false;
  for (const line of blocks) {
    const rich = withRich(line);
    const lineRuns = rich.rich?.text ?? [{ text: line.text }];
    if (plain) {
      const separator = joinText(plain, line.text).slice(plain.length, plain.length + Math.max(0, joinText(plain, line.text).length - plain.length - line.text.length));
      if (separator) runs.push({ text: separator });
    }
    runs.push(...lineRuns);
    if (lineRuns.some((run) => (run.marks ?? []).length > 0)) hasMarks = true;
    plain = joinText(plain, line.text);
  }
  return hasMarks ? runs : null;
}

function pageFlowBlocks(page) {
  const { lineItems, headingItems, images, calloutItems, tableItems, statItems } = pageItems(page);
  const items = [
    ...lineItems.map((line) => ({ kind: "line", y: line.sourceBox.y, column: columnOf(line), block: line })),
    ...headingItems.map((heading) => ({ kind: "heading", y: heading.sourceBox.y, column: columnOf(heading), block: heading })),
    ...images.map((image) => ({ kind: "image", y: image.sourceBox.y, column: columnOf(image), block: image })),
    ...calloutItems,
    ...tableItems,
    ...statItems,
  ].sort((left, right) => left.column.localeCompare(right.column) || left.y - right.y);
  // merge heading continuation lines
  const merged = [];
  for (const item of items) {
    const previous = merged.at(-1);
    if (item.kind === "heading" && previous?.kind === "heading") {
      const previousSize = previous.block.sourceFontSize;
      const size = item.block.sourceFontSize;
      const gap = item.y - previous.y;
      if (previous.column === item.column && previousSize === size && gap < previous.block.sourceBox.height * 2 && gap > 0 && !/^第[一二三四五六七八九十]+章|^附录|^Credits/i.test(item.block.text)) {
        previous.block = { ...previous.block, text: joinText(previous.block.text, item.block.text), sourceBox: { ...previous.block.sourceBox, height: Math.max(previous.block.sourceBox.height, gap + item.block.sourceBox.height) } };
        continue;
      }
    }
    merged.push(item);
  }
  // second pass: collapse heading+line continuation of wrapped headings that lost heading style
  const blocks = [];
  for (let index = 0; index < merged.length; index += 1) {
    const item = merged[index];
    if (item.kind === "heading") {
      // The reference's 30pt lines are chapter titles. The chapter title is
      // structural (rendered by the chapter macro), so it must not become a
      // second H1 heading inside the chapter flow.
      if (item.block.sourceFontSize === 30) continue;
      const level = headingLevelForSize(item.block.sourceFontSize);
      const headingText = splitHeading(item.block.text);
      blocks.push({ kind: "heading", level, text: headingText.chinese, english: headingText.english, y: item.y, column: item.column });
      continue;
    }
    if (item.kind === "line") {
      // handled below in paragraph pass
      const next = merged[index + 1];
      let group = [item];
      let cursor = index + 1;
      while (next && cursor < merged.length) {
        const candidate = merged[cursor];
        if (candidate.kind === "line" && candidate.column === item.column) { group.push(candidate); cursor += 1; continue; }
        break;
      }
      const paragraphs = mergeParagraphs(group.map((entry) => entry.block));
      for (const paragraph of paragraphs) {
        const richText = mergeRichParagraph(paragraph.blocks);
        const firstLine = paragraph.blocks[0];
        const lastLine = paragraph.blocks[paragraph.blocks.length - 1];
        const paragraphBlock = {
          kind: "paragraph",
          text: paragraph.text,
          source: {
            page,
            column: item.column,
            startX: firstLine.sourceBox.x,
            startY: firstLine.sourceBox.y,
            lineCount: paragraph.blocks.length,
            endX: lastLine.sourceBox.x,
            endY: lastLine.sourceBox.y,
            width: lastLine.sourceBox.width,
            height: lastLine.sourceBox.height,
          },
        };
        if (richText) paragraphBlock.rich = { text: richText };
        blocks.push(paragraphBlock);
      }
      index = cursor - 1;
      continue;
    }
    if (item.kind === "image") blocks.push({ kind: "image", block: item.block, column: item.column, y: item.y });
    if (item.kind === "callout") blocks.push(item);
    if (item.kind === "table") blocks.push(item);
    if (item.kind === "statBlock") blocks.push({ ...item });
  }
  const pageWidth = sourceProject.settings.sourcePageSizes?.[String(page)]?.widthPt ?? 595.28;
  return cleanPageBlocks(reorderFullWidthBlocks(blocks, pageWidth));
}

/**
 * Move full-width source blocks to the front of the page flow.
 *
 * This runs after line grouping so moving the p3 adventure map does not change
 * which text lines are merged into paragraphs. The reference places a full-width
 * map/table/image at the page top, before the two columns.
 */
function reorderFullWidthBlocks(blocks, pageWidth) {
  const isFullWidth = (block) => {
    // Only source images are reordered here; full-width tables/stat blocks are
    // page-level blocks already handled by the chapter assembly (moving them
    // before text would also disturb its page-break placement).
    if (block.kind !== "image") return false;
    const width = block.block?.sourceBox?.width;
    return typeof width === "number" && width > pageWidth * 0.55;
  };
  const fullWidth = blocks.filter((block) => isFullWidth(block)).sort((left, right) => (left.y ?? 0) - (right.y ?? 0));
  if (fullWidth.length === 0) return blocks;
  return [...fullWidth, ...blocks.filter((block) => !isFullWidth(block))];
}

// A closing bracket/quote (e.g. "Stormwrack Isle》") is not necessarily the end
// of a sentence. Only real terminal punctuation closes a paragraph for the
// cross-column/page merge pass; otherwise the following fragment is joined back
// to its sentence instead of becoming a separate editor block.
const TERMINAL_PUNCTUATION = /[。！？!?]$/;
// Colon/semicolon/ellipsis end a lead-in, not a sentence, but a following list or
// feature label must stay its own paragraph instead of being glued to the intro.
const MERGE_STOP_PUNCTUATION = /[。！？!?：:；;…]$/;

/**
 * The source PDF's opening page repeats the same intro in both columns. A
 * replica that keeps the absolute layout shows that duplication faithfully, but
 * an editable flow document must not duplicate authored content. Drop repeated
 * paragraphs/headings and join a column-top fragment to the sentence it
 * continues.
 */
function cleanPageBlocks(blocks) {
  const seenParagraphs = new Set();
  const result = [];
  for (const block of blocks) {
    if (block.kind === "paragraph") {
      if (seenParagraphs.has(block.text)) continue;
      const previous = result.at(-1);
      const previousText = String(previous?.text ?? "").trim();
      const nextText = String(block.text ?? "").trim();
      const prefixedLabel = previousText.length <= 24 && nextText.startsWith(previousText);
      const sameColumnContinuation = Boolean(previous?.source && block.source)
        && previous.source.page === block.source.page
        && previous.source.column === block.source.column
        && block.source.startX <= previous.source.startX + 4
        && block.source.startY - previous.source.endY <= (previous.source.height ?? 13) * 1.95;
      const numberedStep = /^[0-9一二三四五六七八九十]+[：:]/.test(previousText)
        && /^([0-9一二三四五六七八九十]+[：:]|提示[：:])/.test(nextText);
      const labelLikeNext = /^[^，。！？]{1,14}[：:]/.test(nextText);
      const standaloneLabel = previous?.source?.lineCount === 1
        && previousText.length <= 24
        && previous.source.endY < 650
        && !/[，,、：:；;—\-]$/.test(previousText)
        && previousText !== nextText
        && (numberedStep || labelLikeNext || !sameColumnContinuation);
      const regionCode = /^[一-鿿]{1,3}\s*[A-Z]\d/.test(nextText);
      const clauseContinues = /[，,、：:（(—\-]$/.test(previousText);
      const bilingualLabel = !regionCode && !clauseContinues && (/^[一-鿿·]{1,10}\s*[A-Za-z]/.test(nextText) || nextText.startsWith("·"));
      const levelLabel = /^(一级|二级|三级|四级|五级|\d+级)冒险者/.test(nextText);
      const continuationParticle = /^(的|了|是|在|也|但|而|并|或|与|和|将|被|把|从|对|为|以|其|这|那|他|她|它|们|地|得|中|上|下|里|后|前)/.test(nextText);
      if (previous?.kind === "paragraph" && !MERGE_STOP_PUNCTUATION.test(previous.text) && !/^[A-Za-z0-9]/.test(block.text)
        && (continuationParticle || (!prefixedLabel && !standaloneLabel && !bilingualLabel && !levelLabel))) {
        const previousTail = previous.text.slice(-24);
        const continuationHead = block.text.slice(0, 24);
        previous.text = joinText(previous.text, block.text);
        if (previous.source && block.source) previous.source = { ...previous.source, endX: block.source.endX, endY: block.source.endY, width: block.source.width, height: block.source.height, lineCount: (previous.source.lineCount ?? 1) + (block.source.lineCount ?? 1) };
        paragraphMergeStats.samePage += 1;
        paragraphMergeSamples.push({ kind: "samePage", page: block.source?.page ?? null, previousTail, continuationHead, text: block.text });
        continue;
      }
      seenParagraphs.add(block.text);
      result.push(block);
      continue;
    }
    if (block.kind === "heading") {
      const duplicate = [...result].reverse().slice(0, 3).some((candidate) => candidate.kind === "heading" && candidate.level === block.level && candidate.text === block.text && candidate.english === block.english);
      if (duplicate) continue;
    }
    result.push(block);
  }
  return result;
}

function headingLevelForSize(size) {
  // 30pt is the chapter title (the chapter macro renders it), 24pt section,
  // 21pt stat-block name / important subheading, 18pt subsection, 14pt
  // sub-subsection. Front-matter sections are promoted separately below.
  return new Map([[30, 1], [24, 2], [21, 2], [18, 3], [14, 4]]).get(size) ?? 4;
}

// ---------------------------------------------------------------------------
// Project assembly
// ---------------------------------------------------------------------------

let blockCounter = 0;
const nextId = (prefix) => `${prefix}-${(blockCounter += 1)}`;
const paragraphMergeStats = { samePage: 0, crossPage: 0 };
const paragraphMergeSamples = [];

function imageBlockFromSource(block) {
  const asset = assetsById.get(block.assetId);
  if (!asset) return null;
  const width = block.sourceBox.width;
  const height = block.sourceBox.height;
  // Preserve the source image's role in flow: very tall full-page art becomes a
  // page-top illustration, wide art spans the columns, small art stays inline.
  const spans = width >= 320;
  return {
    id: nextId("image"),
    type: "image",
    assetId: block.assetId,
    layout: spans ? "span-inline" : "column-inline",
    placement: "here",
    width: spans ? "full" : "column",
    // M6-7: span images default to the full text width in native two-column mode;
    // only an explicit maxHeight (> 0) should cap the height.
    maxHeight: spans ? 0 : 72,
    fit: "contain",
    alignment: "center",
    caption: "",
    altText: `参考页 ${block.sourcePage} 图片`,
    edgeStyle: "none",
  };
}

function mergeParagraphRichText(previous, continuation) {
  if (!previous.rich && !continuation.rich) return undefined;
  const previousText = String(previous.text ?? "");
  const continuationText = String(continuation.text ?? "");
  const mergedText = joinText(previousText, continuationText);
  const separator = mergedText.slice(previousText.length, mergedText.length - continuationText.length);
  const previousRuns = previous.rich?.text ?? (previousText ? [{ text: previousText }] : []);
  const continuationRuns = continuation.rich?.text ?? (continuationText ? [{ text: continuationText }] : []);
  const runs = [...previousRuns];
  if (separator) runs.push({ text: separator });
  runs.push(...continuationRuns);
  return { ...(previous.rich ?? {}), ...(runs.length ? { text: runs } : {}) };
}

/**
 * Join a paragraph whose last line ends at a column/page bottom to the fragment
 * that starts at the next page top. `cleanPageBlocks` only runs per page, so
 * without this pass the same source paragraph becomes two editor blocks at a
 * page break (or after a page-top float).
 */
function mergeCrossPageParagraphs(blocks) {
  const result = [];
  for (const block of blocks) {
    const previous = result.at(-1);
    const continuation = previous?.kind === "paragraph"
      && block.kind === "paragraph"
      && previous.source && block.source
      && previous.source.page !== block.source.page
      && !MERGE_STOP_PUNCTUATION.test(String(previous.text ?? "").trim())
      && previous.source.endY >= 600
      && block.source.startY <= 120;
    if (!continuation) {
      result.push(block);
      continue;
    }
    const mergedRich = mergeParagraphRichText(previous, block);
    const previousTail = String(previous.text ?? "").slice(-24);
    const continuationHead = String(block.text ?? "").slice(0, 24);
    previous.text = joinText(String(previous.text ?? ""), String(block.text ?? ""));
    if (mergedRich) previous.rich = mergedRich;
    previous.source = { ...previous.source, endX: block.source.endX, endY: block.source.endY, width: block.source.width, height: block.source.height };
    paragraphMergeStats.crossPage += 1;
    paragraphMergeSamples.push({ kind: "crossPage", page: previous.source.page, continuationPage: block.source.page, previousTail, continuationHead, text: block.text });
  }
  return result;
}

function buildChapter(chapterRange) {
  const chapterBlocks = [];
  const chapterFlow = [];
  const firstPage = chapterRange.from;
  let chapterTitle = chapterRange.title;
  let chapterEnglish = chapterRange.english;
  let coverAssetId = null;
  let openingImageAssetId = null;
  let openingImageY = null;
  if (chapterRange.kind !== "frontMatter") {
    const { images } = pageItems(firstPage);
    const opening = images.find((image) => image.sourceBox.y < 240 && image.sourceBox.width >= 280);
    if (opening) {
      openingImageAssetId = opening.assetId;
      openingImageY = opening.sourceBox.y;
    }
  }
  for (let page = chapterRange.from; page <= chapterRange.to; page += 1) {
    const { headingItems } = pageItems(page);
    let skipTitleY = null;
    if (chapterRange.kind === "frontMatter" && page === 1) {
      const titleHeading = headingItems.find((heading) => heading.sourceFontSize === 30);
      if (titleHeading) {
        const split = splitHeading(titleHeading.text);
        chapterTitle = split.chinese || chapterTitle;
        chapterEnglish = split.english || chapterEnglish;
        skipTitleY = titleHeading.sourceBox.y;
      }
      const coverImage = blocksOnPage(1).find((block) => block.type === "image");
      coverAssetId = coverImage?.assetId ?? null;
      // In flow layout the artwork is an in-flow span image rather than a
      // full-page cover: the cover renderer only supports edge-to-edge art and
      // pushes the title onto the next page.
      if (coverImage) {
        chapterBlocks.push({
          id: nextId("image"), type: "image", assetId: coverImage.assetId, layout: "span-inline",
          placement: "here", width: "full", maxHeight: 0, fit: "contain", alignment: "center",
          caption: "", altText: "参考页 1 图片", edgeStyle: "none",
        });
      }
    }
    if (page === firstPage && (chapterRange.kind === "chapter" || chapterRange.kind === "appendix")) {
      const opening = [...headingItems].sort((left, right) => left.sourceBox.y - right.sourceBox.y)[0];
      if (opening && ((opening.sourceFontSize ?? 0) >= 24 || /^第\s*[0-9一二三四五六七八九十]+\s*章|^附录\s*[A-Za-z]?|^Credits/i.test(opening.text))) {
        skipTitleY = opening.sourceBox.y;
      }
    }
    const flowBlocks = pageFlowBlocks(page);
    for (const block of flowBlocks) {
      // Full-width stat blocks are kept together by the renderer. A forced page
      // break here stranded the Runara intro paragraph on an almost empty page
      // before its stat; preserve authored flow instead.
      if (chapterRange.kind === "frontMatter" && page === 1 && block.kind === "image") continue;
      if (skipTitleY !== null && block.kind === "heading" && Math.abs(block.y - skipTitleY) < 1) continue;
      if (openingImageY !== null && page === firstPage && block.kind === "image" && Math.abs(block.y - openingImageY) < 1) continue;
      chapterFlow.push(block);
    }
    // Source page boundaries are not replayed: chapters already start a new
    // page and forcing \clearpage inside multicols produced blank pages.
  }
  for (const block of mergeCrossPageParagraphs(chapterFlow)) {
    if (block.kind === "statBlock" && block.span === "full") {
      const textLength = block.lines.reduce((sum, line) => sum + line.label.length + line.value.length, 0)
        + block.actions.reduce((sum, action) => sum + action.name.length + action.text.length, 0);
      if (textLength > 500) {
        const previous = chapterBlocks.at(-1);
        if (previous?.type === "paragraph" && String(previous.text ?? "").length <= 160) chapterBlocks.splice(chapterBlocks.length - 1, 0, { id: nextId("page-break"), type: "pageBreak" });
        else chapterBlocks.push({ id: nextId("page-break"), type: "pageBreak" });
      }
    }
    const modelBlock = toModelBlock(block);
    if (!modelBlock) continue;
    if (chapterRange.kind === "frontMatter" && modelBlock.type === "heading") {
      const text = String(modelBlock.text ?? "").trim();
      if (FRONT_MATTER_H2_TITLES.some((title) => text === title || text.startsWith(title))) {
        modelBlock.level = 2;
      }
    }
    chapterBlocks.push(modelBlock);
  }
  return {
    id: `chapter-${chapterRange.from}`,
    kind: chapterRange.kind,
    title: chapterTitle,
    ...(chapterEnglish ? { english: chapterEnglish } : {}),
    ...(openingImageAssetId ? { openingImageAssetId } : {}),
    blocks: chapterBlocks,
    coverAssetId,
  };
}

function toModelBlock(block) {
  if (block.kind === "paragraph") return { id: nextId("paragraph"), type: "paragraph", text: block.text, ...(block.rich ? { rich: block.rich } : {}) };
  if (block.kind === "heading") {
    // The editor validates the Chinese text field. A heading such as "C9."
    // can have an English-only label in the PDF; keep it as the visible text
    // instead of importing an empty heading block.
    const text = (block.text ?? "").trim() || (block.english ?? "").trim();
    const english = (block.text ?? "").trim() && (block.english ?? "").trim() ? block.english : undefined;
    return { id: nextId("heading"), type: "heading", level: block.level, text, ...(english ? { english } : {}) };
  }
  if (block.kind === "callout") return { id: nextId("callout"), type: "callout", variant: block.variant, title: block.title, text: block.text, span: block.span, placement: "here" };
  if (block.kind === "table") return { id: nextId("table"), type: "table", headers: block.headers, rows: block.rows, span: block.span, ...(block.caption ? { caption: block.caption } : {}), ...(block.rich && Object.keys(block.rich).length ? { rich: block.rich } : {}) };
  if (block.kind === "statBlock") return {
    id: nextId("statBlock"),
    type: "statBlock",
    name: block.name,
    ...(block.english ? { english: block.english } : {}),
    ...(block.creatureType ? { creatureType: block.creatureType } : {}),
    lines: block.lines,
    ...(block.abilities.length ? { abilities: block.abilities } : {}),
    actions: block.actions,
    span: block.span ?? "column",
    ...(block.rich && Object.keys(block.rich).length ? { rich: block.rich } : {}),
  };
  if (block.kind === "image") return imageBlockFromSource(block.block);
  return null;
}

function normalizedStatName(block) {
  return `${block.name ?? ""}|${block.english ?? ""}`.replace(/\s+/g, "").replace(/[（(]续[）)]|续$/g, "");
}

function shiftStatRichPaths(rich, offsets) {
  const shifted = {};
  for (const [key, runs] of Object.entries(rich ?? {})) {
    const match = key.match(/^(lines|abilities|actions)\[(\d+)\]\.(.+)$/);
    if (!match) {
      shifted[key] = runs;
      continue;
    }
    const base = match[1] === "lines" ? offsets.lines : match[1] === "abilities" ? offsets.abilities : offsets.actions;
    shifted[`${match[1]}[${Number(match[2]) + base}].${match[3]}`] = runs;
  }
  return shifted;
}

function mergeStatBlocks(previous, continuation) {
  const lineOffset = previous.lines.length;
  const abilityOffset = previous.abilities?.length ?? 0;
  const actionOffset = previous.actions.length;
  const continuationRich = shiftStatRichPaths(continuation.rich, { lines: lineOffset, abilities: abilityOffset, actions: actionOffset });
  return {
    ...previous,
    lines: [...previous.lines, ...continuation.lines],
    ...(previous.abilities || continuation.abilities
      ? { abilities: [...(previous.abilities ?? []), ...(continuation.abilities ?? [])] }
      : {}),
    actions: [...previous.actions, ...continuation.actions],
    creatureType: previous.creatureType || continuation.creatureType,
    english: previous.english || continuation.english,
    span: previous.span === "full" || continuation.span === "full" ? "full" : previous.span,
    ...(previous.rich || continuation.rich
      ? { rich: { ...(previous.rich ?? {}), ...continuationRich } }
      : {}),
  };
}

/**
 * Merge adjacent StatBlock fragments produced by a stat panel that continues
 * across a page/column break: the same visual stat block must be one block.
 */
function mergeStatBlockContinuations(chapters) {
  let merged = 0;
  const result = chapters.map((chapter) => {
    const kept = [];
    for (let index = 0; index < chapter.blocks.length; index += 1) {
      const block = chapter.blocks[index];
      const previous = kept.at(-1);
      // Drop a page break that separates two fragments of the same stat panel.
      if (block.type === "pageBreak") {
        const next = chapter.blocks[index + 1];
        if (previous?.type === "statBlock" && next?.type === "statBlock" && normalizedStatName(previous) === normalizedStatName(next)) {
          merged += 1;
          continue;
        }
      }
      if (block.type === "statBlock" && previous?.type === "statBlock" && normalizedStatName(previous) === normalizedStatName(block)) {
        kept[kept.length - 1] = mergeStatBlocks(previous, block);
        merged += 1;
        continue;
      }
      kept.push(block);
    }
    return { ...chapter, blocks: kept };
  });
  return { chapters: result, merged };
}

function mergeTableContinuations(chapters) {
  let merged = 0;
  const result = chapters.map((chapter) => {
    const kept = [];
    for (const block of chapter.blocks) {
      const previous = kept.at(-1);
      const continuation = block.type === "table" && previous?.type === "table"
        && block.headers.every((header) => !String(header ?? "").trim())
        && (block.rows[0]?.[0] ?? "") === "";
      if (continuation) {
        const firstRow = block.rows[0] ?? [];
        const lastRow = previous.rows[previous.rows.length - 1];
        firstRow.forEach((cell, column) => {
          if (cell && column < lastRow.length) lastRow[column] = joinText(lastRow[column], cell);
        });
        for (const row of block.rows.slice(1)) previous.rows.push(row);
        if (!previous.caption && block.caption) previous.caption = block.caption;
        merged += 1;
        continue;
      }
      kept.push(block);
    }
    return { ...chapter, blocks: kept };
  });
  return { chapters: result, merged };
}

function mergeCalloutRich(previous, continuation) {
  if (!previous.rich && !continuation.rich) return undefined;
  const previousText = String(previous.text ?? "");
  const continuationText = String(continuation.text ?? "");
  const mergedText = joinText(previousText, continuationText);
  const separator = mergedText.slice(previousText.length, mergedText.length - continuationText.length);
  const previousRuns = previous.rich?.text ?? (previousText ? [{ text: previousText }] : []);
  const continuationRuns = continuation.rich?.text ?? (continuationText ? [{ text: continuationText }] : []);
  const runs = [...previousRuns];
  if (separator) runs.push({ text: separator });
  runs.push(...continuationRuns);
  return { ...(previous.rich ?? {}), ...(runs.length ? { text: runs } : {}) };
}

function mergeCalloutContinuations(chapters) {
  let merged = 0;
  const result = chapters.map((chapter) => {
    const kept = [];
    for (const block of chapter.blocks) {
      const previous = kept.at(-1);
      const continuation = block.type === "callout" && previous?.type === "callout"
        && block.variant === previous.variant
        && String(block.title ?? "") === String(previous.title ?? "")
        && String(block.span ?? "column") === String(previous.span ?? "column");
      if (continuation) {
        const mergedRich = mergeCalloutRich(previous, block);
        kept[kept.length - 1] = {
          ...previous,
          text: joinText(String(previous.text ?? ""), String(block.text ?? "")),
          ...(mergedRich ? { rich: mergedRich } : {}),
          ...(block.marker && !previous.marker ? { marker: block.marker } : {}),
        };
        merged += 1;
        continue;
      }
      kept.push(block);
    }
    return { ...chapter, blocks: kept };
  });
  return { chapters: result, merged };
}

// Images that the native layout emits as image-only pages (p14/p38/p47/p51 in
// the M9 evidence) sit at the tail of a section without body text after them.
// Density-first ordering moves such a short/wide image before the section's
// nearest heading so the section body can fill the rest of the page. The list is
// keyed by the source asset id: p14 asset-013-017, p38 asset-038-073,
// p47 asset-045-190, p51 asset-047-266.
const SECTION_END_IMAGE_ASSETS = new Set([
  "asset-013-017",
  "asset-038-073",
  "asset-045-190",
  "asset-047-266",
  // Companion section-end images that become the next image-only page after the
  // four primary moves: p39/p45/p50 in the M10 direct-native check.
  "asset-039-096",
  "asset-043-172",
  "asset-047-264",
  // M10 follow-up: asset-045-202 (octopus art) is handled separately before the
  // Sinensa stat block so the strip page is filled by the image + stat.
]);

function reorderSectionEndImages(chapters) {
  const reorders = [];
  const result = chapters.map((chapter) => {
    if (chapter.kind === "frontMatter") return chapter;
    const blocks = chapter.blocks;
    const moves = [];
    const removable = new Set();
    for (let index = 0; index < blocks.length; index += 1) {
      const block = blocks[index];
      if (block.type !== "image" || !SECTION_END_IMAGE_ASSETS.has(block.assetId)) continue;
      // The Sinensa-followup wide art is placed before the Myconid section
      // heading, so the section body and stats fill the page that otherwise ends
      // after the Sinensa strip. Other late images attach to the following
      // heading (or the nearest preceding one) and are inserted after it.
      const insertBeforeHeading = false;
      const forcePrecedingHeading = block.assetId === "asset-045-202";
      let headingIndex = -1;
      if (!forcePrecedingHeading && blocks[index + 1]?.type === "heading") {
        headingIndex = index + 1;
      } else {
        for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
          if (blocks[cursor].type === "heading") {
            headingIndex = cursor;
            break;
          }
        }
      }
      if (headingIndex < 0) continue;
      const previous = blocks[index - 1];
      const next = blocks[index + 1];
      moves.push({
        image: block,
        imageId: block.id,
        assetId: block.assetId,
        imageIndex: index,
        headingIndex,
        headingId: blocks[headingIndex].id,
        headingText: blocks[headingIndex].text,
        insertBeforeHeading,
        previousBlockId: previous?.id ?? null,
        nextBlockId: next?.id ?? null,
        before: blocks.slice(Math.max(0, index - 2), index + 3).map((entry) => `${entry.type}:${entry.id}`),
        mergeSplitParagraph: false,
      });
      removable.add(block.id);
    }
    if (moves.length === 0) return chapter;
    const byHeading = new Map();
    for (const move of moves) {
      const list = byHeading.get(move.headingId) ?? [];
      list.push(move);
      byHeading.set(move.headingId, list);
    }
    const rebuilt = [];
    for (const block of blocks) {
      const moving = byHeading.get(block.id) ?? [];
      if (moving.length > 0) {
        const before = moving.filter((move) => move.insertBeforeHeading).sort((left, right) => left.imageIndex - right.imageIndex);
        const after = moving.filter((move) => !move.insertBeforeHeading).sort((left, right) => left.imageIndex - right.imageIndex);
        for (const move of before) rebuilt.push(move.image);
        if (!removable.has(block.id)) rebuilt.push(block);
        // Place the image immediately after the section heading, before the
        // section's first body paragraph, so text can fill the page after it
        // without crossing a stat-block strip boundary.
        for (const move of after) rebuilt.push(move.image);
      } else if (!removable.has(block.id)) {
        rebuilt.push(block);
      }
    }
    // Image-only block order fix keeps the generated block count/paragraph
    // boundaries unchanged; paragraph merging is out of scope for M10-3.
    for (const move of moves) {
      const imageIndex = rebuilt.findIndex((entry) => entry.id === move.imageId);
      reorders.push({
        chapterId: chapter.id,
        imageId: move.imageId,
        assetId: move.assetId,
        headingId: move.headingId,
        headingText: move.headingText,
        before: move.before,
        after: rebuilt.slice(Math.max(0, imageIndex - 2), imageIndex + 4).map((entry) => `${entry.type}:${entry.id}`),
        mergedSplitParagraph: move.mergeSplitParagraph,
      });
    }
    return { ...chapter, blocks: rebuilt };
  });
  return { chapters: result, reorders };
}

/**
 * Put the wide octopus art immediately before the Sinensa stat block. In the
 * native layout the Sinensa strip otherwise ends its page alone and the
 * following page-top image forces a new page, leaving the Sinensa page half
 * empty. Image + Sinensa on the same page fills that page.
 */
function reorderSinensaWideImages(chapters) {
  const reorders = [];
  const result = chapters.map((chapter) => {
    if (chapter.kind === "frontMatter") return chapter;
    const blocks = chapter.blocks;
    const imageIndex = blocks.findIndex((block) => block.type === "image" && block.assetId === "asset-045-202");
    const statIndex = blocks.findIndex((block) => block.type === "statBlock" && String(block.name ?? "").includes("塞娜萨"));
    if (imageIndex < 0 || statIndex < 0 || imageIndex === statIndex - 1) return chapter;
    const image = blocks[imageIndex];
    const before = blocks.slice(Math.max(0, imageIndex - 2), imageIndex + 3).map((block) => `${block.type}:${block.id}`);
    const without = blocks.filter((_, index) => index !== imageIndex);
    const insertIndex = without.findIndex((block) => block.type === "statBlock" && String(block.name ?? "").includes("塞娜萨"));
    without.splice(insertIndex, 0, image);
    reorders.push({
      chapterId: chapter.id,
      imageId: image.id,
      assetId: image.assetId,
      before,
      after: without.slice(Math.max(0, insertIndex - 3), insertIndex + 4).map((block) => `${block.type}:${block.id}`),
      beforeStatId: blockIdAt(blocks, statIndex),
    });
    return { ...chapter, blocks: without };
  });
  return { chapters: result, reorders };
}

function blockIdAt(blocks, index) {
  return blocks[index]?.id ?? null;
}

const rawChapters = CHAPTER_RANGES.map(buildChapter);
const mergedResult = mergeStatBlockContinuations(rawChapters);
const tableMerged = mergeTableContinuations(mergedResult.chapters);
const calloutMerged = mergeCalloutContinuations(tableMerged.chapters);
const imageReordered = reorderSectionEndImages(calloutMerged.chapters);
const sinensaReordered = reorderSinensaWideImages(imageReordered.chapters);
const chapters = sinensaReordered.chapters.map((chapter) => {
  const kept = [];
  for (const block of chapter.blocks) {
    const previous = kept.at(-1);
    // A forced break directly after another full-width stat block (or after a
    // break) would ship an almost empty page; the theme's full-width box is
    // already a page-level element.
    if (block.type === "pageBreak" && (previous?.type === "pageBreak" || previous?.type === "statBlock")) continue;
    kept.push(block);
  }
  return {
    ...chapter,
    blocks: kept.filter((block) => {
    if (block.type === "heading") {
      // Chapter titles are structural; a level-0 heading here would add a
      // second title page (and a \clearpage) inside the chapter flow.
      if (block.level === 0) return false;
      return Boolean((block.text ?? "").trim() || (block.english ?? "").trim());
    }
    if (block.type === "paragraph") return Boolean((block.text ?? "").trim());
    if (block.type === "statBlock") return Boolean((block.name ?? "").trim()) && (block.lines.length > 0 || block.actions.length > 0);
      return true;
    }),
  };
});
const coverChapter = chapters[0];
const frontMatterChapter = chapters.find((chapter) => chapter.kind === "frontMatter");
if (frontMatterChapter && !frontMatterChapter.blocks.some((block) => block.type === "toc")) {
  frontMatterChapter.blocks.push({ id: nextId("toc"), type: "toc" });
}
function expectedStatPanelNames() {
  const panels = sourceBlocks
    .filter((block) => block.type === "layoutRect" && block.fill === "dndstatbg")
    .sort((left, right) => left.sourcePage - right.sourcePage || left.sourceBox.y - right.sourceBox.y || left.sourceBox.x - right.sourceBox.x);
  const names = [];
  for (const panel of panels) {
    const box = panel.sourceBox;
    const headings = sourceBlocks
      .filter((block) => block.type === "heading"
        && block.sourcePage === panel.sourcePage
        && block.sourceBox.x >= box.x - 3 && block.sourceBox.x <= box.x + box.width + 3
        && block.sourceBox.y >= box.y - 8 && block.sourceBox.y <= box.y + box.height + 8
        && (block.sourceFontSize ?? 0) >= 21)
      .sort((left, right) => left.sourceBox.y - right.sourceBox.y || left.sourceBox.x - right.sourceBox.x);
    let name = "";
    let lastY = null;
    for (const heading of headings) {
      if (lastY !== null && heading.sourceBox.y - lastY > heading.sourceBox.height * 2.2) break;
      name = joinText(name, heading.text);
      lastY = heading.sourceBox.y;
    }
    names.push(splitHeading(name).chinese.trim());
  }
  return names;
}

const expectedPanelNames = expectedStatPanelNames();
const calloutBlocks = chapters.flatMap((chapter) => chapter.blocks).filter((block) => block.type === "callout");
let adjacentCalloutFragments = 0;
for (const chapter of chapters) {
  for (let index = 1; index < chapter.blocks.length; index += 1) {
    const previous = chapter.blocks[index - 1];
    const block = chapter.blocks[index];
    if (previous.type === "callout" && block.type === "callout"
      && previous.variant === block.variant
      && String(previous.title ?? "") === String(block.title ?? "")
      && String(previous.span ?? "column") === String(block.span ?? "column")) adjacentCalloutFragments += 1;
  }
}
if (adjacentCalloutFragments > 0) {
  throw new Error(`callout 续段未合并：仍存在 ${adjacentCalloutFragments} 对相邻同 variant/title/span callout`);
}
const sourceStatPanelCount = expectedPanelNames.length;
const finalStatBlocks = chapters.flatMap((chapter) => chapter.blocks).filter((block) => block.type === "statBlock");
const finalStatNames = finalStatBlocks.map((block) => String(block.name ?? "").trim());
const duplicateFinalStatNames = finalStatNames.filter((name, index) => finalStatNames.indexOf(name) !== index);
if (duplicateFinalStatNames.length > 0) {
  throw new Error(`同一视觉资料块被拆成多个 StatBlock：${[...new Set(duplicateFinalStatNames)].join("、")}`);
}
if (finalStatBlocks.length !== sourceStatPanelCount) {
  throw new Error(`StatBlock 数量与视觉资料块不一致：${finalStatBlocks.length} 个 StatBlock / ${sourceStatPanelCount} 个视觉资料块`);
}
const expectedNamesSorted = [...expectedPanelNames].sort();
const finalNamesSorted = [...finalStatNames].sort();
const statPanelNameMismatch = expectedNamesSorted.filter((name, index) => name !== finalNamesSorted[index]);
if (statPanelNameMismatch.length > 0 || expectedNamesSorted.length !== finalNamesSorted.length) {
  throw new Error(`StatBlock 与视觉资料块名称不对应：${JSON.stringify({ expected: expectedNamesSorted, actual: finalNamesSorted })}`);
}
const headingLevels = {};
const allHeadings = chapters.flatMap((chapter) => chapter.blocks).filter((block) => block.type === "heading");
for (const heading of allHeadings) headingLevels[heading.level] = (headingLevels[heading.level] ?? 0) + 1;
const frontMatterHeadingIssues = [];
const fm = chapters.find((chapter) => chapter.kind === "frontMatter");
for (const block of fm?.blocks ?? []) {
  if (block.type !== "heading") continue;
  const text = String(block.text ?? "").trim();
  const wantsH2 = FRONT_MATTER_H2_TITLES.some((title) => text === title || text.startsWith(title));
  if (wantsH2 && block.level !== 2) frontMatterHeadingIssues.push(`${text} level ${block.level}`);
  if (!wantsH2 && !FRONT_MATTER_H2_TITLES.some((title) => text.startsWith(title)) && text && block.level === 1) {
    frontMatterHeadingIssues.push(`${text} unexpected H1`);
  }
}
if (frontMatterHeadingIssues.length > 0) {
  throw new Error(`frontMatter 标题层级未达标：${frontMatterHeadingIssues.join("；")}`);
}
const unexpectedH1 = allHeadings.filter((heading) => heading.level <= 1);
if (unexpectedH1.length > 0) {
  throw new Error(`存在未由 chapter 宏处理的 H1/H0 标题：${unexpectedH1.slice(0, 8).map((heading) => heading.text).join("、")}`);
}
// Users may hand-edit the front matter (序章) in the generated project. A full
// extraction must never replace `chapters/001`; reuse the existing output's
// frontMatter chapter, or the explicit snapshot when the output does not exist.
function readPreservedFrontMatter() {
  const candidates = [
    output,
    "build/preserved-frontmatter/frontmatter-chapter.json",
  ];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(readFileSync(candidate, "utf8"));
      const chapter = parsed.chapters
        ? parsed.chapters.find((entry) => entry.kind === "frontMatter")
        : parsed;
      if (chapter?.kind === "frontMatter" && Array.isArray(chapter.blocks)) {
        return { chapter, source: candidate };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`frontMatter preservation skipped ${candidate}: ${message.slice(0, 160)}`);
    }
  }
  return null;
}
const preservedFrontMatter = readPreservedFrontMatter();
const generatedChapters = chapters.map(({ coverAssetId, ...chapter }) => chapter);
if (preservedFrontMatter) {
  const frontMatterIndex = generatedChapters.findIndex((chapter) => chapter.kind === "frontMatter");
  if (frontMatterIndex >= 0) generatedChapters[frontMatterIndex] = preservedFrontMatter.chapter;
}
const usedBlockIds = new Set();
for (const chapter of generatedChapters) {
  for (const block of chapter.blocks) {
    if (!usedBlockIds.has(block.id)) {
      usedBlockIds.add(block.id);
      continue;
    }
    block.id = nextId(block.type === "statBlock" ? "statBlock" : block.type);
    usedBlockIds.add(block.id);
  }
}
const project = {
  schemaVersion: 1,
  id: "stormwreck-isle-structured-replica",
  title: coverChapter.title,
  subtitle: coverChapter.english,
  // `headingLevelScheme: 2` denotes the rich scheme (0=module, 1=chapter,
  // 2=section, 3=subsection, 4=sub-subsection). Without the marker the renderer
  // migrates legacy body headings one level deeper and the calibrated levels
  // above would be shifted again.
  settings: { pageSize: "A4", language: "zh-CN", twoColumn: true, theme: "storm-isle", headingNumbering: false, layoutMode: "flow", headingLevelScheme: 2 },

  chapters: generatedChapters,
  assets,
  updatedAt: new Date().toISOString(),
};
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, JSON.stringify(project, null, 2), "utf8");

const allBlocks = project.chapters.flatMap((chapter) => chapter.blocks);
const counts = {};
for (const block of allBlocks) counts[block.type] = (counts[block.type] ?? 0) + 1;
const paragraphBlocks = allBlocks.filter((block) => block.type === "paragraph");
const allLines = sourceBlocks.filter((block) => block.type === "paragraph");
const mergedLines = paragraphBlocks.reduce((sum, block) => sum + (block.text.length > 0 ? 1 : 0), 0);
const richBlocks = [...paragraphBlocks, ...allBlocks.filter((block) => block.type === "heading")].filter((block) => block.rich);
console.log(JSON.stringify({
  output,
  frontMatterPreservation: preservedFrontMatter
    ? { source: preservedFrontMatter.source, blocks: preservedFrontMatter.chapter.blocks.length }
    : null,
  chapters: project.chapters.length,
  blocks: allBlocks.length,
  counts,
  sourceLines: allLines.length,
  paragraphBlocks: paragraphBlocks.length,
  richBlocks: richBlocks.length,
  richRuns: richBlocks.reduce((sum, block) => sum + Object.values(block.rich).reduce((inner, runs) => inner + runs.length, 0), 0),
  headingLevels,
  sourceStatPanels: sourceStatPanelCount,
  statBlocks: finalStatBlocks.length,
  statPanelNamesMatch: true,
  mergedStatBlockContinuations: mergedResult.merged,
  mergedTableContinuations: tableMerged.merged,
  mergedCalloutContinuations: calloutMerged.merged,
  imageReorders: [...imageReordered.reorders, ...sinensaReordered.reorders],
  paragraphMerges: paragraphMergeStats,
  paragraphMergeSamples,
  calloutBlocks: calloutBlocks.length,
  adjacentCalloutFragments,
  mapImage: (() => {
    const index = fm?.blocks.findIndex((block) => block.type === "image" && String(block.altText ?? "").includes("参考页 3")) ?? -1;
    if (index < 0) return null;
    const block = fm.blocks[index];
    const previous = fm.blocks[index - 1];
    const next = fm.blocks[index + 1];
    return {
      id: block.id,
      index,
      previous: previous ? `${previous.type}:${String(previous.text ?? previous.altText ?? "").slice(0, 24)}` : null,
      next: next ? `${next.type}:${String(next.text ?? next.altText ?? "").slice(0, 24)}` : null,
      layout: block.layout,
      placement: block.placement,
    };
  })(),
  frontMatterH2: FRONT_MATTER_H2_TITLES.filter((title) => fm?.blocks.some((block) => block.type === "heading" && String(block.text ?? "").startsWith(title))),
}, null, 2));
