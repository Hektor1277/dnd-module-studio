"""Render and compare local reference-PDF pages against a generated replica."""

from __future__ import annotations

import argparse
import json
import re
import subprocess
from pathlib import Path

from PIL import Image, ImageChops, ImageStat
from pypdf import PdfReader


PAGES = (5, 7, 11, 28)


def pdf_info(path: Path, page_limit: int | None = None) -> dict[str, object]:
    completed = subprocess.run(["pdfinfo", str(path)], check=True, capture_output=True, text=True, encoding="utf-8", errors="replace")
    result: dict[str, object] = {"path": str(path)}
    for line in completed.stdout.splitlines():
        if line.startswith("Pages:"):
            result["pages"] = int(line.split(":", 1)[1].strip())
        if line.startswith("Page size:"):
            values = re.findall(r"[0-9.]+", line)
            result["pageWidthPt"] = float(values[0])
            result["pageHeightPt"] = float(values[1])
    reader = PdfReader(path)
    page_count = min(len(reader.pages), page_limit or len(reader.pages))
    page_sizes = {
        str(index + 1): [round(float(reader.pages[index].mediabox.width), 3), round(float(reader.pages[index].mediabox.height), 3)]
        for index in range(page_count)
    }
    result["pageSizes"] = page_sizes
    return result


def render_page(pdf: Path, page: int, target: Path) -> Path:
    prefix = target / f"page-{page:02d}"
    subprocess.run(["pdftoppm", "-f", str(page), "-l", str(page), "-png", "-r", "150", str(pdf), str(prefix)], check=True)
    return next(target.glob(f"page-{page:02d}-*.png"))


def compare(reference: Path, candidate: Path) -> dict[str, object]:
    source = Image.open(reference).convert("RGB")
    rendered = Image.open(candidate).convert("RGB")
    if source.size != rendered.size:
        return {"referenceSize": source.size, "candidateSize": rendered.size, "mae": None, "changedPixelRatio": None}
    difference = ImageChops.difference(source, rendered)
    mean = sum(ImageStat.Stat(difference).mean) / 3
    changed = sum(1 for pixel in difference.get_flattened_data() if pixel != (0, 0, 0))
    return {"referenceSize": source.size, "candidateSize": rendered.size, "mae": round(mean, 4), "changedPixelRatio": round(changed / (source.size[0] * source.size[1]), 6)}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("reference", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--output", type=Path, default=Path("build/reference-verification"))
    parser.add_argument("--all-pages", action="store_true", help="compare every page instead of the focused visual regression pages")
    parser.add_argument("--last-page", type=int, default=48, help="last reference page included in the module-only replica")
    parser.add_argument("--max-mae", type=float, help="fail if any compared page exceeds this mean absolute pixel error")
    parser.add_argument("--max-changed-ratio", type=float, help="fail if any compared page exceeds this changed-pixel ratio")
    arguments = parser.parse_args()
    output = arguments.output
    reference_dir = output / "reference"
    candidate_dir = output / "candidate"
    reference_dir.mkdir(parents=True, exist_ok=True)
    candidate_dir.mkdir(parents=True, exist_ok=True)

    reference_info = pdf_info(arguments.reference, arguments.last_page)
    candidate_info = pdf_info(arguments.candidate, arguments.last_page)
    pages = tuple(range(1, arguments.last_page + 1)) if arguments.all_pages else PAGES
    comparisons = {}
    for page in pages:
        source = render_page(arguments.reference, page, reference_dir)
        rendered = render_page(arguments.candidate, page, candidate_dir)
        comparisons[str(page)] = compare(source, rendered)
    report = {
        "reference": reference_info,
        "candidate": candidate_info,
        "targetPageCount": arguments.last_page,
        "pageCountMatches": int(reference_info.get("pages", 0)) >= arguments.last_page and candidate_info.get("pages") == arguments.last_page,
        "pageSizeMatches": page_sizes_match(reference_info.get("pageSizes", {}), candidate_info.get("pageSizes", {})),
        "pages": comparisons,
    }
    (output / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if not report["pageCountMatches"] or not report["pageSizeMatches"]:
        raise SystemExit(1)
    if arguments.max_mae is not None and any(page["mae"] is None or page["mae"] > arguments.max_mae for page in comparisons.values()):
        raise SystemExit(2)
    if arguments.max_changed_ratio is not None and any(page["changedPixelRatio"] is None or page["changedPixelRatio"] > arguments.max_changed_ratio for page in comparisons.values()):
        raise SystemExit(3)


def page_sizes_match(reference: object, candidate: object) -> bool:
    if not isinstance(reference, dict) or not isinstance(candidate, dict) or set(reference) != set(candidate):
        return False
    return all(abs(reference[page][index] - candidate[page][index]) < 0.1 for page in reference for index in (0, 1))


if __name__ == "__main__":
    main()
