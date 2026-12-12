"""Measure official-5e stat block spacing in our output and the rpgtex example."""
from __future__ import annotations

import re
import subprocess
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
WORD = re.compile(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*?)</word>')
STATBG = (253, 241, 220)


def words(pdf: Path, page: int):
    out = subprocess.run(["pdftotext", "-bbox", "-f", str(page), "-l", str(page), str(pdf), "-"], capture_output=True, text=True, encoding="utf-8", errors="replace").stdout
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


def detect(png: Path):
    im = Image.open(png).convert("RGB")
    w, h = im.size
    px = im.load()
    rows = []
    for y in range(h):
        count = sum(1 for x in range(0, w, 2) if all(abs(px[x, y][i] - STATBG[i]) <= 4 for i in range(3)))
        if count > 10:
            rows.append(y)
    runs = []
    if rows:
        start = prev = rows[0]
        for y in rows[1:]:
            if y - prev <= 2:
                prev = y
            else:
                runs.append((start, prev)); start = prev = y
        runs.append((start, prev))
    panels = []
    for y0, y1 in runs:
        if y1 - y0 < 15:
            continue
        xs = [x for y in range(y0, y1 + 1, 3) for x in range(0, w, 2) if all(abs(px[x, y][i] - STATBG[i]) <= 4 for i in range(3))]
        if xs:
            panels.append((min(xs), y0, max(xs), y1))
    return panels


def report(label: str, pdf: Path, page: int, png: Path):
    panels = detect(png)
    ws = lines(words(pdf, page))
    print(f"== {label} page {page} ==")
    for x0, y0, x1, y1 in panels:
        inside = [l for l in ws if l["y"] > y0 + 1 and l["top"] < y1 - 1 and l["x1"] > x0 and l["x0"] < x1]
        before = [l for l in ws if l["y"] <= y0 and l["x1"] > x0 - 5 and l["x0"] < x1 + 5]
        after = [l for l in ws if l["top"] >= y1 and l["x1"] > x0 - 5 and l["x0"] < x1 + 5]
        print("box", [round(v, 1) for v in (x0, y0, x1, y1)], "insideLines", len(inside))
        if inside:
            print(" topPad", round(inside[0]["top"] - y0, 2), "bottomPad", round(y1 - inside[-1]["bottom"], 2), "leftPad", round(inside[0]["x0"] - x0, 2))
        if before:
            print(" gapBefore", round(y0 - max(before, key=lambda l: l["y"])["y"], 2), "prevText", max(before, key=lambda l: l["y"])["text"][:30])
        if after:
            print(" gapAfter", round(min(after, key=lambda l: l["top"])["top"] - y1, 2), "nextText", min(after, key=lambda l: l["top"])["text"][:30])


official = ROOT / "build" / "theme-preview" / "official-5e" / "main.pdf"
strict = ROOT / "build" / "official-strict" / "main.pdf"
template = ROOT / "build" / "refs" / "dndbook-example.pdf"
# render at 72dpi
for pdf, tag, pages in [(official, "official-adapted", range(1, 4)), (strict, "official-strict", range(1, 3)), (template, "template", range(1, 9))]:
    d = ROOT / "build" / "ref-measure" / f"{tag}-pages"
    d.mkdir(parents=True, exist_ok=True)
    subprocess.run(["pdftoppm", "-r", "72", "-png", str(pdf), str(d / "p")], check=True)
    for page in pages:
        png = d / f"p-{page:02d}.png"
        if not png.exists():
            png = d / f"p-{page}.png"
        if png.exists():
            report(tag, pdf, page, png)
