"""Regression checks for the storm-isle reference layout: body grid, paragraph
indent, read-aloud padding and table header/row/stripe geometry on page 2 of the
theme preview fixture."""
from __future__ import annotations

import json
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
PDF = ROOT / "build" / "theme-preview" / "storm-isle" / "main.pdf"
PNG = ROOT / "build" / "theme-preview" / "storm-isle" / "layout-check-p2.png"
WORD = re.compile(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*?)</word>')

if not PDF.exists():
    raise SystemExit("theme preview missing; run: npm run render:theme-preview storm-isle")
subprocess.run(["pdftoppm", "-f", "2", "-l", "2", "-r", "72", "-singlefile", "-png", str(PDF), str(PNG.with_suffix(""))], check=True)


def words():
    out = subprocess.run(["pdftotext", "-bbox", "-f", "2", "-l", "2", str(PDF), "-"], capture_output=True, text=True, encoding="utf-8", errors="replace").stdout
    return [(float(a), float(b), float(c), float(d), e) for a, b, c, d, e in WORD.findall(out)]


def lines(ws):
    result = []
    for x0, y0, x1, y1, text in sorted(ws, key=lambda w: (w[3], w[0])):
        line = next((item for item in result if abs(item["y"] - y1) <= 1.4 and not (x0 > item["x1"] + 10 or x1 < item["x0"] - 10)), None)
        if line is None:
            result.append({"y": y1, "top": y0, "bottom": y1, "x0": x0, "x1": x1, "text": text})
        else:
            line["top"] = min(line["top"], y0); line["bottom"] = max(line["bottom"], y1)
            line["x0"] = min(line["x0"], x0); line["x1"] = max(line["x1"], x1); line["text"] += text
    return result


ws = words()
ls = lines(ws)
body = [l for l in ls if l["x0"] < 300 and 5.5 <= (l["bottom"] - l["top"]) <= 11.5]
body.sort(key=lambda l: l["y"])
deltas = [round(b["y"] - a["y"], 2) for a, b in zip(body, body[1:]) if 10 <= b["y"] - a["y"] <= 30]
mode_delta = Counter(deltas).most_common(1)[0][0]
indents = [round(l["x0"] - 54, 1) for l in body if 5 <= l["x0"] - 54 <= 30]
indent_mode = Counter(indents).most_common(1)[0][0]

image = Image.open(PNG).convert("RGB")
px = image.load()


def panels(color, tol=4, min_height=15):
    w, h = image.size
    rows = []
    for y in range(h):
        count = sum(1 for x in range(0, w, 2) if all(abs(px[x, y][i] - color[i]) <= tol for i in range(3)))
        if count > 8:
            rows.append(y)
    runs = []
    if rows:
        start = prev = rows[0]
        for y in rows[1:]:
            if y - prev <= 2: prev = y
            else: runs.append((start, prev)); start = prev = y
        runs.append((start, prev))
    result = []
    for y0, y1 in runs:
        if y1 - y0 < min_height: continue
        xs = [x for y in range(y0, y1 + 1, 3) for x in range(0, w, 2) if all(abs(px[x, y][i] - color[i]) <= tol for i in range(3))]
        if xs: result.append((min(xs), y0, max(xs), y1))
    return result


readboxes = [p for p in panels((208, 226, 250)) if p[0] < 300 and p[2] < 300]
readbox = None
if readboxes:
    x0, y0, x1, y1 = readboxes[0]
    inside = [l for l in ls if l["y"] > y0 + 1 and l["top"] < y1 - 1 and x0 - 1 < l["x0"] < x1 + 1]
    if inside:
        readbox = {"topPad": round(inside[0]["top"] - y0, 2), "bottomPad": round(y1 - inside[-1]["bottom"], 2), "leftPad": round(inside[0]["x0"] - x0, 2)}

row_ys = {}
for target in ["线索", "潮湿的地图", "铜制徽记", "蓝色火花"]:
    hit = next((l for l in ls if l["text"] == target), None)
    if hit: row_ys[target] = round(hit["y"], 2)
row_deltas = [round(row_ys[b] - row_ys[a], 2) for a, b in zip(["线索", "潮湿的地图", "铜制徽记"], ["潮湿的地图", "铜制徽记", "蓝色火花"]) if a in row_ys and b in row_ys]

# Header stripe: sand at the header line; first data row white.
def sample_row_bg(line_text, dx=60):
    hit = next((l for l in ls if l["text"] == line_text), None)
    if not hit: return None
    x = int(hit["x0"] + dx)
    y = int((hit["top"] + hit["bottom"]) / 2)
    return px[x, y]

header_bg = sample_row_bg("线索")
first_row_bg = sample_row_bg("潮湿的地图")

# Table row heights. The header row is a real table row, so it must be as tall as
# one body line (18pt), not taller. A bare `\color` switch in the header cell used
# to leave an empty line and inflated this row to 30.5pt; the reference table's
# rows are 18pt. Data rows must keep the same 18pt pitch.
def sand_bands():
    bands = []
    for y in range(image.height):
        count = sum(1 for x in range(300, min(560, image.width), 2) if all(abs(px[x, y][i] - (239, 207, 182)[i]) <= 6 for i in range(3)))
        if count > 30:
            bands.append(y)
    runs = []
    if bands:
        start = prev = bands[0]
        for y in bands[1:]:
            if y - prev <= 2:
                prev = y
            else:
                runs.append((start, prev)); start = prev = y
        runs.append((start, prev))
    return [(y0, y1) for y0, y1 in runs if y1 - y0 >= 5]

bands = sand_bands()
header_band = next((b for b in bands if b[0] <= row_ys.get("线索", -1) <= b[1]), None)
header_row_height = round(header_band[1] - header_band[0] + 1, 2) if header_band else None
data_band = next((b for b in bands if b[0] <= row_ys.get("铜制徽记", -1) <= b[1]), None)
data_row_height = round(data_band[1] - data_band[0] + 1, 2) if data_band else None

result = {
    "bodyDeltaMode": mode_delta,
    "indentMode": indent_mode,
    "readbox": readbox,
    "tableRowDeltas": row_deltas,
    "tableHeaderBg": header_bg,
    "tableFirstRowBg": first_row_bg,
    "tableHeaderRowHeight": header_row_height,
    "tableDataRowHeight": data_row_height,
}

failures = []
if abs(mode_delta - 18.0) > 0.6: failures.append(f"body leading {mode_delta} != 18")
if indent_mode < 19.5 or indent_mode > 22.5: failures.append(f"indent {indent_mode} not ~21")
if readbox is None: failures.append("read-aloud panel missing")
else:
    if not (5.5 <= readbox["topPad"] <= 9.0): failures.append(f"readbox top pad {readbox['topPad']}")
    if not (-2.0 <= readbox["bottomPad"] <= 4.0): failures.append(f"readbox bottom pad {readbox['bottomPad']}")
    # Left padding is 4pt for an unindented first line, or 25pt when the
    # read-aloud paragraph uses the reference 21pt first-line indent.
    if not (2.5 <= readbox["leftPad"] <= 5.5 or 23.0 <= readbox["leftPad"] <= 27.0): failures.append(f"readbox left pad {readbox['leftPad']}")
if not row_deltas or any(abs(d - 18.0) > 0.8 for d in row_deltas): failures.append(f"table row deltas {row_deltas}")
if header_bg is None or not all(abs(header_bg[i] - (239, 207, 182)[i]) <= 6 for i in range(3)): failures.append(f"table header stripe {header_bg}")
if first_row_bg is None or not all(v >= 248 for v in first_row_bg[:3]): failures.append(f"first data row not white {first_row_bg}")
if header_row_height is None: failures.append("table header row band missing")
elif not (16.0 <= header_row_height <= 22.0): failures.append(f"table header row height {header_row_height} not one 18pt line")
if data_row_height is None: failures.append("table data row band missing")
elif not (16.0 <= data_row_height <= 22.0): failures.append(f"table data row height {data_row_height} not one 18pt line")
if header_row_height is not None and data_row_height is not None and abs(header_row_height - data_row_height) > 1.5:
    failures.append(f"table header row {header_row_height} != data row {data_row_height}")

print(json.dumps(result, ensure_ascii=False, indent=2))
if failures:
    print("FAIL:")
    for failure in failures: print(" -", failure)
    sys.exit(1)
print("storm reference layout checks passed")
