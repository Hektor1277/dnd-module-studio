"""Measure the heading hierarchy (H0-H4) of a module PDF.

Default target is the private reference PDF, a 58-page A4 Chinese translation of
*Dragons of Stormwrack Isle*. Its five heading levels are, from the top:

    H0  module title      起始套组：风骸岛之龙 / Dragons of Stormwrack Isle
    H1  chapter           第一章：巨龙休息处 / Dragon's Rest
    H2  section           开始 / Getting started
    H3  subsection        船骸特点 / Shipwreck Features        (long gold rule)
    H4  paragraph (run-in) C1. 主甲板 / Main Deck

For every level the script records the Chinese/English font families, the true
type sizes (read from the content streams, where the producer writes ``Tf size``
times a uniform ``0.05`` text matrix), colours, left indent, the vertical ink gaps
to the previous/next text line and, for H3, the rule geometry (x span, thickness,
colour, gap below the text).

Outputs:
    build/heading-measure/summary.json   machine-readable measurements
    build/heading-measure/pages/*.png    cached 300 dpi page renders
    stdout                               human-readable report

Run from the repository root (needs TeX Live's pdftoppm/pdftohtml/pdftotext):

    python scripts/measure-reference-headings.py
    python scripts/measure-reference-headings.py --pdf build/heading-sample/main.pdf
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import zlib
from collections import Counter, defaultdict
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
REF = Path(__file__).resolve().parents[1] / "examples/stormwreck-replica/private/reference.pdf"
OUT = ROOT / "build" / "heading-measure"
PAGES = OUT / "pages"

WINE = "#80122f"


def is_wine(color: str) -> bool:
    """Compare the wine heading ink colour with a small tolerance.

    xdvipdfmx (the theme output) rounds #80122F to #80122E, while the reference
    producer keeps #80122F, so an exact string compare would drop every heading
    of one of the two PDFs.
    """
    try:
        rgb = tuple(int(color[i:i + 2], 16) for i in (1, 3, 5))
    except ValueError:
        return False
    target = tuple(int(WINE[i:i + 2], 16) for i in (1, 3, 5))
    return all(abs(a - b) <= 2 for a, b in zip(rgb, target))
GOLD = "#b79c61"
DPI = 300
SCALE = DPI / 72.0
COLUMNS = {"left": (54.0, 54.0 + 233.0), "right": (308.0, 308.0 + 233.0)}
FULL_WIDTH = (54.0, 54.0 + 487.0)
TEXT_WIDTH = 487.0

TEXT = re.compile(r'<text top="([-\d.]+)" left="([-\d.]+)" width="([-\d.]+)" height="([-\d.]+)" font="(\d+)">(.*?)</text>')
FONT = re.compile(r'<fontspec id="(\d+)" size="(\d+)" family="([^"]+)" color="([^"]+)"')
TAG = re.compile(r"<[^>]+>")
FAMILY = {
    "SimHei": "SimHei",
    "Candara-Light": "Candara Light",
    "Candara-Bold": "Candara Bold",
    "TimesNewRomanPS": "Times New Roman",
    "TimesNewRomanPS-BoldMT": "Times New Roman Bold",
    "DengXian": "DengXian",
}

# pdftohtml reports integer font sizes at 1.5x zoom, so the same type scale can
# arrive as 20.0/16.0/12.0/9.33 (reference producer) or 20.0/16.0/12.0/8.67
# (XeTeX output: a 9pt font rounds down). Classify by size band, not exact value.
def level_for_size(size: float) -> str | None:
    if 19.5 <= size <= 20.5:
        return "H0H1"
    if 15.5 <= size <= 16.2:
        return "H2"
    if 11.5 <= size <= 12.4:
        return "H3"
    if 8.5 <= size <= 9.5:
        return "H4"
    return None


def run(cmd: list[str]) -> str:
    return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace").stdout


def page_words(pdf: Path, page: int) -> list[dict]:
    xml = run(["pdftohtml", "-xml", "-f", str(page), "-l", str(page), "-stdout", str(pdf)])
    fonts = {
        fid: {"size": int(size) / 1.5, "family": f.split("+")[-1], "color": color}
        for fid, size, f, color in FONT.findall(xml)
    }
    words = []
    for top, left, width, height, fid, content in TEXT.findall(xml):
        font = fonts.get(fid, {"size": 0.0, "family": "", "color": ""})
        words.append(
            {
                "page": page,
                "top": float(top) / 1.5,
                "left": float(left) / 1.5,
                "width": float(width) / 1.5,
                "height": float(height) / 1.5,
                "size": round(font["size"], 2),
                "family": font["family"],
                "color": font["color"].lower(),
                "text": TAG.sub("", content),
            }
        )
    return words


def line_clusters(words: list[dict]) -> list[dict]:
    """Group words into visual lines. The producer mixes fonts whose reported
    boxes have different tops but the same baseline, so cluster on the bottom
    edge and allow a small horizontal gap between Chinese and Latin runs."""
    lines: list[dict] = []
    for w in sorted(words, key=lambda w: (w["top"] + w["height"], w["left"])):
        bottom = w["top"] + w["height"]
        line = next(
            (
                l
                for l in lines
                if abs(l["bottom"] - bottom) <= 6.0
                and not (w["left"] > l["right"] + 15 or w["left"] + w["width"] < l["left"] - 15)
            ),
            None,
        )
        if line is None:
            lines.append({"page": w["page"], "top": w["top"], "bottom": bottom, "left": w["left"], "right": w["left"] + w["width"], "spans": [w]})
        else:
            line["top"] = min(line["top"], w["top"])
            line["bottom"] = max(line["bottom"], bottom)
            line["left"] = min(line["left"], w["left"])
            line["right"] = max(line["right"], w["left"] + w["width"])
            line["spans"].append(w)
    return sorted(lines, key=lambda l: (l["page"], l["top"], l["left"]))


def classify(line: dict, pdf: Path) -> str | None:
    """Return the heading level of a line, or None if it is not a heading."""
    heading_spans = [s for s in line["spans"] if is_wine(s["color"]) and s["family"] in FAMILY]
    if not heading_spans:
        return None
    biggest = max(heading_spans, key=lambda s: s["size"])
    level = level_for_size(biggest["size"])
    if level is None:
        return None
    if level == "H0H1":
        text = " ".join(s["text"] for s in line["spans"])
        if line["page"] == 1 and "起始套组" in text:
            return "H0"
        if line["right"] - line["left"] < 250:
            return None  # inline 20pt fragment, not a title line
        return "H1"
    return level


def catalog(pdf: Path, pages: range) -> dict[str, list[dict]]:
    levels: dict[str, list[dict]] = defaultdict(list)
    for page in pages:
        for line in line_clusters(page_words(pdf, page)):
            level = classify(line, pdf)
            if level is None:
                continue
            spans = [s for s in line["spans"] if is_wine(s["color"])]
            families = sorted({FAMILY.get(s["family"], s["family"]) for s in spans})
            levels[level].append(
                {
                    "page": line["page"],
                    "top": round(line["top"], 2),
                    "bottom": round(line["bottom"], 2),
                    "left": round(line["left"], 2),
                    "right": round(line["right"], 2),
                    "text": " ".join(s["text"] for s in line["spans"])[:70],
                    "spanSizes": sorted({round(s["size"], 2) for s in spans}),
                    "families": families,
                    "hasEnglish": any("Candara" in f or "Times" in f for f in families),
                    "colors": sorted({s["color"] for s in spans}),
                }
            )
    return levels


def content_stream_sizes(pdf: Path) -> dict[str, int]:
    """True heading type sizes from the PDF content streams.

    The reference producer writes a large font size followed by a uniform ``0.05``
    text matrix, e.g. ``/FT11 401 Tf ... 0.05 0 0 -0.05 ... Tm``; the rendered
    size is ``401 × 0.05 = 20.05pt``. Histogramming those products recovers the
    real type scale instead of pdftohtml's rounded 1.5x values.
    """
    data = pdf.read_bytes()
    hist: Counter[float] = Counter()
    pos = 0
    while True:
        i = data.find(b"stream", pos)
        if i < 0:
            break
        j = i + 6
        if data[j:j + 2] == b"\r\n":
            j += 2
        elif data[j:j + 1] in (b"\n", b"\r"):
            j += 1
        k = data.find(b"endstream", j)
        if k < 0:
            break
        raw = data[j:k]
        pos = k + 9
        try:
            dec = zlib.decompress(raw)
        except Exception:
            continue
        if dec[:4] in (b"\x00\x01\x00\x00", b"true", b"OTTO", b"ttcf"):
            continue
        for m in re.finditer(rb"/(F[^\s/]+)\s+([\d.]+)\s+Tf", dec):
            size = float(m.group(2))
            tm = re.search(rb"([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+Tm", dec[m.end():m.end() + 400])
            if tm:
                hist[round(size * float(tm.group(1)), 2)] += 1
    return {str(k): v for k, v in sorted(hist.items())}


def render(pdf: Path, page: int, cache_tag: str) -> Image.Image:
    PAGES.mkdir(parents=True, exist_ok=True)
    png = PAGES / f"{cache_tag}-page-{page:02d}.png"
    if not png.exists():
        subprocess.run(
            ["pdftoppm", "-f", str(page), "-l", str(page), "-r", str(DPI), "-png", "-singlefile", str(pdf), str(png.with_suffix(""))],
            check=True,
        )
    return Image.open(png).convert("RGB")


def ink_bands(image: Image.Image, x0: float, x1: float) -> list[dict]:
    """Vertical runs of ink inside a horizontal slice, in points."""
    import numpy as np

    arr = np.array(image.convert("L"))
    ink = arr[:, int(x0 * SCALE):int(x1 * SCALE)] < 150
    rows = ink.sum(axis=1)
    bands: list[dict] = []
    start = prev = None
    for y, count in enumerate(rows):
        if count > 1:
            if start is None:
                start = prev = y
            elif y - prev <= 2:
                prev = y
            else:
                bands.append({"top": start / SCALE, "bottom": (prev + 1) / SCALE, "rows": (start, prev)})
                start = prev = y
    if start is not None:
        bands.append({"top": start / SCALE, "bottom": (prev + 1) / SCALE, "rows": (start, prev)})
    return bands


def snap_color(rgb_mean: tuple[float, float, float]) -> str:
    palette = {"#80122f": (128, 18, 47), "#b79c61": (183, 156, 97), "#000000": (0, 0, 0)}
    return min(palette, key=lambda name: sum((rgb_mean[i] - palette[name][i]) ** 2 for i in range(3)))


def measure_instance(image: Image.Image, heading: dict, column: str) -> dict:
    """Pixel geometry of one heading instance: gaps, indent, colour, underline."""
    import numpy as np

    arr = np.array(image.convert("RGB"))
    full_width = column not in COLUMNS
    head_x0, head_x1 = FULL_WIDTH if full_width else COLUMNS[column]
    gap_x0, gap_x1 = COLUMNS["left"] if full_width else (head_x0, head_x1)
    head_bands = ink_bands(image, head_x0, head_x1)
    gap_bands = ink_bands(image, gap_x0, gap_x1)
    target = min(head_bands, key=lambda b: abs(b["top"] - heading["top"])) if head_bands else None
    if target is None or abs(target["top"] - heading["top"]) > 6:
        return {}
    gap_target = min(gap_bands, key=lambda b: abs(b["top"] - target["top"]))
    result = {
        "column": column,
        "x0": head_x0,
        "x1": head_x1,
        "headingTop": round(target["top"], 2),
        "headingBottom": round(target["bottom"], 2),
    }
    # Left indent from the first ink column of the heading band.
    crop = arr[target["rows"][0]:target["rows"][1] + 1, int(head_x0 * SCALE):int(head_x1 * SCALE)]
    ink = crop.astype(int).sum(axis=2) < 600
    cols = np.where(ink.any(axis=0))[0]
    result["inkLeft"] = round(head_x0 + cols[0] / SCALE, 2) if len(cols) else None
    # Rule: a near-full-width horizontal run in the 10pt below the heading band.
    rule = None
    col_px = int((head_x1 - head_x0) * SCALE)
    y_start = target["rows"][1] + 1
    y_end = min(arr.shape[0], y_start + int(10 * SCALE))
    fraction = []
    for y in range(y_start, y_end):
        row = arr[y, int(head_x0 * SCALE):int(head_x1 * SCALE)]
        dark = (row.astype(int).sum(axis=1) < 700)
        fraction.append((y, dark.sum() / col_px, row))
    rule_run = []
    for y, frac, row in fraction:
        if frac > 0.85:
            rule_run.append((y, row))
        elif rule_run:
            break
    if rule_run and len(rule_run) <= int(3 * SCALE):
        rows = [y for y, _ in rule_run]
        rule_rgb = np.array([arr[y, int(head_x0 * SCALE):int(head_x1 * SCALE)] for y in rows])
        dark_cols = np.where((rule_rgb.astype(int).sum(axis=2) < 700).any(axis=0))[0]
        px = rule_rgb[0, dark_cols[len(dark_cols) // 2]]
        rule = {
            "top": round(rows[0] / SCALE, 2),
            "bottom": round((rows[-1] + 1) / SCALE, 2),
            "thickness": round((rows[-1] + 1 - rows[0]) / SCALE, 2),
            "left": round(head_x0 + dark_cols[0] / SCALE, 2),
            "right": round(head_x0 + (dark_cols[-1] + 1) / SCALE, 2),
            "color": snap_color(tuple(float(v) for v in px)),
            "gapAboveText": round(rows[0] / SCALE - target["bottom"], 2),
        }
        result["rule"] = rule
    # Gaps to the previous/next line in the same column (ink to ink).
    target_gap = min(gap_bands, key=lambda b: abs(b["top"] - target["top"]), default=None)
    if target_gap is not None:
        idx = gap_bands.index(target_gap)
        if idx > 0:
            gap = target_gap["top"] - gap_bands[idx - 1]["bottom"]
            if 0 < gap < 90:
                result["before"] = round(gap, 2)
        below = [b for b in gap_bands if b["top"] > target["bottom"] + 0.5]
        if below:
            nxt = below[0]
            ref_bottom = rule["bottom"] if rule else target_gap["bottom"]
            gap = nxt["top"] - ref_bottom
            if 0 < gap < 90:
                result["after"] = round(gap, 2)
    # Dominant heading colour from the darkest core pixels.
    head_ink = arr[target["rows"][0]:target["rows"][1] + 1, int(head_x0 * SCALE):int(head_x1 * SCALE)]
    mask = head_ink.astype(int).sum(axis=2) < 300
    if mask.any():
        result["textColor"] = snap_color(tuple(float(v) for v in head_ink[mask].mean(axis=0)))
    return result


def merge_wrapped(levels: dict[str, list[dict]]) -> dict[str, list[dict]]:
    """Join heading lines that wrapped onto a second line.

    A wrapped title produces two line clusters with the same level in the same
    column; they must be treated as one heading or the before/after gaps are
    measured between the fragments instead of around the heading.
    """
    merged: dict[str, list[dict]] = {}
    for level, headings in levels.items():
        result: list[dict] = []
        for heading in headings:
            same_column = heading["left"] < 300
            previous = result[-1] if result else None
            gap = heading["top"] - previous["bottom"] if previous else 1e9
            previous_column = (previous["left"] < 300) if previous else None
            if (
                previous is not None
                and previous["page"] == heading["page"]
                and previous_column == same_column
                and gap < 22
                and (level in ("H0", "H1") or previous["hasEnglish"] == heading["hasEnglish"])
            ):
                previous["text"] = (previous["text"] + " " + heading["text"])[:80]
                previous["bottom"] = max(previous["bottom"], heading["bottom"])
                previous["right"] = max(previous["right"], heading["right"])
                previous["spanSizes"] = sorted(set(previous["spanSizes"]) | set(heading["spanSizes"]))
                previous["families"] = sorted(set(previous["families"]) | set(heading["families"]))
                previous["hasEnglish"] = previous["hasEnglish"] or heading["hasEnglish"]
                continue
            result.append(dict(heading))
        merged[level] = result
    return merged


def choose_samples(levels: dict[str, list[dict]], per_level: int = 8) -> list[tuple[str, dict]]:
    samples: list[tuple[str, dict]] = []
    for level, headings in levels.items():
        chosen: list[dict] = []
        for heading in headings:
            if level == "H3" and not heading["hasEnglish"]:
                continue  # sidebar labels also use 12pt wine; the 条 headings carry an English subtitle
            if level == "H4" and heading["page"] == 1:
                continue  # page 1 repeats the overview headings at 9pt in its summary sidebar
            column = "full" if level in ("H0", "H1") else ("left" if heading["left"] < 300 else "right")
            chosen.append(dict(heading, column=column))
            if len(chosen) >= per_level:
                break
        samples.extend((level, heading) for heading in chosen)
    return samples


def summarize(records: list[dict]) -> dict:
    if not records:
        return {}

    def mode(values):
        values = [v for v in values if v is not None]
        if not values:
            return None
        if isinstance(values[0], str):
            return Counter(values).most_common(1)[0][0]
        return Counter(round(float(v), 1) for v in values).most_common(1)[0][0]

    rules = [r["rule"] for r in records if "rule" in r]
    return {
        "samples": len(records),
        "pages": sorted({r["page"] for r in records}),
        "sizes": sorted({s for r in records for s in r["spanSizes"]}),
        "families": sorted({f for r in records for f in r["families"]}),
        "textColor": mode([r["textColor"] for r in records if "textColor" in r]),
        "indent": mode([round(r["inkLeft"] - r["x0"], 1) for r in records if r.get("inkLeft") is not None]),
        "before": mode([r["before"] for r in records if "before" in r]),
        "after": mode([r["after"] for r in records if "after" in r]),
        "inkHeight": mode([r["headingBottom"] - r["headingTop"] for r in records]),
        "rule": {
            "count": len(rules),
            "pages": sorted({r["page"] for r in records if "rule" in r}),
            "thickness": mode([x["thickness"] for x in rules]),
            "color": Counter(x["color"] for x in rules).most_common(1)[0][0] if rules else None,
            "gapAboveText": mode([x["gapAboveText"] for x in rules]),
            "width": mode([x["right"] - x["left"] for x in rules]),
            "leftOffset": mode([x["left"] - r["x0"] for r in records if "rule" in r for x in [r["rule"]]]),
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf", type=Path, default=REF, help="PDF to measure (default: the private reference PDF)")
    parser.add_argument("--pages", default=None, help="page range, e.g. 1-58 (default: all pages)")
    parser.add_argument("--per-level", type=int, default=8, help="heading instances sampled per level")
    parser.add_argument("--output", type=Path, default=None, help="summary JSON path")
    args = parser.parse_args()
    pdf = args.pdf
    if not pdf.exists():
        raise SystemExit(f"missing PDF: {pdf}")
    pages = range(1, 59)
    if args.pages:
        first, _, last = args.pages.partition("-")
        pages = range(int(first), int(last or first) + 1)
    output = args.output or (OUT / "summary.json")
    cache_tag = pdf.stem[:24]

    levels = merge_wrapped(catalog(pdf, pages))
    samples = choose_samples(levels, args.per_level)
    by_page: dict[int, list[tuple[str, dict]]] = defaultdict(list)
    for level, heading in samples:
        by_page[heading["page"]].append((level, heading))

    measured: dict[str, list[dict]] = defaultdict(list)
    for page, items in sorted(by_page.items()):
        image = render(pdf, page, cache_tag)
        for level, heading in items:
            record = measure_instance(image, heading, heading["column"])
            if record:
                record.update({"page": page, "level": level, "text": heading["text"], "spanSizes": heading["spanSizes"], "families": heading["families"]})
                measured[level].append(record)

    summary = {
        "pdf": str(pdf),
        "contentStreamSizes": content_stream_sizes(pdf),
        "catalogCounts": {level: len(items) for level, items in sorted(levels.items())},
        "h3WithoutEnglish": sum(1 for h in levels.get("H3", []) if not h["hasEnglish"]),
        "samples": {level: items for level, items in measured.items()},
        "summary": {level: summarize(measured.get(level, [])) for level in ("H0", "H1", "H2", "H3", "H4")},
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    print("pdf:", pdf)
    print("content-stream type sizes (pt):", summary["contentStreamSizes"])
    print("catalog:", summary["catalogCounts"], "H3 lines without English subtitle:", summary["h3WithoutEnglish"])
    print()
    for level in ("H0", "H1", "H2", "H3", "H4"):
        info = summary["summary"][level]
        if not info:
            print(level, "no samples")
            continue
        print(
            f"{level}: sizes {info['sizes']} families {info['families']} inkH {info['inkHeight']}pt "
            f"indent {info['indent']}pt before {info['before']}pt after {info['after']}pt color {info['textColor']}"
        )
        rule = info["rule"]
        if rule["count"]:
            print(
                f"    rule: {rule['thickness']}pt {rule['color']} gap {rule['gapAboveText']}pt width {rule['width']}pt "
                f"leftOffset {rule['leftOffset']}pt on {rule['count']}/{info['samples']} samples pages {rule['pages']}"
            )
        print()
    print("details ->", output)


if __name__ == "__main__":
    main()
