import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { assetFileName } from "../src/model";
import { renderProject } from "../src/renderer";
import type { Project } from "../src/model";

const projectPath = resolve(process.argv[2] ?? "examples/stormwreck-replica/private/reference-project.json");
const outputDir = resolve(process.argv[3] ?? "build/reference-project");
const project = JSON.parse(readFileSync(projectPath, "utf8")) as Project;
mkdirSync(resolve(outputDir, "assets"), { recursive: true });
writeFileSync(resolve(outputDir, "main.tex"), renderProject(project), "utf8");
writeFileSync(resolve(outputDir, "dnd-module.sty"), readFileSync(resolve("themes/storm-isle/dnd-module.sty")));
for (const [index, asset] of project.assets.entries()) {
  const [, payload] = asset.dataUrl.split(",");
  if (payload) writeFileSync(resolve(outputDir, "assets", assetFileName(asset, index)), Buffer.from(payload, "base64"));
}
const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: outputDir, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
process.stdout.write(result.stdout ?? "");
process.stderr.write(result.stderr ?? "");
if (result.status !== 0) process.exit(result.status ?? 1);
console.log(`compiled ${project.chapters.length} chapters to ${resolve(outputDir, "main.pdf")}`);
