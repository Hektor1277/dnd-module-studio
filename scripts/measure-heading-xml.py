"""Measure heading gaps / body leading from pdftohtml XML for reference and storm."""
from __future__ import annotations

import re
import subprocess
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REF = Path(__file__).resolve().parents[1] / "examples/stormwreck-replica/private/reference.pdf"
STORM = ROOT / "build" / "theme-preview" / "storm-isle" / "main.pdf"
TEXT = re.compile(r'<text top="(\d+)" left="(\d+)" width="(\d+)" height="(\d+)" font="(\d+)">(.*?)</text>')
FONT = re.compile(r'<fontspec id="(\d+)" size="(\d+)" family="([^"]+)" color="([^"]+)"')


def page_xml(pdf: Path, page: int):
    out = subprocess.run(["pdftohtml", "-xml", "-f", str(page), "-l", str(page), "-stdout", str(pdf)], capture_output=True, text=True, encoding="utf-8", errors="replace").stdout
    fonts = {fid: {"size": int(size), "family": family, "color": color} for fid, size, family, color in FONT.findall(out)}
    texts = []
    for top, left, width, height, fid, content in TEXT.findall(out):
        font = fonts.get(fid, {"size": 0, "family": "", "color": ""})
        texts.append({"top": int(top) / 1.5, "left": int(left) / 1.5, "width": int(width) / 1.5, "height": int(height) / 1.5, "size": font["size"] / 1.5, "family": font["family"], "color": font["color"], "text": content})
    return texts


def measure(pdf: Path, pages, label: str):
    body_deltas = []
    heading_gaps = defaultdict(list)
    for page in pages:
        texts = page_xml(pdf, page)
        if not texts:
            continue
        # Split into two columns by left position.
        for col in (0, 1):
            col_texts = [t for t in texts if (t["left"] < 300) == (col == 0)]
            col_texts.sort(key=lambda t: (t["top"], t["left"]))
            body = [t for t in col_texts if abs(t["size"] - 8.5) < 0.8 and t["color"] in ("#000000", "#404040")]
            headings = [t for t in col_texts if t["size"] >= 12 and t["color"] in ("#80122f", "#80122e")]
            for a, b in zip(body, body[1:]):
                delta = b["top"] - a["top"]
                if 10 <= delta <= 30:
                    body_deltas.append(round(delta, 2))
            for heading in headings:
                above = [t for t in body if t["top"] + t["height"] <= heading["top"]]
                below = [t for t in body if t["top"] >= heading["top"] + heading["height"]]
                if above:
                    prev = max(above, key=lambda t: t["top"])
                    heading_gaps[round(heading["size"], 1)].append(round(heading["top"] - (prev["top"] + prev["height"]), 2))
                if below:
                    nxt = min(below, key=lambda t: t["top"])
                    heading_gaps[round(heading["size"], 1)].append(("after", round(nxt["top"] - (heading["top"] + heading["height"]), 2)))
    print(f"== {label} ==")
    print("body delta modes", Counter(body_deltas).most_common(6))
    for size, gaps in sorted(heading_gaps.items()):
        numeric = [g for g in gaps if isinstance(g, (int, float))]
        after = [g[1] for g in gaps if isinstance(g, tuple)]
        print("heading size", size, "before modes", Counter(numeric).most_common(6), "after modes", Counter(after).most_common(6))


measure(REF, range(4, 59), "reference")
measure(STORM, range(1, 4), "storm")
