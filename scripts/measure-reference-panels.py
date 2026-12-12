"""Detect coloured panels (read-aloud / sidebar / table stripes / stat block) in
the reference PDF rendered pages, and report their bounding boxes."""
from __future__ import annotations

import json
from collections import Counter
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
PAGES = sorted((ROOT / "build" / "ref-measure" / "pages").glob("*.png"))
OUT = ROOT / "build" / "ref-measure"
COLORS = {
    "bluebg": (208, 226, 250),
    "greenbg": (190, 221, 210),
    "sand": (239, 207, 182),
    "statbg": (253, 245, 202),
}

def near(pixel, target, tol=3):
    return all(abs(pixel[i] - target[i]) <= tol for i in range(3))

results = []
for path in PAGES:
    page = int(path.stem.split("-")[-1])
    im = Image.open(path).convert("RGB")
    w, h = im.size
    px = im.load()
    page_entry = {"page": page, "panels": []}
    for name, target in COLORS.items():
        mask_rows = []
        for y in range(h):
            count = sum(1 for x in range(0, w, 2) if near(px[x, y], target))
            if count > 8:
                mask_rows.append(y)
        if not mask_rows:
            continue
        # contiguous y runs
        runs = []
        start = prev = mask_rows[0]
        for y in mask_rows[1:]:
            if y - prev <= 2:
                prev = y
            else:
                runs.append((start, prev))
                start = prev = y
        runs.append((start, prev))
        for y0, y1 in runs:
            if y1 - y0 < 3:
                continue
            xs = [x for y in range(max(0, y0 - 2), min(h, y1 + 3), 3) for x in range(0, w, 2) if near(px[x, y], target)]
            if not xs:
                continue
            page_entry["panels"].append({
                "color": name,
                "x0": min(xs), "x1": max(xs),
                "y0": y0, "y1": y1,
                "height": y1 - y0 + 1,
            })
    if page_entry["panels"]:
        results.append(page_entry)

(OUT / "panels.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
for entry in results:
    print("page", entry["page"])
    for panel in entry["panels"]:
        print(" ", panel["color"], f"x={panel['x0']}..{panel['x1']}", f"y={panel['y0']}..{panel['y1']}", "h=", panel["height"])
