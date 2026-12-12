// Render the editor's corner-marker markup with the real stylesheet so the CSS
// geometry can be checked in a browser. Fixture only; writes an HTML file.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const css = readFileSync("src/styles.css", "utf8");
const out = resolve("outputs/ui-smoke/marker-css");
mkdirSync(out, { recursive: true });

const markers: Array<[string, string]> = [
  ["none", ""],
  ["square-filled", "marker-square-filled"],
  ["square-outline", "marker-square-outline"],
  ["triangle-filled", "marker-triangle-filled"],
  ["triangle-outline", "marker-triangle-outline"],
  ["circle-filled", "marker-circle-filled"],
];

const row = (label: string, klass: string) => `
  <div class="row">
    <span class="row-label">${label}</span>
    <div class="paper-callout readAloud ${klass}">
      <span class="callout-markers" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
      <strong>朗读文本</strong>
    </div>
  </div>`;

writeFileSync(
  resolve(out, "markers.html"),
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>corner markers</title>
<style>${css}
 body { margin: 0; padding: 20px; background: #eef2f4; }
 .row { display: flex; align-items: center; gap: 18px; margin-bottom: 18px; }
 .row-label { width: 130px; font: 600 13px "Microsoft YaHei", sans-serif; color: #22323c; }
 .paper-callout { flex: 1; min-height: 74px; }
</style></head><body>
<p style="font:600 15px 'Microsoft YaHei',sans-serif;color:#22323c;margin:0 0 16px">
  编辑器角标（chamfer 倒角：直角朝外、两直角边沿边框）</p>
${markers.map(([label, klass]) => row(label, klass)).join("")}
</body></html>`,
);
console.log(resolve(out, "markers.html"));
