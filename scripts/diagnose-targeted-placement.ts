// Can the overflow be fixed while keeping the compact flow?
//
// columnTail stably overflows (98.18pt) when an over-tall callout AND an
// over-tall stat block both split in the same column flow; freshPage stably does
// not. This tests a targeted rule: break to a fresh page only for the over-tall
// stat block (the component whose tcolorbox cannot break cleanly in multicols),
// leaving an over-tall callout in the flow. Compilation uses latexmk, the
// multi-pass path the project ships with, because a single xelatex pass is not
// reproducible.
import { mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dirname, "..");
const work = join(root, "build", "agent-targeted");
rmSync(work, { recursive: true, force: true });
const sty = readFileSync(join(root, "themes", "storm-isle", "dnd-module.sty"));
const crlf = "\r\n";

const BREAK = ["\\end{multicols}", "\\begin{multicols}{2}", "\\clearpage"].join(crlf) + crlf;

/** Insert a fresh-page break before the stat block only. */
function breakBeforeStat(tex: string): string {
  return tex.replace("\\DNDKeepIfFits{stat}{\\DNDStatBegin", BREAK + "\\DNDKeepIfFits{stat}{\\DNDStatBegin");
}
/** Insert a fresh-page break before the callout only. */
function breakBeforeCallout(tex: string): string {
  return tex.replace(/(\\DNDKeepIfFits\{dnd\w+\}\{)/g, BREAK + "$1");
}

const sources: Record<string, string> = {
  "A-callout+stat": readFileSync(join(root, "build", "agent-compact-root", "P1_long_callout_long_stat__columnTail", "main.tex"), "utf8"),
  "B-stat-only": readFileSync(join(root, "build", "agent-compact-root", "P2_long_stat_only__columnTail", "main.tex"), "utf8"),
  "C-callout-only": readFileSync(join(root, "build", "agent-compact-root", "P3_long_callout_only__columnTail", "main.tex"), "utf8"),
};

const variants: Record<string, (tex: string) => string> = {
  "flow-asis": (t) => t,
  "break-before-stat": breakBeforeStat,
  "break-before-callout": breakBeforeCallout,
  "break-both": (t) => breakBeforeStat(breakBeforeCallout(t)),
};

const REPEATS = 3;
const rows: Array<Record<string, unknown>> = [];

for (const [caseName, source] of Object.entries(sources)) {
  for (const [variantName, transform] of Object.entries(variants)) {
    const tex = transform(source);
    for (let i = 1; i <= REPEATS; i++) {
      const dir = join(work, `${caseName}__${variantName}__r${i}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "main.tex"), tex, "utf8");
      writeFileSync(join(dir, "dnd-module.sty"), sty);
      spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "main.tex"], {
        cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
      });
      const log = existsSync(join(dir, "main.log")) ? readFileSync(join(dir, "main.log"), "utf8") : "";
      const sizes = (log.match(/Overfull \\vbox \(([0-9.]+)pt/g) ?? []).map((m) => Number(/\(([0-9.]+)pt/.exec(m)[1]));
      let pages = "-";
      if (existsSync(join(dir, "main.pdf"))) {
        const info = spawnSync("pdfinfo", [join(dir, "main.pdf")], { encoding: "utf8" });
        pages = /Pages:\s*(\d+)/.exec(info.stdout ?? "")?.[1] ?? "?";
      }
      rows.push({ case: caseName, variant: variantName, run: i, vbox: sizes.length, maxPt: sizes.length ? Math.max(...sizes).toFixed(2) : "", pages });
    }
  }
}

const byKey = new Map<string, string[]>();
for (const r of rows) {
  const key = `${r.case} | ${r.variant}`;
  if (!byKey.has(key)) byKey.set(key, []);
  byKey.get(key)!.push(`${r.vbox}/${r.pages}`);
}
const pad = (s: string, n: number) => s.padEnd(n);
console.log(`${pad("case | variant", 42)}${pad("runs (vbox/pages)", 22)}stability`);
for (const [key, values] of byKey) {
  const unique = [...new Set(values)];
  console.log(`${pad(key, 42)}${pad(values.join(" "), 22)}${unique.length === 1 ? "stable" : "UNSTABLE"}`);
}
