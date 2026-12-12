"""Measure body leading, paragraph gaps and heading gaps from the reference PDF.
Uses pdftotext -bbox word boxes; outputs a JSON summary under build/ref-measure/."""
from __future__ import annotations

import json
import re
import subprocess
from collections import Counter
from pathlib import Path

REF = Path(__file__).resolve().parents[1] / "examples/stormwreck-replica/private/reference.pdf"
OUT = Path(__file__).resolve().parents[1] / "build" / "ref-measure"
OUT.mkdir(parents=True, exist_ok=True)
WORD = re.compile(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*?)</word>')


def page_words(page: int):
    out = subprocess.run(
        ["pdftotext", "-bbox", "-f", str(page), "-l", str(page), str(REF), "-"],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    ).stdout
    words = [(float(a), float(b), float(c), float(d), e) for a, b, c, d, e in WORD.findall(out)]
    dims = re.search(r'<page width="([\d.]+)" height="([\d.]+)">', out)
    return words, (float(dims.group(1)), float(dims.group(2))) if dims else (0, 0)


def line_clusters(words):
    lines: list[dict] = []
    for x0, y0, x1, y1, text in sorted(words, key=lambda w: (w[3], w[0])):
        anchor = None
        for line in lines:
            if abs(line["y"] - y1) <= 1.4:
                anchor = line
                break
        if anchor is None:
            anchor = {"y": y1, "x0": x0, "x1": x1, "top": y0, "bottom": y1, "text": text}
            lines.append(anchor)
        else:
            anchor["x0"] = min(anchor["x0"], x0)
            anchor["x1"] = max(anchor["x1"], x1)
            anchor["top"] = min(anchor["top"], y0)
            anchor["bottom"] = max(anchor["bottom"], y1)
            anchor["text"] += text
    return lines


all_lines = []
page_meta = []
for page in range(2, 59):
    words, (pw, ph) = page_words(page)
    if not words:
        continue
    lines = line_clusters(words)
    heights = [w[3] - w[1] for w in words if w[3] - w[1] < 20]
    body_h = Counter(round(h, 1) for h in heights).most_common(1)[0][0] if heights else 0
    page_meta.append({"page": page, "width": pw, "height": ph, "bodyHeight": body_h, "lines": len(lines)})
    for line in lines:
        all_lines.append({**line, "page": page, "height": line["bottom"] - line["top"]})

# Column anchors from line x0 clustered around the two expected starts.
x0s = Counter(round(line["x0"], 0) for line in all_lines)
left_anchor = min(x for x in x0s if x > 0)
right_anchor = max(x for x in x0s if x < 320)
# Better: choose the most common x0 values in left/right halves.
left_candidates = [(round(line["x0"] / 2) * 2, 1) for line in all_lines if line["x0"] < 300]
right_candidates = [(round(line["x0"] / 2) * 2, 1) for line in all_lines if 280 < line["x0"] < 400]
left_anchor = Counter(x for x, _ in left_candidates).most_common(1)[0][0]
right_anchor = Counter(x for x, _ in right_candidates).most_common(1)[0][0]

body_lines = [line for line in all_lines if 5.5 <= line["height"] <= 11.5 and (line["x1"] - line["x0"]) > 25]

def same_col(a, b):
    return abs(a["x0"] - b["x0"]) < 80 or abs(a["x0"] - right_anchor) < 20

# Group by page + column, then consecutive line deltas.
by_page_col: dict[tuple[int, int], list[dict]] = {}
for line in body_lines:
    col = 0 if line["x0"] < (left_anchor + right_anchor) / 2 else 1
    by_page_col.setdefault((line["page"], col), []).append(line)

deltas = []
para_deltas = []
indented_first_lines = 0
for key, lines in by_page_col.items():
    lines = sorted(lines, key=lambda l: l["y"])
    for a, b in zip(lines, lines[1:]):
        delta = b["y"] - a["y"]
        if 7 <= delta <= 30:
            deltas.append(round(delta, 2))
            base = left_anchor if key[1] == 0 else right_anchor
            if b["x0"] - base >= 8:
                para_deltas.append(round(delta, 2))
                indented_first_lines += 1

# Headings: tall line clusters, report their heights and gap to next body line on same page/column.
heading_gaps = []
for page in sorted({line["page"] for line in all_lines}):
    page_lines = sorted([line for line in all_lines if line["page"] == page], key=lambda l: l["y"])
    for i, line in enumerate(page_lines):
        if line["height"] > 13:
            base = left_anchor if line["x0"] < (left_anchor + right_anchor) / 2 else right_anchor
            # next body line below in the same column
            for nxt in page_lines[i + 1:]:
                if nxt["y"] <= line["y"]:
                    continue
                if (nxt["x0"] < (left_anchor + right_anchor) / 2) != (base == left_anchor):
                    continue
                if 5.5 <= nxt["height"] <= 11.5:
                    heading_gaps.append(round(nxt["y"] - line["y"], 2))
                    break

mode_delta = Counter(deltas).most_common(8)
summary = {
    "pages": len(page_meta),
    "bodyHeightMode": Counter(meta["bodyHeight"] for meta in page_meta).most_common(5),
    "columnAnchors": {"left": left_anchor, "right": right_anchor},
    "lineCount": len(all_lines),
    "bodyLineCount": len(body_lines),
    "lineDeltaMedian": sorted(deltas)[len(deltas) // 2] if deltas else None,
    "lineDeltaModes": mode_delta,
    "indentedFirstLines": indented_first_lines,
    "indentThreshold": 8,
    "paragraphDeltaModes": Counter(para_deltas).most_common(10),
    "headingGaps": Counter(heading_gaps).most_common(10),
}
(OUT / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
print(json.dumps(summary, ensure_ascii=False, indent=2)[:4000])
