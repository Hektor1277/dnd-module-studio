import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { renderProject } from "../src/renderer";
import { starterProject } from "../src/model";

const root = resolve("build/layout-matrix");
const cases = [
  { name: "a4-zh", pageSize: "A4" as const, language: "zh-CN" as const },
  { name: "a4-en", pageSize: "A4" as const, language: "en-US" as const },
  { name: "letter-zh", pageSize: "letter" as const, language: "zh-CN" as const },
  { name: "letter-en", pageSize: "letter" as const, language: "en-US" as const },
];
mkdirSync(root, { recursive: true });
for (const item of cases) {
  const outputDir = resolve(root, item.name);
  mkdirSync(outputDir, { recursive: true });
  const project = structuredClone(starterProject);
  project.id = `layout-${item.name}`;
  project.settings.pageSize = item.pageSize;
  project.settings.language = item.language;
  project.title = item.language === "en-US" ? "Stormbay Embers" : "风暴湾的余烬";
  project.subtitle = item.language === "en-US" ? "Layout Matrix" : "排版矩阵";
  writeFileSync(resolve(outputDir, "main.tex"), renderProject(project), "utf8");
  writeFileSync(resolve(outputDir, "dnd-module.sty"), readFileSync(resolve("themes/storm-isle/dnd-module.sty")));
  const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: outputDir, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  process.stdout.write(result.stdout ?? "");
  process.stderr.write(result.stderr ?? "");
  if (result.status !== 0) process.exit(result.status ?? 1);
  const info = spawnSync("pdfinfo", ["main.pdf"], { cwd: outputDir, encoding: "utf8" });
  const pages = info.stdout?.match(/^Pages:\s+(\d+)/m)?.[1] ?? "?";
  const size = info.stdout?.match(/^Page size:\s+(.+)$/m)?.[1] ?? "unknown";
  console.log(`${item.name}: ${pages} page(s), ${size}`);
}
