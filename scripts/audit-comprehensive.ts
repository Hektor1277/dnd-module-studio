import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

/**
 * Repeatable audit of the comprehensive boundary fixture PDFs.
 *
 * For every variant the script:
 *  1. renders each page at 110 dpi into `build/audit-comprehensive/<slug>/pages`,
 *  2. probes exact visible image rectangles (pdftocairo SVG), text rectangles
 *     (pdftotext -bbox) and raster classes (shadow halo, ink coverage),
 *  3. writes readable contact sheets plus one annotated PNG per flagged page,
 *  4. maps the QAxxx block markers back to project blocks and derives findings
 *     (image overlap/occlusion, shadow halo, blank pages, margin overflow,
 *     orphan sub-headings, continuation blocks),
 *  5. optionally regenerates and compiles the two minimal LaTeX repros.
 *
 * Usage:
 *   npx vite-node scripts/audit-comprehensive.ts
 *   npx vite-node scripts/audit-comprehensive.ts --variant=storm --no-repro
 *   npx vite-node scripts/audit-comprehensive.ts --rebuild
 *   npx vite-node scripts/audit-comprehensive.ts --build-root=build/audit-comprehensive/pinned-src --output=build/audit-comprehensive/head-787a8a3
 *
 * Outputs JSON under `build/audit-comprehensive/`; the human report lives in
 * `docs/COMPREHENSIVE-AUDIT.md`.
 */

const root = resolve(import.meta.dirname, "..");
let outRoot = resolve(root, "build/audit-comprehensive");

const texBinCandidates = [
  "E:/Tools/texlive/2025/bin/windows",
  "C:/texlive/2025/bin/windows",
  "/e/Tools/texlive/2025/bin/windows",
];

interface Variant {
  slug: string;
  label: string;
  buildDir: string;
  compileArgs: string[];
}

const variants: Variant[] = [
  {
    slug: "storm",
    label: "A4 双栏 · storm-isle",
    buildDir: "build/comprehensive-test-project",
    compileArgs: ["--variant=a4-two-column", "--theme=storm-isle"],
  },
  {
    slug: "official-adapted",
    label: "A4 双栏 · official-5e adapted",
    buildDir: "build/comprehensive-test-project-a4-two-column-official-5e-adapted",
    compileArgs: ["--variant=a4-two-column", "--theme=official-5e", "--layout=adapted"],
  },
  {
    slug: "official-strict",
    label: "Letter 双栏 · official-5e strict",
    buildDir: "build/comprehensive-test-project-letter-two-column-official-5e-strict",
    compileArgs: ["--variant=letter-two-column", "--theme=official-5e", "--layout=strict"],
  },
];

interface BlockLike {
  id: string;
  type: string;
  [key: string]: unknown;
}

interface ChapterLike {
  id: string;
  title?: string;
  blocks: BlockLike[];
}

interface ProjectLike {
  id: string;
  title: string;
  settings: { pageSize: string; theme: string; twoColumn: boolean };
  chapters: ChapterLike[];
}

interface BlockMeta {
  marker: string;
  chapterId: string;
  chapterTitle: string;
  blockId: string;
  type: string;
  detail: string;
}

interface ProbeImage {
  rect: [number, number, number, number];
  clipped: boolean;
  masked: boolean;
  halo?: {
    leftPt: number;
    rightPt: number;
    topPt: number;
    bottomPt: number;
    leftColor: [number, number, number] | null;
    topColor: [number, number, number] | null;
    leftLight: boolean;
    topLight: boolean;
  };
  blockId?: string;
}

interface ProbeFlag {
  kind: string;
  severity: "critical" | "high" | "medium" | "low";
  [key: string]: unknown;
}

interface ProbePage {
  page: number;
  pageSize: [number, number];
  nWords: number;
  images: ProbeImage[];
  background: [number, number, number];
  inkRatio: number | null;
  markers: string[];
  markerPositions: { marker: string; x0: number; y0: number; x1: number; y1: number }[];
  contentBBox: { x0: number; x1: number; top: number; bottom: number } | null;
  flags: ProbeFlag[];
}

interface ProbePdf {
  pdf: string;
  pageCount: number;
  pages: ProbePage[];
}

interface Finding {
  page: number;
  severity: ProbeFlag["severity"];
  kind: string;
  detail: string;
  blocks: string[];
}

const severityRank: Record<ProbeFlag["severity"], number> = { critical: 0, high: 1, medium: 2, low: 3 };

function texBin(): string | undefined {
  return texBinCandidates.find((candidate) => existsSync(join(candidate, "pdftoppm.exe")) || existsSync(candidate));
}

function commandEnvironment(): NodeJS.ProcessEnv {
  const bin = texBin();
  const path = bin ? `${bin};${process.env.PATH ?? ""}` : process.env.PATH;
  return { ...process.env, PATH: path };
}

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function run(command: string, args: string[], cwd = root): RunResult {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env: commandEnvironment(), maxBuffer: 64 * 1024 * 1024 });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function runChecked(command: string, args: string[], cwd = root): RunResult {
  const result = run(command, args, cwd);
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed (exit ${result.status}):\n${result.stderr || result.stdout}`);
  return result;
}

function ensureDirectory(path: string): void {
  mkdirSync(path, { recursive: true });
}

// Embedded helper sources are written on every run so the audit can execute
// from a clean build/ directory. They are plain Python 3 + Pillow + Poppler.
const probeSource = [
  "\"\"\"Per-page layout probe for the comprehensive fixture PDFs.",
  "",
  "Invoked by scripts/audit-comprehensive.ts (which also generates this file).",
  "It combines three data sources:",
  "  * pdftocairo -svg : exact visible image rectangles (after clip paths)",
  "  * pdftotext -bbox : text word rectangles",
  "  * pdftoppm PNG    : raster checks (ink coverage, shadow halos)",
  "",
  "Outputs one JSON file with per-page geometry and flags.",
  "\"\"\"",
  "import json",
  "import re",
  "import subprocess",
  "import sys",
  "import tempfile",
  "from pathlib import Path",
  "",
  "from PIL import Image",
  "",
  "WORDS_RE = re.compile(",
  "    r'<word xMin=\"([\\d.\\-]+)\" yMin=\"([\\d.\\-]+)\" xMax=\"([\\d.\\-]+)\" yMax=\"([\\d.\\-]+)\">(.*?)</word>',",
  "    re.S,",
  ")",
  "NUMS_RE = re.compile(r\"-?\\d+(?:\\.\\d+)?\")",
  "MARKER_RE = re.compile(r\"QA\\d{3}\")",
  "MARGIN = 54.0",
  "HEADER_MAX = 50.0",
  "FOOTER_MIN = 45.0",
  "STAT_SECTION_LABELS = (\"特性\", \"反应\", \"传奇动作\")",
  "",
  "",
  "def run(cmd):",
  "    return subprocess.run(cmd, capture_output=True, text=True, encoding=\"utf-8\", errors=\"replace\")",
  "",
  "",
  "def word_boxes(pdf_path):",
  "    result = run([\"pdftotext\", \"-bbox\", str(pdf_path), \"-\"])",
  "    if result.returncode != 0:",
  "        raise RuntimeError(f\"pdftotext failed: {result.stderr}\")",
  "    pages = []",
  "    for page_html in result.stdout.split(\"<page \")[1:]:",
  "        width = float(re.search(r'width=\"([\\d.]+)\"', page_html).group(1))",
  "        height = float(re.search(r'height=\"([\\d.]+)\"', page_html).group(1))",
  "        words = []",
  "        for match in WORDS_RE.finditer(page_html):",
  "            x0, y0, x1, y1 = (float(match.group(i)) for i in range(1, 5))",
  "            text = re.sub(r\"<[^>]+>\", \"\", match.group(5))",
  "            for entity, char in ((\"&amp;\", \"&\"), (\"&lt;\", \"<\"), (\"&gt;\", \">\"), (\"&quot;\", '\"'), (\"&apos;\", \"'\")):",
  "                text = text.replace(entity, char)",
  "            words.append({\"text\": text, \"x0\": x0, \"y0\": y0, \"x1\": x1, \"y1\": y1})",
  "        pages.append({\"width\": width, \"height\": height, \"words\": words})",
  "    return pages",
  "",
  "",
  "def image_rects(pdf_path, page_index):",
  "    \"\"\"Return visible image rectangles for one page (1-based) from pdftocairo SVG.\"\"\"",
  "    with tempfile.TemporaryDirectory() as tmp:",
  "        svg_path = Path(tmp) / \"page.svg\"",
  "        result = run([\"pdftocairo\", \"-svg\", \"-f\", str(page_index), \"-l\", str(page_index), str(pdf_path), str(svg_path)])",
  "        if result.returncode != 0:",
  "            raise RuntimeError(f\"pdftocairo failed: {result.stderr}\")",
  "        text = svg_path.read_text(encoding=\"utf-8\")",
  "    image_sizes = {}",
  "    for match in re.finditer(r'<image id=\"(image\\d+)\" width=\"(\\d+)\" height=\"(\\d+)\"', text):",
  "        image_sizes[match.group(1)] = (float(match.group(2)), float(match.group(3)))",
  "    clips = {}",
  "    for match in re.finditer(r'<clipPath id=\"(clip\\d+)\">(.*?)</clipPath>', text, re.S):",
  "        values = [float(v) for v in NUMS_RE.findall(match.group(2))]",
  "        xs, ys = values[0::2], values[1::2]",
  "        clips[match.group(1)] = (min(xs), min(ys), max(xs), max(ys))",
  "    body_start = text.find('<g id=\"surface1\">')",
  "    body = text[body_start:] if body_start >= 0 else text",
  "    images = []",
  "    stack = []",
  "    for line in body.splitlines():",
  "        stripped = line.strip()",
  "        clip_match = re.search(r'<g clip-path=\"url\\(#(clip\\d+)\\)\"', stripped)",
  "        if clip_match:",
  "            stack.append(clips.get(clip_match.group(1)))",
  "            continue",
  "        if stripped == \"</g>\":",
  "            if stack:",
  "                stack.pop()",
  "            continue",
  "        use_match = re.search(r'<use xlink:href=\"#(image\\d+)\"[^>]*transform=\"matrix\\(([^)]*)\\)\"', stripped)",
  "        if not use_match:",
  "            continue",
  "        source = image_sizes.get(use_match.group(1))",
  "        if not source:",
  "            continue",
  "        values = [float(v) for v in use_match.group(2).split(\",\")]",
  "        a, _, _, d, e, f = values[:6]",
  "        width, height = source",
  "        rect = [e, f, e + a * width, f + d * height]",
  "        clipped = False",
  "        for clip in stack:",
  "            if not clip:",
  "                continue",
  "            before = rect[:]",
  "            rect = [max(rect[0], clip[0]), max(rect[1], clip[1]), min(rect[2], clip[2]), min(rect[3], clip[3])]",
  "            clipped = clipped or rect != before",
  "        if rect[2] <= rect[0] or rect[3] <= rect[1]:",
  "            continue",
  "        images.append({\"rect\": [round(v, 2) for v in rect], \"clipped\": clipped, \"masked\": \"mask=\" in stripped})",
  "    return images",
  "",
  "",
  "def area(rect):",
  "    return max(0.0, rect[2] - rect[0]) * max(0.0, rect[3] - rect[1])",
  "",
  "",
  "def intersect(a, b):",
  "    return (max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3]))",
  "",
  "",
  "def background_color(image):",
  "    \"\"\"Median colour of the four page border strips; paper colour of the theme.\"\"\"",
  "    rgb = image.convert(\"RGB\")",
  "    width, height = rgb.size",
  "    pixels = rgb.load()",
  "    samples = []",
  "    for x in range(0, width, 7):",
  "        samples.extend([pixels[x, 2], pixels[x, height - 3]])",
  "    for y in range(0, height, 7):",
  "        samples.extend([pixels[2, y], pixels[width - 3, y]])",
  "    channels = list(zip(*samples))",
  "    median = tuple(sorted(channel)[len(channel) // 2] for channel in channels)",
  "    return median",
  "",
  "",
  "def differs(color, background, tolerance=10):",
  "    return any(abs(color[i] - background[i]) > tolerance for i in range(3))",
  "",
  "",
  "def ink_ratio(image, background):",
  "    rgb = image.convert(\"RGB\")",
  "    width, height = rgb.size",
  "    pixels = rgb.load()",
  "    step = 2",
  "    total = 0",
  "    ink = 0",
  "    for y in range(0, height, step):",
  "        for x in range(0, width, step):",
  "            total += 1",
  "            if differs(pixels[x, y], background):",
  "                ink += 1",
  "    return round(ink / max(1, total), 4)",
  "",
  "",
  "def shadow_halo(image, rect, scale, background):",
  "    \"\"\"Non-paper bands hugging each image edge; a neutral grey left/top band is the",
  "    tcolorbox boxsep gutter showing the drop-shadow layer (renderer bug).\"\"\"",
  "    px = image.convert(\"RGB\").load()",
  "    width, height = image.size",
  "    x0, y0 = int(round(rect[0] * scale)), int(round(rect[1] * scale))",
  "    x1, y1 = int(round(rect[2] * scale)), int(round(rect[3] * scale))",
  "    cy = min(height - 1, max(0, (y0 + y1) // 2))",
  "    cx = min(width - 1, max(0, (x0 + x1) // 2))",
  "    probe = 40",
  "",
  "    def band(points):",
  "        colors = []",
  "        for x, y in points:",
  "            if x < 0 or y < 0 or x >= width or y >= height:",
  "                continue",
  "            color = px[x, y]",
  "            if not differs(color, background, 4):",
  "                if colors:",
  "                    break",
  "                continue",
  "            colors.append(color)",
  "        return colors",
  "",
  "    left = band([(x, cy) for x in range(x0 - probe, x0)])",
  "    right = band([(x, cy) for x in range(x1 + 1, x1 + probe)])",
  "    top = band([(cx, y) for y in range(y0 - probe, y0)])",
  "    bottom = band([(cx, y) for y in range(y1 + 1, y1 + probe)])",
  "",
  "    def light_neutral(colors):",
  "        \"\"\"The boxsep gutter exposes a light drop-shadow layer: pale grey, or a",
  "        pale blend of the grey shadow and the theme paper colour.\"\"\"",
  "        if not colors:",
  "            return False",
  "        color = colors[0]",
  "        return sum(color) / 3 >= 215 and max(color) - min(color) <= 40",
  "",
  "    def length_pt(colors):",
  "        return round(len(colors) / scale, 2)",
  "",
  "    return {",
  "        \"leftPt\": length_pt(left),",
  "        \"rightPt\": length_pt(right),",
  "        \"topPt\": length_pt(top),",
  "        \"bottomPt\": length_pt(bottom),",
  "        \"leftColor\": left[0] if left else None,",
  "        \"topColor\": top[0] if top else None,",
  "        \"leftLight\": light_neutral(left),",
  "        \"topLight\": light_neutral(top),",
  "    }",
  "",
  "",
  "def main():",
  "    pdf_path = Path(sys.argv[1])",
  "    pages_dir = Path(sys.argv[2])",
  "    out_path = Path(sys.argv[3])",
  "    words_by_page = word_boxes(pdf_path)",
  "    result = {\"pdf\": str(pdf_path), \"pageCount\": len(words_by_page), \"pages\": []}",
  "    for index, page in enumerate(words_by_page, 1):",
  "        png = pages_dir / f\"page-{index:02d}.png\"",
  "        image = Image.open(png) if png.exists() else None",
  "        scale = (image.width / page[\"width\"]) if image is not None else 110 / 72",
  "        background = background_color(image) if image is not None else (255, 255, 255)",
  "        words = page[\"words\"]",
  "        images = image_rects(pdf_path, index)",
  "        flags = []",
  "        info = {",
  "            \"page\": index,",
  "            \"pageSize\": [round(page[\"width\"], 2), round(page[\"height\"], 2)],",
  "            \"nWords\": len(words),",
  "            \"images\": images,",
  "            \"background\": list(background),",
  "            \"inkRatio\": ink_ratio(image, background) if image is not None else None,",
  "            \"markers\": sorted({marker for word in words for marker in MARKER_RE.findall(word[\"text\"])}),",
  "            \"markerPositions\": [",
  "                {\"marker\": marker, \"x0\": round(word[\"x0\"], 1), \"y0\": round(word[\"y0\"], 1), \"x1\": round(word[\"x1\"], 1), \"y1\": round(word[\"y1\"], 1)}",
  "                for word in words",
  "                for marker in MARKER_RE.findall(word[\"text\"])",
  "            ],",
  "            \"contentBBox\": None,",
  "            \"flags\": flags,",
  "        }",
  "        boxes = [(word[\"x0\"], word[\"y0\"], word[\"x1\"], word[\"y1\"]) for word in words] + [tuple(image_info[\"rect\"]) for image_info in images]",
  "        if boxes:",
  "            info[\"contentBBox\"] = {",
  "                \"x0\": round(min(box[0] for box in boxes), 2),",
  "                \"x1\": round(max(box[2] for box in boxes), 2),",
  "                \"top\": round(min(box[1] for box in boxes), 2),",
  "                \"bottom\": round(max(box[3] for box in boxes), 2),",
  "            }",
  "        full_bleed = any(image_info[\"rect\"][0] <= 2 and image_info[\"rect\"][2] >= page[\"width\"] - 2 for image_info in images)",
  "        for image_index, image_info in enumerate(images):",
  "            rect = image_info[\"rect\"]",
  "            halo = shadow_halo(image, rect, scale, background) if image is not None else None",
  "            image_info[\"halo\"] = halo",
  "            if image is not None and halo and halo[\"leftLight\"] and halo[\"topLight\"] and halo[\"leftPt\"] > 1.5 and halo[\"topPt\"] > 1.5:",
  "                flags.append({\"kind\": \"image-shadow-halo\", \"severity\": \"medium\", \"image\": image_index, \"halo\": halo, \"detail\": \"neutral grey band above/left of the image: tcolorbox boxsep gutter exposes the drop-shadow layer\"})",
  "            if rect[0] < -1 or rect[1] < -1 or rect[2] > page[\"width\"] + 1 or rect[3] > page[\"height\"] + 1:",
  "                flags.append({\"kind\": \"image-outside-page\", \"severity\": \"high\", \"image\": image_index, \"rect\": rect})",
  "            elif not full_bleed and (rect[0] < MARGIN - 2 or rect[1] < MARGIN - 2 or rect[2] > page[\"width\"] - MARGIN + 2 or rect[3] > page[\"height\"] - MARGIN + 2):",
  "                flags.append({\"kind\": \"image-outside-printable-margin\", \"severity\": \"low\", \"image\": image_index, \"rect\": rect})",
  "        for i in range(len(images)):",
  "            for j in range(i + 1, len(images)):",
  "                shared = area(intersect(images[i][\"rect\"], images[j][\"rect\"]))",
  "                if shared > 1:",
  "                    flags.append({\"kind\": \"image-image-overlap\", \"severity\": \"critical\", \"a\": i, \"b\": j, \"area\": round(shared, 1)})",
  "        for image_index, image_info in enumerate(images):",
  "            hits = []",
  "            for word in words:",
  "                word_rect = (word[\"x0\"], word[\"y0\"], word[\"x1\"], word[\"y1\"])",
  "                shared = area(intersect(word_rect, tuple(image_info[\"rect\"])))",
  "                if shared <= 0:",
  "                    continue",
  "                ratio = shared / max(1.0, area(word_rect))",
  "                if ratio > 0.25:",
  "                    hits.append({\"text\": word[\"text\"], \"ratio\": round(ratio, 2)})",
  "            if hits:",
  "                flags.append({\"kind\": \"image-text-overlap\", \"severity\": \"critical\", \"image\": image_index, \"words\": hits})",
  "        body_words = [word for word in words if word[\"y1\"] > HEADER_MAX and word[\"y0\"] < page[\"height\"] - FOOTER_MIN]",
  "        # Stat-block section labels are theme-rendered; a label left at a column",
  "        # tail separates the heading from every action it introduces.",
  "        for label in STAT_SECTION_LABELS:",
  "            for word in words:",
  "                if word[\"text\"] != label:",
  "                    continue",
  "                side = \"left\" if word[\"x1\"] < page[\"width\"] / 2 else \"right\"",
  "                same_column = [other for other in words if (other[\"x1\"] < page[\"width\"] / 2) == (side == \"left\") and other[\"y0\"] > word[\"y1\"] + 2]",
  "                gap = (min((other[\"y0\"] for other in same_column), default=None))",
  "                if gap is None or gap - word[\"y1\"] > 40:",
  "                    flags.append({\"kind\": \"orphan-subheading\", \"severity\": \"medium\", \"label\": label, \"side\": side, \"y1\": round(word[\"y1\"], 1), \"gapToNext\": None if gap is None else round(gap - word[\"y1\"], 1)})",
  "        outside = [word for word in body_words if word[\"x0\"] < MARGIN - 8 or word[\"x1\"] > page[\"width\"] - MARGIN + 8 or word[\"y1\"] > page[\"height\"] - MARGIN + 8]",
  "        if outside:",
  "            flags.append({",
  "                \"kind\": \"text-outside-margin\", \"severity\": \"low\", \"count\": len(outside),",
  "                \"sample\": [{\"text\": word[\"text\"], \"x1\": round(word[\"x1\"], 1), \"y1\": round(word[\"y1\"], 1)} for word in outside[:6]],",
  "            })",
  "        if not words and not images:",
  "            flags.append({\"kind\": \"blank-page\", \"severity\": \"high\"})",
  "        elif len(body_words) <= 3 and not images:",
  "            flags.append({\"kind\": \"near-blank-page\", \"severity\": \"medium\", \"bodyWords\": len(body_words)})",
  "        if image is not None and images and len(body_words) <= 8:",
  "            flags.append({\"kind\": \"image-only-page\", \"severity\": \"medium\", \"nImages\": len(images), \"bodyWords\": len(body_words)})",
  "        if image is not None and info[\"inkRatio\"] is not None and not images and info[\"inkRatio\"] < 0.02 and len(body_words) > 3:",
  "            flags.append({\"kind\": \"sparse-page\", \"severity\": \"low\", \"inkRatio\": info[\"inkRatio\"]})",
  "        result[\"pages\"].append(info)",
  "    out_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding=\"utf-8\")",
  "    flagged = [page for page in result[\"pages\"] if page[\"flags\"]]",
  "    print(f\"probe: {pdf_path.name} -> {len(result['pages'])} pages, {len(flagged)} flagged -> {out_path}\")",
  "",
  "",
  "if __name__ == \"__main__\":",
  "    main()",
].join("\n");

const sheetsSource = [
  "\"\"\"Contact sheets and annotated evidence for the comprehensive PDF audit.",
  "",
  "Invoked by scripts/audit-comprehensive.ts. Reads the probe JSON produced by",
  "probe_pdf.py plus the rendered page PNGs and writes:",
  "  * readable 6-pages-per-sheet contact sheets",
  "  * one annotated PNG per flagged page (image rectangles + flag labels)",
  "  * magnified crops of the shadow-halo corner for image-shadow-halo flags",
  "\"\"\"",
  "import json",
  "import sys",
  "from pathlib import Path",
  "",
  "from PIL import Image, ImageDraw",
  "",
  "SHEET_COLUMNS = 2",
  "SHEET_ROWS = 3",
  "THUMB_WIDTH = 430",
  "",
  "",
  "def sheets(pages, out_dir):",
  "    out_dir.mkdir(parents=True, exist_ok=True)",
  "    per_sheet = SHEET_COLUMNS * SHEET_ROWS",
  "    written = []",
  "    for start in range(0, len(pages), per_sheet):",
  "        batch = pages[start:start + per_sheet]",
  "        thumbs = []",
  "        for path in batch:",
  "            image = Image.open(path).convert(\"RGB\")",
  "            height = round(image.height * THUMB_WIDTH / image.width)",
  "            image = image.resize((THUMB_WIDTH, height), Image.LANCZOS)",
  "            cell = Image.new(\"RGB\", (THUMB_WIDTH + 16, height + 34), \"white\")",
  "            cell.paste(image, (8, 8))",
  "            ImageDraw.Draw(cell).text((10, height + 12), path.stem, fill=\"black\")",
  "            thumbs.append(cell)",
  "        cell_height = max(thumb.height for thumb in thumbs)",
  "        sheet = Image.new(\"RGB\", (SHEET_COLUMNS * (THUMB_WIDTH + 16), SHEET_ROWS * cell_height), \"#cccccc\")",
  "        for index, thumb in enumerate(thumbs):",
  "            sheet.paste(thumb, ((index % SHEET_COLUMNS) * (THUMB_WIDTH + 16), (index // SHEET_COLUMNS) * cell_height))",
  "        name = out_dir / f\"sheet-{start // per_sheet + 1:02d}-{batch[0].stem[5:]}-{batch[-1].stem[5:]}.png\"",
  "        sheet.save(name)",
  "        written.append(str(name))",
  "    return written",
  "",
  "",
  "def annotated(page_info, png, out_dir, stem):",
  "    image = Image.open(png).convert(\"RGB\")",
  "    draw = ImageDraw.Draw(image)",
  "    scale = image.width / page_info[\"pageSize\"][0]",
  "    for index, image_info in enumerate(page_info[\"images\"]):",
  "        rect = image_info[\"rect\"]",
  "        box = [int(rect[0] * scale), int(rect[1] * scale), int(rect[2] * scale), int(rect[3] * scale)]",
  "        halo = image_info.get(\"halo\") or {}",
  "        color = (200, 40, 40)",
  "        draw.rectangle(box, outline=color, width=3)",
  "        draw.text((box[0] + 6, box[1] + 4), f\"image{index}\", fill=color)",
  "        if halo and (halo.get(\"leftPt\", 0) > 1.5 and (halo.get(\"leftLight\") or halo.get(\"leftNeutral\"))):",
  "            pristine = Image.open(png).convert(\"RGB\")",
  "            corner = pristine.crop((max(0, box[0] - int(20 * scale)), max(0, box[1] - int(20 * scale)), box[0] + int(40 * scale), box[1] + int(40 * scale)))",
  "            corner = corner.resize((corner.width * 4, corner.height * 4), Image.NEAREST)",
  "            corner.save(out_dir / f\"{stem}-image{index}-halo.png\")",
  "    labels = [flag[\"kind\"] for flag in page_info[\"flags\"]]",
  "    label = \" | \".join(labels)",
  "    draw.rectangle([0, 0, image.width, 22], fill=(255, 255, 255))",
  "    draw.text((8, 5), f\"page {page_info['page']}: {label}\", fill=(30, 30, 30))",
  "    name = out_dir / f\"{stem}-p{page_info['page']:02d}-annotated.png\"",
  "    image.save(name)",
  "    return str(name)",
  "",
  "",
  "def main():",
  "    probe_path = Path(sys.argv[1])",
  "    pages_dir = Path(sys.argv[2])",
  "    sheets_dir = Path(sys.argv[3])",
  "    evidence_dir = Path(sys.argv[4])",
  "    stem = sys.argv[5] if len(sys.argv) > 5 else \"comprehensive\"",
  "    data = json.loads(probe_path.read_text(encoding=\"utf-8\"))",
  "    pages = sorted(pages_dir.glob(\"page-*.png\"))",
  "    evidence_dir.mkdir(parents=True, exist_ok=True)",
  "    sheet_paths = sheets(pages, sheets_dir)",
  "    extra_pages = {int(value) for value in sys.argv[6].split(\",\") if value.strip()} if len(sys.argv) > 6 and sys.argv[6].strip() else set()",
  "    evidence = []",
  "    by_page = {page_info[\"page\"]: page_info for page_info in data[\"pages\"]}",
  "    for page_number in sorted({page_info[\"page\"] for page_info in data[\"pages\"] if page_info[\"flags\"]} | extra_pages):",
  "        page_info = by_page[page_number]",
  "        png = pages_dir / f\"page-{page_number:02d}.png\"",
  "        evidence.append(annotated(page_info, png, evidence_dir, stem))",
  "    print(json.dumps({\"sheets\": sheet_paths, \"evidence\": evidence}, ensure_ascii=False))",
  "",
  "",
  "if __name__ == \"__main__\":",
  "    main()",
].join("\n");


function writeTools(): void {
  const toolsDir = resolve(outRoot, "tools");
  ensureDirectory(toolsDir);
  writeFileSync(resolve(toolsDir, "probe_pdf.py"), probeSource, "utf8");
  writeFileSync(resolve(toolsDir, "evidence_sheets.py"), sheetsSource, "utf8");
}

function parseArguments(): { only?: string; rebuild: boolean; repro: boolean; buildRoot?: string; output?: string } {
  const value = (prefix: string): string | undefined => process.argv.find((argument) => argument.startsWith(prefix))?.split("=", 2)[1];
  return {
    only: value("--variant="),
    rebuild: process.argv.includes("--rebuild"),
    repro: !process.argv.includes("--no-repro"),
    buildRoot: value("--build-root="),
    output: value("--output="),
  };
}

function rebuildVariant(variant: Variant): void {
  console.log(`[rebuild] ${variant.slug}: ${variant.compileArgs.join(" ")}`);
  const result = spawnSync(process.execPath, ["node_modules/vite-node/vite-node.mjs", "scripts/compile-comprehensive-test-project.ts", ...variant.compileArgs], {
    cwd: root,
    stdio: "inherit",
    env: commandEnvironment(),
  });
  if (result.status !== 0) throw new Error(`rebuild failed for ${variant.slug}`);
}

function renderPages(pdfPath: string, pagesDir: string): void {
  rmSync(pagesDir, { recursive: true, force: true });
  ensureDirectory(pagesDir);
  runChecked("pdftoppm", ["-png", "-r", "110", pdfPath, resolve(pagesDir, "page")]);
}

function probePages(pdfPath: string, pagesDir: string, probePath: string): ProbePdf {
  runChecked("python", [resolve(outRoot, "tools/probe_pdf.py"), pdfPath, pagesDir, probePath]);
  return JSON.parse(readFileSync(probePath, "utf8")) as ProbePdf;
}

function buildSheets(slug: string, probePath: string, pagesDir: string, findingPages: number[]): { sheets: string[]; evidence: string[] } {
  const sheetsDir = resolve(outRoot, slug, "sheets");
  const evidenceDir = resolve(outRoot, slug, "evidence");
  ensureDirectory(sheetsDir);
  ensureDirectory(evidenceDir);
  const extraPages = [...new Set(findingPages)].sort((left, right) => left - right).join(",");
  const result = runChecked("python", [resolve(outRoot, "tools/evidence_sheets.py"), probePath, pagesDir, sheetsDir, evidenceDir, slug, extraPages]);
  return JSON.parse(result.stdout.trim()) as { sheets: string[]; evidence: string[] };
}

function describeBlock(block: BlockLike): string {
  switch (block.type) {
    case "heading":
      return `H${String(block.level)}`;
    case "image": {
      const position = String(block.positionMode ?? "flow");
      const placement = String(block.placement ?? "here");
      return `layout=${String(block.layout)} position=${position} placement=${placement} edge=${String(block.edgeStyle)} fit=${String(block.fit)}`;
    }
    case "table":
      return `rows=${(block.rows as unknown[] | undefined)?.length ?? 0} span=${String(block.span)}`;
    case "statBlock":
      return `span=${String(block.span)} actions=${(block.actions as unknown[] | undefined)?.length ?? 0}`;
    case "callout":
      return `variant=${String(block.variant)} span=${String(block.span)} placement=${String(block.placement)}`;
    case "list":
      return `items=${(block.items as unknown[] | undefined)?.length ?? 0}`;
    default:
      return block.type;
  }
}

function indexBlocks(project: ProjectLike): BlockMeta[] {
  const entries: BlockMeta[] = [];
  let sequence = 0;
  for (const chapter of project.chapters) {
    for (const block of chapter.blocks) {
      sequence += 1;
      entries.push({
        marker: `QA${String(sequence).padStart(3, "0")}`,
        chapterId: chapter.id,
        chapterTitle: chapter.title ?? chapter.id,
        blockId: block.id,
        type: block.type,
        detail: describeBlock(block),
      });
    }
  }
  return entries;
}

function percent(part: number, total: number): number {
  return total <= 0 ? 0 : Math.round((part / total) * 1000) / 10;
}

function findTocPages(probe: ProbePdf): Set<number> {
  const pages = new Set<number>();
  for (const page of probe.pages) {
    if (page.markers.length >= 8 && page.nWords > 300 && page.images.length === 0) pages.add(page.page);
  }
  return pages;
}

function analyzeVariant(variant: Variant, project: ProjectLike, sourceRoot: string): Record<string, unknown> {
  const variantDir = resolve(outRoot, variant.slug);
  const pdfPath = resolve(sourceRoot, variant.buildDir, "main.pdf");
  const pagesDir = resolve(variantDir, "pages");
  const probePath = resolve(variantDir, "probe.json");
  const auditPath = resolve(variantDir, "audit.json");
  ensureDirectory(variantDir);

  renderPages(pdfPath, pagesDir);
  const probe = probePages(pdfPath, pagesDir, probePath);

  const blocks = indexBlocks(project);
  const blockByMarker = new Map(blocks.map((block) => [block.marker, block]));
  const tocPages = findTocPages(probe);
  const pageByMarker = new Map<string, number[]>();
  for (const page of probe.pages) {
    for (const marker of page.markers) {
      if (tocPages.has(page.page)) continue;
      const list = pageByMarker.get(marker) ?? [];
      if (!list.includes(page.page)) list.push(page.page);
      pageByMarker.set(marker, list.sort((a, b) => a - b));
    }
  }
  const findings: Finding[] = [];
  const continuationBlocks: { marker: string; blockId: string; type: string; pages: number[] }[] = [];

  for (const page of probe.pages) {
    const pageBlocks = page.markers.map((marker) => blockByMarker.get(marker)).filter((block): block is BlockMeta => Boolean(block));
    const imageBlocks = pageBlocks.filter((block) => block.type === "image");
    page.images.forEach((image, index) => {
      const block = tocPages.has(page.page) ? undefined : imageBlocks[index];
      if (block) image.blockId = block.blockId;
    });
  }

  for (const page of probe.pages) {
    if (tocPages.has(page.page)) continue;
    const pageBlocks = page.markers.map((marker) => blockByMarker.get(marker)).filter((block): block is BlockMeta => Boolean(block));
    const blockIds = pageBlocks.map((block) => block.blockId);
    for (const flag of page.flags) {
      const detail = describeFlag(flag);
      findings.push({ page: page.page, severity: flag.severity, kind: flag.kind, detail, blocks: blockIds });
    }
    // A heading that ends near the bottom of a column starts a column with no
    // body line after it; report the marker position so the Lead can re-check.
    for (const position of page.markerPositions) {
      const block = blockByMarker.get(position.marker);
      if (!block || block.type !== "heading") continue;
      const bottomMargin = page.pageSize[1] - 54;
      if (position.y1 > bottomMargin - 40) {
        findings.push({ page: page.page, severity: "medium", kind: "heading-near-column-bottom", detail: `${block.marker} ${block.blockId} baseline y=${position.y1.toFixed(1)}pt (column bottom ${bottomMargin.toFixed(1)}pt)`, blocks: [block.blockId] });
      }
    }
  }

  // Multicols balances the final page of a chapter. A heading can end up at the
  // top of the left column with its body at the top of the right column: both
  // blocks start at nearly the same height in different columns.
  const blockIndex = new Map(blocks.map((block, index) => [block.marker, index]));
  const positionOf = new Map<string, { page: number; x0: number; y0: number; x1: number; y1: number }>();
  for (const page of probe.pages) {
    if (tocPages.has(page.page)) continue;
    for (const position of page.markerPositions) {
      if (!positionOf.has(position.marker)) positionOf.set(position.marker, { page: page.page, ...position });
    }
  }
  for (const block of blocks) {
    if (block.type !== "heading") continue;
    const index = blockIndex.get(block.marker) ?? -1;
    const next = index >= 0 ? blocks[index + 1] : undefined;
    if (!next) continue;
    const heading = positionOf.get(block.marker);
    const body = positionOf.get(next.marker);
    if (!heading || !body || heading.page !== body.page) continue;
    const page = probe.pages[heading.page - 1];
    const half = page.pageSize[0] / 2;
    const headingLeft = heading.x1 <= half;
    const bodyRight = body.x0 >= half;
    const bodyLeft = body.x1 <= half;
    const headingRight = heading.x0 >= half;
    const otherColumn = (headingLeft && bodyRight) || (headingRight && bodyLeft);
    if (otherColumn && Math.abs(heading.y0 - body.y0) < 60) {
      findings.push({
        page: heading.page,
        severity: "medium",
        kind: "heading-body-column-split",
        detail: `${block.marker} ${block.blockId} sits at the tail of one column while ${next.marker} ${next.blockId} starts at the top of the other column (heading separated from its body; multicols balancing or column break)`,
        blocks: [block.blockId, next.blockId],
      });
    }
  }

  for (const marker of pageByMarker.keys()) {
    const pages = pageByMarker.get(marker) ?? [];
    const block = blockByMarker.get(marker);
    if (!block || pages.length < 2) continue;
    if (block.type === "table" || block.type === "statBlock") continuationBlocks.push({ marker, blockId: block.blockId, type: block.type, pages });
  }

  findings.sort((left, right) => left.page - right.page || severityRank[left.severity] - severityRank[right.severity]);
  const { sheets, evidence } = buildSheets(variant.slug, probePath, pagesDir, findings.map((finding) => finding.page));

  const pageRows = probe.pages.map((page) => {
    const contentBottom = page.contentBBox?.bottom ?? 0;
    const bottomMargin = page.pageSize[1] - 54;
    return {
      page: page.page,
      words: page.nWords,
      inkPercent: page.inkRatio === null ? null : Math.round(page.inkRatio * 1000) / 10,
      imageCount: page.images.length,
      images: page.images.map((image) => ({ rect: image.rect, clipped: image.clipped, blockId: image.blockId ?? null, halo: image.halo ?? null })),
      bottomWhitespacePt: Math.max(0, Math.round((bottomMargin - contentBottom) * 10) / 10),
      blocks: page.markers,
      blockIds: page.markers.map((marker) => blockByMarker.get(marker)?.blockId ?? marker),
      isToc: tocPages.has(page.page),
      flags: page.flags.map((flag) => ({ kind: flag.kind, severity: flag.severity, detail: describeFlag(flag) })),
    };
  });

  const counts = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  const pagesWithFindings = new Set(findings.map((finding) => finding.page)).size;

  const audit = {
    generatedAt: new Date().toISOString(),
    variant: { slug: variant.slug, label: variant.label, pdf: pdfPath, buildDir: variant.buildDir },
    project: { id: project.id, title: project.title, settings: project.settings, chapters: project.chapters.length, blocks: blocks.length },
    pageCount: probe.pageCount,
    pagesWithFindings,
    pagesWithFindingsPercent: percent(pagesWithFindings, probe.pageCount),
    counts,
    findings,
    continuationBlocks,
    tocPages: [...tocPages].sort((a, b) => a - b),
    sheets,
    evidence,
    pages: pageRows,
  };
  writeFileSync(auditPath, JSON.stringify(audit, null, 2), "utf8");
  console.log(`[audit] ${variant.slug}: ${probe.pageCount} pages, ${findings.length} findings on ${pagesWithFindings} pages -> ${auditPath}`);
  return audit;
}

function describeFlag(flag: ProbeFlag): string {
  switch (flag.kind) {
    case "image-shadow-halo": {
      const halo = flag.halo as ProbeImage["halo"];
      return `image ${String(flag.image)}: light shadow band above/left of the image (left=${halo?.leftPt}pt top=${halo?.topPt}pt right=${halo?.rightPt}pt bottom=${halo?.bottomPt}pt)`;
    }
    case "image-image-overlap":
      return `image ${String(flag.a)} and ${String(flag.b)} intersect by ${String(flag.area)}pt²`;
    case "image-text-overlap": {
      const words = (flag.words as { text: string }[] | undefined) ?? [];
      return `image ${String(flag.image)} covers ${words.length} text word(s): ${words.slice(0, 4).map((word) => word.text).join(" / ")}`;
    }
    case "image-outside-page":
      return `image ${String(flag.image)} rect ${JSON.stringify(flag.rect)} exceeds the page`;
    case "image-outside-printable-margin":
      return `image ${String(flag.image)} rect ${JSON.stringify(flag.rect)} crosses the 54pt printable margin`;
    case "text-outside-margin": {
      const sample = (flag.sample as { text: string; x1: number; y1: number }[] | undefined) ?? [];
      return `${String(flag.count)} word(s) cross the 54pt margin: ${sample.map((word) => `${word.text}@(${word.x1},${word.y1})`).join(" / ")}`;
    }
    case "orphan-subheading":
      return `stat section label "${String(flag.label)}" at the ${String(flag.side)} column tail (y=${String(flag.y1)}, gapToNext=${String(flag.gapToNext)})`;
    case "image-only-page":
      return `${String(flag.nImages)} image(s) and only ${String(flag.bodyWords)} body word(s) on the page`;
    case "sparse-page":
      return `ink coverage ${String(flag.inkRatio)} with few body words`;
    case "blank-page":
      return "no text and no image";
    default:
      return JSON.stringify(flag);
  }
}

function writeSummary(audits: Record<string, unknown>[]): void {
  const summary = {
    generatedAt: new Date().toISOString(),
    variants: audits.map((audit) => {
      const variant = audit.variant as { slug: string; label: string; pdf: string };
      return {
        slug: variant.slug,
        label: variant.label,
        pdf: variant.pdf,
        pageCount: audit.pageCount,
        pagesWithFindings: audit.pagesWithFindings,
        counts: audit.counts,
        findings: (audit.findings as Finding[]).map((finding) => ({ page: finding.page, severity: finding.severity, kind: finding.kind, detail: finding.detail })),
      };
    }),
  };
  writeFileSync(resolve(outRoot, "audit-summary.json"), JSON.stringify(summary, null, 2), "utf8");
  for (const variant of summary.variants) {
    console.log(`\n== ${variant.slug} (${variant.label}) ${variant.pageCount} pages, findings=${variant.findings.length}, pagesWithFindings=${variant.pagesWithFindings}`);
    for (const finding of variant.findings) console.log(`  p${String(finding.page).padStart(2, "0")} [${finding.severity}] ${finding.kind}: ${finding.detail}`);
  }
}

function writeFileIfChanged(path: string, content: string): void {
  if (existsSync(path) && readFileSync(path, "utf8") === content) return;
  writeFileSync(path, content, "utf8");
}

function generateRepros(sourceRoot: string): void {
  const reproDir = resolve(outRoot, "repro");
  ensureDirectory(reproDir);
  const stormDir = resolve(sourceRoot, variants[0].buildDir);
  for (const file of ["dnd-module.sty"]) {
    const source = resolve(stormDir, file);
    if (existsSync(source)) cpSync(source, resolve(reproDir, file));
  }
  // The fixture keeps the generated image assets below assets/; the repro
  // documents include square.png from there.
  const imageSource = resolve(stormDir, "assets", "square.png");
  if (existsSync(imageSource)) cpSync(imageSource, resolve(reproDir, "square.png"));
  const fontsSource = resolve(stormDir, "fonts");
  if (existsSync(fontsSource)) cpSync(fontsSource, resolve(reproDir, "fonts"), { recursive: true });

  const shadowTex = `% Minimal repro: renderer.ts renderImage() wraps "edgeStyle: shadow" images in
% tcolorbox without boxsep=0pt. tcolorbox's default boxsep is 1mm, so the shadow
% layers show through the unpainted 1mm gutter on all four sides of the image.
% A = current renderer output, B = same box with boxsep=0pt (expected fix).
\\documentclass[10pt,a4paper]{ctexart}
\\usepackage[a4paper,left=54pt,right=54pt,top=54pt,bottom=54pt]{geometry}
\\usepackage{dnd-module}
\\begin{document}
\\DNDBodySetup
\\section*{A: current renderer output (no boxsep=0pt)}

\\par\\noindent\\begin{minipage}[t]{0.98\\textwidth}\\setlength{\\parindent}{0pt}\\centering\\noindent\\begin{tcolorbox}[enhanced,frame hidden,boxrule=0pt,drop shadow southeast={black!20!white},left=0pt,right=0pt,top=0pt,bottom=0pt]\\begin{tikzpicture}\\pgfmathsetlengthmacro{\\dndimagewidth}{\\linewidth}\\pgfmathsetlengthmacro{\\dndimageheight}{88.00mm}\\path[use as bounding box,clip] (0,0) rectangle (\\dndimagewidth,\\dndimageheight);\\node[inner sep=0pt] at (0.5*\\dndimagewidth,0.5*\\dndimageheight) {\\adjustbox{min size={\\dndimagewidth}{\\dndimageheight}}{\\includegraphics[width=\\dndimagewidth]{square.png}}};\\end{tikzpicture}\\end{tcolorbox}\\par\\noindent\\small\\textit{caption A}\\end{minipage}

\\clearpage
\\section*{B: same box with boxsep=0pt}

\\par\\noindent\\begin{minipage}[t]{0.98\\textwidth}\\setlength{\\parindent}{0pt}\\centering\\noindent\\begin{tcolorbox}[enhanced,frame hidden,boxrule=0pt,boxsep=0pt,drop shadow southeast={black!20!white},left=0pt,right=0pt,top=0pt,bottom=0pt]\\begin{tikzpicture}\\pgfmathsetlengthmacro{\\dndimagewidth}{\\linewidth}\\pgfmathsetlengthmacro{\\dndimageheight}{88.00mm}\\path[use as bounding box,clip] (0,0) rectangle (\\dndimagewidth,\\dndimageheight);\\node[inner sep=0pt] at (0.5*\\dndimagewidth,0.5*\\dndimageheight) {\\adjustbox{min size={\\dndimagewidth}{\\dndimageheight}}{\\includegraphics[width=\\dndimagewidth]{square.png}}};\\end{tikzpicture}\\end{tcolorbox}\\par\\noindent\\small\\textit{caption B}\\end{minipage}
\\end{document}
`;
  writeFileIfChanged(resolve(reproDir, "shadow-boxsep.tex"), shadowTex);

  const overlayTex = `% Minimal repro: a textpos absolute textblock reserves no space and paints
% over the normal flow, so page text at the same page coordinates is covered.
\\documentclass[a4paper]{article}
\\usepackage[a4paper,left=54pt,right=54pt,top=54pt,bottom=54pt]{geometry}
\\usepackage[absolute,overlay]{textpos}
\\textblockorigin{0pt}{0pt}
\\usepackage{graphicx}
\\setlength{\\parindent}{0pt}
\\begin{document}
${Array.from({ length: 60 }, (_, index) => `\\noindent\\rule{\\textwidth}{0.4pt} Line ${index + 1}: flow text that must stay readable under normal layout.\\par`).join("\n")}
\\begin{textblock*}{70mm}(116mm,120mm)\\includegraphics[width=70mm,height=45mm]{square.png}\\end{textblock*}
\\end{document}
`;
  writeFileIfChanged(resolve(reproDir, "absolute-overlap.tex"), overlayTex);

  for (const name of ["shadow-boxsep", "absolute-overlap"]) {
    const texPath = resolve(reproDir, `${name}.tex`);
    const result = run("latexmk", ["-g", "-xelatex", "-interaction=nonstopmode", "-halt-on-error", `${name}.tex`], reproDir);
    if (result.status !== 0) {
      console.warn(`[repro] ${name}: compile failed; inspect ${reproDir}`);
      continue;
    }
    run("pdftoppm", ["-png", "-r", "150", `${name}.pdf`, name], reproDir);
    console.log(`[repro] ${name}: ${resolve(reproDir, `${name}.pdf`)}`);
  }
}

function main(): void {
  const options = parseArguments();
  if (!texBin()) throw new Error(`Poppler/TeX tools not found; add a TeX Live bin directory to PATH (tried ${texBinCandidates.join(", ")})`);
  const sourceRoot = options.buildRoot ? resolve(root, options.buildRoot) : root;
  if (options.output) outRoot = resolve(root, options.output);
  ensureDirectory(outRoot);
  writeTools();
  const audits: Record<string, unknown>[] = [];
  for (const variant of variants) {
    if (options.only && options.only !== variant.slug) continue;
    if (options.rebuild) rebuildVariant(variant);
    const pdfPath = resolve(sourceRoot, variant.buildDir, "main.pdf");
    if (!existsSync(pdfPath)) throw new Error(`missing ${pdfPath}; run with --rebuild or compile the fixture first`);
    const projectPath = resolve(sourceRoot, variant.buildDir, "project.json");
    if (!existsSync(projectPath)) throw new Error(`missing ${projectPath}; the audit needs the generated project JSON for marker mapping`);
    const project = JSON.parse(readFileSync(projectPath, "utf8")) as ProjectLike;
    audits.push(analyzeVariant(variant, project, sourceRoot));
  }
  if (audits.length === 0) throw new Error(`no variant matched --variant=${options.only ?? ""}`);
  writeSummary(audits);
  if (options.repro) {
    if (!existsSync(join(texBin() ?? "", "latexmk.exe"))) console.warn("[repro] latexmk not found; skipping minimal repros");
    else generateRepros(sourceRoot);
  }
}

main();
