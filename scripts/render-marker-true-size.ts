// Marker parity at TRUE paper size, with no display scaling in the way.
//
// ScaledPaper shrinks the preview by (pane width / page width), which made the
// earlier comparison misleading. This fixture lays the callout out flat at exact
// paper width in CSS px, so 1 CSS px == 1 pt and the numbers can be compared with
// the PDF directly.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const css = readFileSync("src/styles.css", "utf8");
const out = resolve("outputs/ui-smoke/marker-parity");
mkdirSync(out, { recursive: true });

// A4 content width at 54pt margins: 595.28 - 108 = 487.28pt.
const CONTENT = 487.28;

const box = (label: string, klass: string, height = 90) => `
  <div class="row">
    <span class="lbl">${label}</span>
    <div class="paper-callout readAloud ${klass}" style="width:${CONTENT}px;min-height:${height}px">
      <span class="callout-markers" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
      <span class="callout-kind">Read Aloud</span><strong>朗读文本</strong>
    </div>
  </div>`;

writeFileSync(
  resolve(out, "true-size.html"),
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>true size</title>
<style>${css}
  html, body { margin: 0; padding: 0; background: #fff; }
  body { color: #111; font-family: "Microsoft YaHei", sans-serif; }
  .row { position: relative; margin: 0; padding: 0; }
  .lbl { display: block; padding: 4px 0 0 2px; font-size: 9px; color: #333; }
  .paper-callout { margin: 0 !important; }
</style></head><body>
${box("A none", "")}
${box("B triangle-filled", "marker-triangle-filled")}
${box("C triangle-outline", "marker-triangle-outline")}
</body></html>`,
);
console.log(resolve(out, "true-size.html"));
