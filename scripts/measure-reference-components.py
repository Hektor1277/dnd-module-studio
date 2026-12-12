"""Measure paragraph indents, component paddings/gaps and heading gaps for the
reference PDF and for our current storm-isle PDF. Run after measure-reference-panels.py.
Coordinates are points because the pages are rendered at 72dpi."""
from __future__ import annotations

import json
import re
import subprocess
from collections import Counter
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "build" / "ref-measure"
REF = Path(__file__).resolve().parents[1] / "examples/stormwreck-replica/private/reference.pdf"
STORM = ROOT / "build" / "theme-preview" / "storm-isle" / "main.pdf"
WORD = re.compile(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*?)</word>')


def words(pdf: Path, page: int):
    out = subprocess.run(
        ["pdftotext", "-bbox", "-f", str(page), "-l", str(page), str(pdf), "-"],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
    ).stdout
    return [(float(a), float(b), float(c), float(d), e) for a, b, c, d, e in WORD.findall(out)]


def line_clusters(ws):
    lines = []
    for x0, y0, x1, y1, text in sorted(ws, key=lambda w: (w[3], w[0])):
        line = None
        for item in lines:
            if abs(item["y"] - y1) <= 1.4 and not (x0 > item["x1"] + 10 or x1 < item["x0"] - 10):
                line = item
                break
        if line is None:
            lines.append({"y": y1, "top": y0, "bottom": y1, "x0": x0, "x1": x1, "text": text})
        else:
            line["top"] = min(line["top"], y0)
            line["bottom"] = max(line["bottom"], y1)
            line["x0"] = min(line["x0"], x0)
            line["x1"] = max(line["x1"], x1)
            line["text"] += text
    return lines


def panel_map(png_dir: Path, target_colors: dict[str, tuple[int, int, int]], tol=3):
    result = {}
    for path in sorted(png_dir.glob("*.png")):
        page = int(path.stem.split("-")[-1])
        im = Image.open(path).convert("RGB")
        w, h = im.size
        px = im.load()
        panels = []
        for name, target in target_colors.items():
            rows = []
            for y in range(h):
                count = sum(1 for x in range(0, w, 2) if all(abs(px[x, y][i] - target[i]) <= tol for i in range(3)))
                if count > 8:
                    rows.append(y)
            if not rows:
                continue
            runs = []
            start = prev = rows[0]
            for y in rows[1:]:
                if y - prev <= 2:
                    prev = y
                else:
                    runs.append((start, prev))
                    start = prev = y
            runs.append((start, prev))
            for y0, y1 in runs:
                if y1 - y0 < 3:
                    continue
                xs = [x for y in range(max(0, y0 - 2), min(h, y1 + 3), 3) for x in range(0, w, 2) if all(abs(px[x, y][i] - target[i]) <= tol for i in range(3))]
                if xs:
                    panels.append({"color": name, "x0": min(xs), "x1": max(xs), "y0": y0, "y1": y1, "height": y1 - y0 + 1})
        if panels:
            result[page] = panels
    return result


def analyse(pdf: Path, panels_by_page, label: str):
    rows = []
    for page, panels in panels_by_page.items():
        ws = words(pdf, page)
        if not ws:
            continue
        lines = line_clusters(ws)
        for panel in panels:
            if panel["height"] < 20:
                continue
            inside = [line for line in lines if line["y"] > panel["y0"] + 1 and line["top"] < panel["y1"] - 1 and line["x1"] > panel["x0"] - 1 and line["x0"] < panel["x1"] + 1]
            if not inside:
                continue
            inside.sort(key=lambda l: l["y"])
            before = [line for line in lines if line["y"] <= panel["y0"] and line["x1"] > panel["x0"] - 5 and line["x0"] < panel["x1"] + 5]
            after = [line for line in lines if line["top"] >= panel["y1"] and line["x1"] > panel["x0"] - 5 and line["x0"] < panel["x1"] + 5]
            rows.append({
                "document": label, "page": page, "color": panel["color"],
                "box": [panel["x0"], panel["y0"], panel["x1"], panel["y1"]],
                "lines": len(inside),
                "deltas": [round(b["y"] - a["y"], 2) for a, b in zip(inside, inside[1:]) if 7 <= b["y"] - a["y"] <= 40][:5],
                "topPad": round(inside[0]["top"] - panel["y0"], 2),
                "bottomPad": round(panel["y1"] - inside[-1]["bottom"], 2),
                "leftPad": round(inside[0]["x0"] - panel["x0"], 2),
                "gapBefore": round(panel["y0"] - max(before, key=lambda l: l["y"])["y"], 2) if before else None,
                "gapAfter": round(min(after, key=lambda l: l["top"])["top"] - panel["y1"], 2) if after else None,
            })
    return rows


# Reference needs its 72dpi page renders; storm is re-rendered into its own dir.
ref_panels = {int(k): v for k, v in json.loads((OUT / "panels.json").read_text(encoding="utf-8")).items()} if False else None
# panels.json is a list; convert.
raw = json.loads((OUT / "panels.json").read_text(encoding="utf-8"))
ref_panels = {entry["page"]: entry["panels"] for entry in raw}
ref_rows = analyse(REF, ref_panels, "reference")

storm_dir = OUT / "storm-pages"
storm_dir.mkdir(exist_ok=True)
subprocess.run(["pdftoppm", "-r", "72", "-png", str(STORM), str(storm_dir / "p")], check=True)
storm_panels = panel_map(storm_dir, {"bluebg": (208, 226, 250), "greenbg": (190, 221, 210), "sand": (239, 207, 182), "statbg": (252, 245, 203)}, tol=6)
storm_rows = analyse(STORM, storm_panels, "storm")

(OUT / "components-both.json").write_text(json.dumps(ref_rows + storm_rows, ensure_ascii=False, indent=2), encoding="utf-8")
for row in ref_rows:
    if row["page"] in {5, 11, 15, 22, 29, 31}:
        print("REF", row)
for row in storm_rows:
    print("STORM", row)
