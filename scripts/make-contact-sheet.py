from pathlib import Path
from PIL import Image, ImageDraw
import sys

root = Path(sys.argv[1])
output = Path(sys.argv[2])
pages = sorted(root.glob("page-*.png"))
if not pages:
    raise SystemExit("no page images")
thumbs = []
for index, path in enumerate(pages, 1):
    image = Image.open(path).convert("RGB")
    image.thumbnail((300, 424))
    canvas = Image.new("RGB", (320, 460), "white")
    canvas.paste(image, ((320 - image.width) // 2, 10))
    ImageDraw.Draw(canvas).text((12, 438), f"Page {index}", fill="black")
    thumbs.append(canvas)
columns = 4
rows = (len(thumbs) + columns - 1) // columns
sheet = Image.new("RGB", (columns * 320, rows * 460), "#dddddd")
for index, image in enumerate(thumbs):
    sheet.paste(image, ((index % columns) * 320, (index // columns) * 460))
sheet.save(output)
