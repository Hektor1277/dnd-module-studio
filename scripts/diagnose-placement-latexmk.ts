// Definitive A/B for the over-tall component placement rule, using latexmk
// (the multi-pass path the project actually ships with) instead of a single
// xelatex pass, which was shown to be non-reproducible.
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dirname, "..");
const work = join(root, "build", "agent-ab-latexmk");
rmSync(work, { recursive: true, force: true });

const sty = readFileSync(join(root, "themes", "storm-isle", "dnd-module.sty"));
const cases: Record<string, string> = {
  "P1-callout+stat": join(root, "build", "agent-compact-root", "P1_long_callout_long_stat__columnTail", "main.tex"),
  "P2-stat-only": join(root, "build", "agent-compact-root", "P2_long_stat_only__columnTail", "main.tex"),
  "P3-callout-only": join(root, "build", "agent-compact-root", "P3_long_callout_only__columnTail", "main.tex"),
};
// The freshPage counterpart of the same document, for the case that matters.
const freshCounterpart = join(root, "build", "agent-compact-root", "P1_long_callout_long_stat__freshPage", "main.tex");

const REPEATS = 3;
const rows: Array<Record<string, unknown>> = [];

function run(label: string, texPath: string): void {
  if (!existsSync(texPath)) return;
  const src = readFileSync(texPath);
  for (let i = 1; i <= REPEATS; i++) {
    const dir = join(work, `${label}-r${i}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "main.tex"), src);
    writeFileSync(join(dir, "dnd-module.sty"), sty);
    // latexmk -xelatex performs the multiple passes TeX needs to settle.
    const r = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "main.tex"], {
      cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
    });
    const log = existsSync(join(dir, "main.log")) ? readFileSync(join(dir, "main.log"), "utf8") : "";
    const sizes = (log.match(/Overfull \\vbox \(([0-9.]+)pt/g) ?? []).map((m) => Number(/\(([0-9.]+)pt/.exec(m)[1]));
    let pages = "-";
    if (existsSync(join(dir, "main.pdf"))) {
      const info = spawnSync("pdfinfo", [join(dir, "main.pdf")], { encoding: "utf8" });
      pages = /Pages:\s*(\d+)/.exec(info.stdout ?? "")?.[1] ?? "?";
    }
    rows.push({
      label,
      run: i,
      exit: r.status,
      vbox: sizes.length,
      maxPt: sizes.length ? Math.max(...sizes).toFixed(2) : "",
      pages,
    });
  }
}

for (const [name, path] of Object.entries(cases)) run(`${name}__columnTail`, path);
run("P1-callout+stat__freshPage", freshCounterpart);

const pad = (s: unknown, n: number) => String(s).padEnd(n);
console.log(`${pad("variant", 30)}${pad("run", 5)}${pad("exit", 6)}${pad("vbox", 6)}${pad("maxPt", 10)}${pad("pages", 7)}`);
for (const r of rows) {
  console.log(`${pad(r.label, 30)}${pad(r.run, 5)}${pad(r.exit, 6)}${pad(r.vbox, 6)}${pad(r.maxPt, 10)}${pad(r.pages, 7)}`);
}
console.log("\nsummary:");
const byLabel = new Map<string, string[]>();
for (const r of rows) {
  const key = String(r.label);
  if (!byLabel.has(key)) byLabel.set(key, []);
  byLabel.get(key)!.push(`${r.vbox}/${r.pages}`);
}
for (const [label, values] of byLabel) {
  const unique = [...new Set(values)];
  console.log(`  ${pad(label, 30)}${values.join("  ")}   ${unique.length === 1 ? "stable" : "UNSTABLE"}`);
}
