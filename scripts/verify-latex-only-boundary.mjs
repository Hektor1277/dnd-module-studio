import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.cwd();
const forbidden = /html-paged|compile_html_pdf|html-renderer|htmlPaged|DND_HTML_BROWSER/;
const roots = ["src", "src-tauri", "scripts", ".github"];
const ignored = new Set(["src/html-renderer.ts", "src/components/htmlPagedBackend.ts", "src/components/htmlPagedFonts.ts"]);
ignored.add("scripts/verify-latex-only-boundary.mjs");
const failures = [];

function walk(path) {
  for (const name of readdirSync(path)) {
    const full = join(path, name);
    const rel = relative(root, full).replaceAll("\\", "/");
    if (ignored.has(rel)) continue;
    const info = statSync(full);
    if (info.isDirectory()) walk(full);
    else if (/\.(ts|tsx|rs|mjs|js|yml|yaml|json)$/.test(name)) {
      const text = readFileSync(full, "utf8");
      if (forbidden.test(text)) failures.push(rel);
    }
  }
}

for (const path of roots) walk(join(root, path));
if (failures.length) {
  console.error(`LaTeX-only boundary failed:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("LaTeX-only boundary passed: no deprecated HTML backend references in product sources.");
