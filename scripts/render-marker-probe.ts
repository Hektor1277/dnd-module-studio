// Precise corner-marker probe for the editor's stylesheet.
//
// Renders one callout per marker style inside a stage whose grid lines are drawn
// exactly at the callout's border-box edges, so marker alignment can be read off
// a screenshot without guessing where the frame is.
// Fixture only; writes an HTML file under outputs/.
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

const panels = markers.map(([label, klass]) => `
  <figure class="probe">
    <figcaption>${label}</figcaption>
    <div class="stage">
      <div class="paper-callout readAloud ${klass}">
        <span class="callout-markers" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
        <strong>朗读文本</strong>
      </div>
    </div>
  </figure>`).join("");

writeFileSync(
  resolve(out, "marker-probe.html"),
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>marker probe</title>
<style>${css}
  body { margin: 0; padding: 18px; background: #eef2f4; font-family: "Microsoft YaHei", sans-serif; }
  .probe { margin: 0 0 18px; }
  .probe figcaption { margin-bottom: 5px; color: #22323c; font-size: 12px; font-weight: 600; }
  /* The stage is sized to the callout's border box and draws its own outline on
     top of the callout's border, so any marker ink outside the outline is a
     misalignment rather than a rendering artefact. */
  .stage { position: relative; width: 300px; }
  .paper-callout { min-height: 46px; margin: 0; }
  .stage::after { position: absolute; inset: 0; content: ""; outline: 1px solid #ff0000; pointer-events: none; }
</style></head><body>
${panels}
</body></html>`,
);
console.log(resolve(out, "marker-probe.html"));
