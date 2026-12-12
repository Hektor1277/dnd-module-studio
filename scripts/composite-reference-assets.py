"""Compose PDF RGB image streams and soft masks for local reference fixtures.

The input directory is intentionally ignored by Git because it may contain
copyrighted source material. This script only creates local RGBA PNGs.
"""

from __future__ import annotations

import argparse
import re
from pathlib import Path

from PIL import Image


NAME_PATTERN = re.compile(r"^(asset-(?P<page>\d{3})-(?P<index>\d+))\.(?P<extension>jpg|png)$", re.I)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("images", type=Path)
    arguments = parser.parse_args()
    images_dir = arguments.images
    entries = []
    for path in images_dir.iterdir():
        match = NAME_PATTERN.match(path.name)
        if match:
            entries.append((int(match.group("page")), int(match.group("index")), path, match.group("extension").lower()))
    entries.sort()

    for position, (page, index, image_path, extension) in enumerate(entries[:-1]):
        next_page, next_index, mask_path, next_extension = entries[position + 1]
        if extension != "jpg" or next_extension != "png" or page != next_page or next_index != index + 1:
            continue
        rgb = Image.open(image_path).convert("RGBA")
        mask = Image.open(mask_path).convert("L")
        if rgb.size != mask.size:
            continue
        rgb.putalpha(mask)
        rgb.save(image_path.with_name(f"{image_path.stem}-rgba.png"), "PNG", optimize=True)


if __name__ == "__main__":
    main()
