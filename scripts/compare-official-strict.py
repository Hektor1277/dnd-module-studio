"""Compare page geometry and type metrics between our strict official PDF and
the rpgtex example PDF. Build-only diagnostic; uses pdftotext -bbox output."""
from __future__ import annotations

import re
import statistics
import subprocess
import sys
from pathlib import Path

WORD_RE = re.compile(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*?)</word>')


def words(pdf: Path, page: int) -> list[tuple[float, float, float, float, str]]:
    out = subprocess.run(
        ["pdftotext", "-bbox", "-f", str(page), "-l", str(page), str(pdf), "-"],
        capture_output=True, text=True, encoding="utf-8", errors="replace", check=True,
    ).stdout
    return [
        (float(a), float(b), float(c), float(d), e)
        for a, b, c, d, e in WORD_RE.findall(out)
    ]


def page_size(pdf: Path) -> tuple[float, float]:
    out = subprocess.run(["pdfinfo", str(pdf)], capture_output=True, text=True, check=True).stdout
    w = float(re.search(r"Page size:\s+([\d.]+) x ([\d.]+)", out).group(1))
    h = float(re.search(r"Page size:\s+([\d.]+) x ([\d.]+)", out).group(2))
    return w, h


def report(name: str, pdf: Path, page: int) -> None:
    ws = words(pdf, page)
    pw, ph = page_size(pdf)
    xs = [w[0] for w in ws]
    ys = [w[1] for w in ws]
    heights = [w[3] - w[1] for w in ws]
    # Baseline proxy: yMax of each line, clustered at 0.4pt.
    line_ys: list[float] = []
    for y in sorted(w[3] for w in ws):
        if not line_ys or y - line_ys[-1] > 0.4:
            line_ys.append(y)
    deltas = [b - a for a, b in zip(line_ys, line_ys[1:]) if 4 < b - a < 40]
    body_delta = statistics.median(deltas) if deltas else 0.0
    left_col = [w for w in ws if w[0] < pw / 2]
    right_col = [w for w in ws if w[0] >= pw / 2]
    # Heading candidates: tall words with a wide bbox cluster.
    tall = sorted(heights)[-6:]
    print(f"== {name} page {page} ==")
    print(f"page {pw:.2f} x {ph:.2f} pt")
    print(f"left margin {min(xs):.2f}  right edge {max(w[2] for w in ws):.2f}  right margin {pw - max(w[2] for w in ws):.2f}")
    print(f"column starts: left {min(w[0] for w in left_col):.2f}  right {min(w[0] for w in right_col):.2f}")
    print(f"body line delta median {body_delta:.2f} pt  (n={len(deltas)})")
    print(f"body word heights median {statistics.median(heights):.2f}  p90 {statistics.quantiles(heights, n=10)[-1]:.2f}")
    print(f"tall word heights {[round(h, 2) for h in tall]}")
    print()


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    report("ours", root / "build" / "official-strict" / "main.pdf", 2)
    report("rpgtex", root / "build" / "refs" / "dndbook-example.pdf", 5)
