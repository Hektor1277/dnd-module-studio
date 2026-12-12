import { deflateSync, inflateSync } from "node:zlib";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { assetFileName, createImageBlock, starterProject } from "../src/model";
import { renderProject } from "../src/renderer";

type Rgba = [number, number, number, number];

const outputDir = resolve("build/image-alpha");

const renderedPath = resolve(outputDir, "alpha-rendered.png");
const evidencePath = resolve("outputs/ui-smoke/image-alpha.png");

function crc32(bytes: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  }
  return (value ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = Buffer.from(type, "ascii");
  const body = Buffer.concat([typeBytes, Buffer.from(data)]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body), 0);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  return Buffer.concat([length, body, checksum]);
}

function makeAlphaPng(width: number, height: number): { png: Buffer; alphaValues: number[] } {
  const pixels: Rgba[][] = [];
  const alphaValues: number[] = [];
  for (let y = 0; y < height; y += 1) {
    const row: Rgba[] = [];
    for (let x = 0; x < width; x += 1) {
      // Four quadrants deliberately exercise transparent, partial and opaque alpha.
      const quadrant = (x < width / 2 ? 0 : 1) + (y < height / 2 ? 0 : 2);
      const pixel: Rgba = quadrant === 0 ? [128, 18, 47, 255]
        : quadrant === 1 ? [182, 140, 58, 128]
          : quadrant === 2 ? [56, 83, 95, 0]
            : [38, 55, 64, 255];
      row.push(pixel);
      alphaValues.push(pixel[3]);
    }
    pixels.push(row);
  }
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (width * 4 + 1)] = 0;
    for (let x = 0; x < width; x += 1) raw.set(pixels[y][x], y * (width * 4 + 1) + 1 + x * 4);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // 8 bits per RGBA channel
  header[9] = 6; // color type 6: truecolor + alpha
  const png = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return { png, alphaValues };
}

function command(name: string, args: string[], cwd = outputDir): string {
  const result = spawnSync(name, args, { cwd, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`${name} ${args.join(" ")} failed:\n${result.stdout ?? ""}\n${result.stderr ?? ""}`);
  return `${result.stdout ?? ""}${result.stderr ?? ""}`;
}

function inspectRenderedPng(path: string): { uniqueColors: Set<string>; pixels: number } {
  const bytes = readFileSync(path);
  const signature = Buffer.from("89504e470d0a1a0a", "hex");
  if (!bytes.subarray(0, 8).equals(signature)) throw new Error("Rendered evidence is not a PNG");
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat: Buffer[] = [];
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === "IHDR") { width = data.readUInt32BE(0); height = data.readUInt32BE(4); bitDepth = data[8]; colorType = data[9]; }
    if (type === "IDAT") idat.push(data);
  }
  if (bitDepth !== 8 || colorType !== 2) throw new Error(`Expected 8-bit RGB rendered PNG, got depth=${bitDepth} type=${colorType}`);
  const decoded = inflateSync(Buffer.concat(idat));
  const bytesPerPixel = 3;
  const rowBytes = width * bytesPerPixel;
  const previous = Buffer.alloc(rowBytes);
  const colors = new Set<string>();
  let cursor = 0;
  const paeth = (left: number, up: number, upperLeft: number): number => {
    const estimate = left + up - upperLeft;
    const leftDistance = Math.abs(estimate - left);
    const upDistance = Math.abs(estimate - up);
    const upperLeftDistance = Math.abs(estimate - upperLeft);
    return leftDistance <= upDistance && leftDistance <= upperLeftDistance ? left : upDistance <= upperLeftDistance ? up : upperLeft;
  };
  for (let y = 0; y < height; y += 1) {
    const filter = decoded[cursor++];
    const row = Buffer.from(decoded.subarray(cursor, cursor + rowBytes));
    cursor += rowBytes;
    if (filter === 1) for (let i = 0; i < row.length; i += 1) row[i] = (row[i] + (i >= bytesPerPixel ? row[i - bytesPerPixel] : 0)) & 255;
    else if (filter === 2) for (let i = 0; i < row.length; i += 1) row[i] = (row[i] + previous[i]) & 255;
    else if (filter === 3) for (let i = 0; i < row.length; i += 1) row[i] = (row[i] + Math.floor(((i >= bytesPerPixel ? row[i - bytesPerPixel] : 0) + previous[i]) / 2)) & 255;
    else if (filter === 4) for (let i = 0; i < row.length; i += 1) row[i] = (row[i] + paeth(i >= bytesPerPixel ? row[i - bytesPerPixel] : 0, previous[i], i >= bytesPerPixel ? previous[i - bytesPerPixel] : 0)) & 255;
    else if (filter !== 0) throw new Error(`Unsupported PNG filter ${filter}`);
    for (let i = 0; i < row.length; i += 3) colors.add(`${row[i]},${row[i + 1]},${row[i + 2]}`);
    row.copy(previous);
  }
  return { uniqueColors: colors, pixels: width * height };
}

const fixture = makeAlphaPng(160, 96);
if (!fixture.alphaValues.includes(0) || !fixture.alphaValues.includes(128) || !fixture.alphaValues.includes(255)) {
  throw new Error("Alpha fixture does not contain transparent, partial and opaque pixels");
}
mkdirSync(resolve(outputDir, "assets"), { recursive: true });


const asset = { id: "alpha-grid", name: "alpha-grid.png", mimeType: "image/png", dataUrl: `data:image/png;base64,${fixture.png.toString("base64")}` };
const project = structuredClone(starterProject);
project.title = "透明 PNG Alpha 验收";
project.settings = { ...project.settings, twoColumn: false, includeTableOfContents: false };
project.assets = [asset];
writeFileSync(resolve(outputDir, "assets", assetFileName(asset, 0)), fixture.png);
project.chapters = [{ id: "alpha", title: "透明图层", blocks: [
  { id: "intro", type: "paragraph", text: "透明区域应显示页面底色，半透明区域应与页面底色混合，实色区域应保持可见。" },
  { ...createImageBlock(asset.id, "透明与半透明区域", "page-top"), fit: "contain", edgeStyle: "none", maxHeight: 90, caption: "RGBA alpha fixture" },
] }];
writeFileSync(resolve(outputDir, "main.tex"), renderProject(project), "utf8");
writeFileSync(resolve(outputDir, "project.json"), JSON.stringify(project, null, 2), "utf8");
writeFileSync(resolve(outputDir, "dnd-module.sty"), readFileSync("themes/storm-isle/dnd-module.sty"));

command("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"]);
const log = readFileSync(resolve(outputDir, "main.log"), "utf8");
if (/Overfull \\[hv]box/.test(log)) throw new Error("Transparent image fixture overflowed the page");
const imageList = command("pdfimages", ["-list", "main.pdf"]);
const softMaskRow = imageList.split(/\r?\n/).find((line) => /\bsmask\b/i.test(line));
if (!softMaskRow) throw new Error(`PDF does not contain an alpha soft mask:\n${imageList}`);
const imagePage = Number(softMaskRow.trim().split(/\s+/)[0]);
if (!Number.isInteger(imagePage) || imagePage < 1) throw new Error(`Cannot determine the alpha image page from pdfimages output: ${softMaskRow}`);

command("pdftoppm", ["-f", String(imagePage), "-l", String(imagePage), "-singlefile", "-r", "96", "-png", "main.pdf", renderedPath.replace(/\.png$/, "")]);
const rendered = inspectRenderedPng(renderedPath);
// The half-alpha quadrant is blended with the white page by the PDF renderer.
const expectedColors = ["128,18,47", "218,197,156", "38,55,64"];
const hasRenderedColor = (expected: string): boolean => {
  const [red, green, blue] = expected.split(",").map(Number);
  return [...rendered.uniqueColors].some((color) => {
    const [actualRed, actualGreen, actualBlue] = color.split(",").map(Number);
    return Math.max(Math.abs(actualRed - red), Math.abs(actualGreen - green), Math.abs(actualBlue - blue)) <= 3;
  });
};
const visibleColors = expectedColors.filter(hasRenderedColor);
if (visibleColors.length < expectedColors.length) throw new Error(`Rendered alpha evidence is missing expected colors: ${visibleColors.join(", ")}`);
mkdirSync(resolve("outputs/ui-smoke"), { recursive: true });
writeFileSync(evidencePath, readFileSync(renderedPath));
writeFileSync(resolve(outputDir, "pdfimages-list.txt"), imageList, "utf8");
writeFileSync(resolve(outputDir, "alpha-summary.json"), JSON.stringify({
  fixture: { width: 160, height: 96, alphaValues: [0, 128, 255] },
  pdf: { imagePage, softMask: true, visibleFixtureColors: visibleColors },
  renderedEvidence: { build: renderedPath, uiSmoke: evidencePath },
}, null, 2), "utf8");
console.log(`Transparent PNG alpha validation passed: ${resolve(outputDir, "main.pdf")}`);
console.log(`Rendered evidence: ${renderedPath}`);
