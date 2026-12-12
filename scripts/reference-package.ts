import JSZip from "jszip";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { assetFileName } from "../src/model";
import type { Project } from "../src/model";

export interface ReferencePackageResult {
  /** Absolute path of the written `.dndproj` archive. */
  output: string;
  chapters: number;
  assets: number;
  bytes: number;
}

/**
 * Package a source-positioned reference project into the editor's `.dndproj`
 * archive format. The archive layout mirrors `exportProject` in
 * `scripts/../src/storage.ts`: `project.json` with an `assetManifest`, one JSON
 * file per chapter, and the referenced assets under `assets/`.
 *
 * The resulting archive contains copyrighted reference material when the input
 * is the private reference project. Write it only below a Git-ignored path and
 * never commit it.
 */
export async function packageReferenceProject(inputPath: string, outputPath: string): Promise<ReferencePackageResult> {
  const project = JSON.parse(readFileSync(inputPath, "utf8")) as Project;

  const assetPaths = project.assets.map((asset, index) => "assets/" + assetFileName(asset, index));
  const assetManifest = project.assets.map((asset, index) => ({
    id: asset.id,
    name: asset.name,
    mimeType: asset.mimeType,
    path: assetPaths[index],
  }));

  const zip = new JSZip();
  zip.file("project.json", JSON.stringify({ ...project, chapters: undefined, assets: undefined, assetManifest }, null, 2));
  project.chapters.forEach((chapter, index) => {
    zip.file("chapters/" + String(index + 1).padStart(3, "0") + "-chapter.json", JSON.stringify(chapter, null, 2));
  });
  project.assets.forEach((asset, index) => {
    const payload = asset.dataUrl.split(",", 2)[1];
    if (payload) zip.file(assetPaths[index], payload, { base64: true });
  });
  zip.file(
    "README.txt",
    "D&D Module Studio local reference archive. It contains copyrighted reference text and images extracted from a privately owned PDF; keep it local and never redistribute it.",
  );

  mkdirSync(dirname(outputPath), { recursive: true });
  const buffer = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
  writeFileSync(outputPath, buffer);
  return { output: outputPath, chapters: project.chapters.length, assets: project.assets.length, bytes: buffer.byteLength };
}
