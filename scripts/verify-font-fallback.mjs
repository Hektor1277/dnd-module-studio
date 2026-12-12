import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const style = readFileSync(resolve("themes/storm-isle/dnd-module.sty"), "utf8");
const required = ["DengXian", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC", "SimHei", "Candara Light", "Arial", "Times New Roman", "Times"];
const missing = required.filter((font) => !style.includes(font));
if (missing.length) {
  console.error(`font fallback chain is incomplete: ${missing.join(", ")}`);
  process.exit(1);
}
const warnings = (style.match(/PackageWarningNoLine\{dnd-module\}/g) ?? []).length;
if (warnings < 2) {
  console.error("font fallback diagnostics are missing package warnings");
  process.exit(1);
}
console.log(`font fallback chain verified (${required.length} names, ${warnings} diagnostic branches)`);
