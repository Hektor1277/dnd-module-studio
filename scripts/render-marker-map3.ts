// Minimal, robust corner-mapping sheet: four complete boxes, each printed once with
// all four marker corners visible, plus an index drawn next to every corner.
// Fixture only; writes under outputs/.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const css = readFileSync("src/styles.css", "utf8");
const out = resolve("outputs/ui-smoke/marker-map");
mkdirSync(out, { recursive: true });

const markers = '<span class="callout-markers" aria-hidden="true"><i></i><i></i><i></i><i></i></span>';

// One box, four index labels placed next to the four corners.
const box = `
  <div class="wrap">
    <span class="ix i1">#1</span>
    <span class="ix i2">#2</span>
    <div class="paper-callout readAloud marker-triangle-filled">${markers}<strong>朗读文本</strong></div>
    <span class="ix i3">#3</span>
    <span class="ix i4">#4</span>
  </div>`;

writeFileSync(
  resolve(out, "map3.html"),
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>corner map 3</title>
<style>${css}
  body { margin: 0; padding: 26px 30px 40px; background: #fff; color: #111; font-family: "Microsoft YaHei", sans-serif; }
  h2, p, td, th, code, b, span { color: #111 !important; }
  h2 { color: #111 !important; }
  h2 { margin: 0 0 8px; font-size: 17px; }
  .lead { margin: 0 0 20px; font-size: 13px; color: #555; line-height: 1.8; }
  .wrap { position: relative; width: 340px; margin: 0 0 74px 62px; }
  .wrap .paper-callout { width: 340px; min-height: 96px; margin: 0; }
  .ix { position: absolute; font: 700 15px/1 "Microsoft YaHei", sans-serif; color: #d00; }
  .i1 { top: -22px; left: -54px; }
  .i2 { top: -22px; right: -54px; }
  .i3 { bottom: -22px; left: -54px; }
  .i4 { bottom: -22px; right: -54px; }
  table { border-collapse: collapse; margin-top: 8px; font-size: 13px; }
  th, td { padding: 6px 14px; border: 1px solid #ccd; text-align: left; }
  th { background: #eef2f5; }
</style></head><body>

<h2>四个角标元素在方框中的实际位置</h2>
<p class="lead">每个 # 号是代码里 <code>callout-markers</code> 的<b>第几个子元素</b>（第 n 个 &lt;i&gt;）。下表是实际渲染出来的位置。</p>
${box}
<table>
  <tr><th>元素</th><th>实际所在位置</th><th>形状（直角朝哪、斜边朝哪）</th></tr>
  <tr><td>#1</td><td>左上角 A</td><td>直角贴左上角，两条直角边沿上边框与左边框，斜边朝右下（向内）</td></tr>
  <tr><td>#2</td><td>右上角 B</td><td>直角贴右上角，两条直角边沿上边框与右边框，斜边朝左下（向内）</td></tr>
  <tr><td>#3</td><td>左下角 C</td><td>直角贴左下角，两条直角边沿下边框与左边框，斜边朝右上（向内）</td></tr>
  <tr><td>#4</td><td>右下角 D</td><td>直角贴右下角，两条直角边沿下边框与右边框，斜边朝左上（向内）</td></tr>
</table>

<p class="lead" style="margin-top:22px">若上表与实际不符，请告诉我正确的对应关系（例如「#1 应在 B」）。<br>
若上表与实际相符，但整体看起来仍不对，请指出<b>具体哪个角的形状</b>要改成什么样。</p>

</body></html>`,
);
console.log(resolve(out, "map3.html"));
