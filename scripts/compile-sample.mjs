import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const outputDir = resolve(root, "build", "sample");
mkdirSync(outputDir, { recursive: true });
const source = readFileSync(resolve(root, "examples", "starter", "main.tex"), "utf8");
const texPath = resolve(outputDir, "main.tex");
writeFileSync(texPath, source, "utf8");
copyFileSync(resolve(root, "themes", "storm-isle", "dnd-module.sty"), resolve(outputDir, "dnd-module.sty"));
const result = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "-outdir=" + outputDir, texPath], { cwd: root, encoding: "utf8" });
process.stdout.write(result.stdout || "");
process.stderr.write(result.stderr || "");
if (result.status !== 0) {
  console.error("XeLaTeX 编译失败。请确认 latexmk 和 XeLaTeX 已加入 PATH。");
  process.exit(result.status ?? 1);
}
console.log(`PDF 已生成：${resolve(outputDir, "main.pdf")}`);
