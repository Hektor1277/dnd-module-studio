// Side-by-side marker check: the editor/paper preview markup rendered with the real
// stylesheet, laid out so it can be compared against the compiled PDF at the same
// nominal width. Fixture only; writes under outputs/.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const css = readFileSync("src/styles.css", "utf8");
const out = resolve("outputs/ui-smoke/marker-parity");
mkdirSync(out, { recursive: true });

const styles: Array<[string, string]> = [
  ["none", ""],
  ["triangle-filled", "marker-triangle-filled"],
  ["triangle-outline", "marker-triangle-outline"],
  ["square-filled", "marker-square-filled"],
  ["circle-filled", "marker-circle-filled"],
];

const boxes = styles.map(([label, klass]) => `
  <section>
    <h3>${label}</h3>
    <div class="paper-callout readAloud ${klass}">
      <span class="callout-markers" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
      <span class="callout-kind">Read Aloud</span>
      <strong>朗读文本</strong>
      <span>海浪在礁石间缓慢退去，灯塔的火光照亮了一条通往悬崖的窄路。</span>
    </div>
  </section>`).join("");

writeFileSync(
  resolve(out, "preview.html"),
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>marker parity</title>
<style>${css}
  body { margin: 0; padding: 16px; background: #fff; width: 300px; font-family: "Microsoft YaHei", sans-serif; }
  h3 { margin: 0 0 4px; font-size: 10px; color: #444; font-weight: 600; }
  section { margin-bottom: 14px; }
  .paper-callout { width: 268px; }
</style></head><body>
${boxes}
</body></html>`,
);
console.log(resolve(out, "preview.html"));
