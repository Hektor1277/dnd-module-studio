// Corner-marker identification sheet.
//
// Renders the four marker elements twice:
//   * a clean box with each corner labelled by POSITION (A/B/C/D)
//   * each of the four DOM children isolated and enlarged, labelled by INDEX (1-4)
// so the correct child-index-to-corner mapping can be reported back rather than
// inferred.
// Fixture only; writes under outputs/.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const css = readFileSync("src/styles.css", "utf8");
const out = resolve("outputs/ui-smoke/marker-map");
mkdirSync(out, { recursive: true });

const markers = '<span class="callout-markers" aria-hidden="true"><i></i><i></i><i></i><i></i></span>';

// One isolated child per swatch: only nth-child(n) is kept visible.
const swatches = [1, 2, 3, 4].map((n) => `
  <figure class="swatch" data-only="${n}">
    <figcaption>角标 #${n}　　第 ${n} 个子元素</figcaption>
    <div class="stage">
      <div class="paper-callout readAloud marker-triangle-filled">
        ${markers}
      </div>
    </div>
  </figure>`).join("");

writeFileSync(
  resolve(out, "map.html"),
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>corner map</title>
<style>${css}
  body { margin: 0; padding: 20px; background: #fff; font-family: "Microsoft YaHei", sans-serif; }
  h2 { margin: 0 0 4px; font-size: 15px; }
  p.lead { margin: 0 0 16px; font-size: 12px; color: #555; }
  .stage { position: relative; width: 300px; }
  .paper-callout { width: 300px; min-height: 80px; margin: 0; }

  /* Position reference box: labels sit OUTSIDE the box at each corner. */
  .refbox { position: relative; width: 300px; height: 110px; margin: 34px 0 24px; }
  .refbox .paper-callout { position: absolute; inset: 0; }
  .refbox .tag { position: absolute; font: 700 15px/1 "Microsoft YaHei", sans-serif; color: #b00; }
  .refbox .tag.a { top: -26px; left: -6px; }
  .refbox .tag.b { top: -26px; right: -6px; }
  .refbox .tag.c { bottom: -26px; left: -6px; }
  .refbox .tag.d { bottom: -26px; right: -6px; }

  /* Isolated children: hide all but one, and show it at 6x. */
  .swatch { margin: 0 0 18px; }
  .swatch figcaption { margin-bottom: 6px; font: 600 13px "Microsoft YaHei", sans-serif; }
  .swatch .stage { transform: scale(3); transform-origin: 0 0; margin-bottom: 190px; margin-left: 70px; }
  .swatch[data-only="1"] .callout-markers i:nth-child(n+2) { display: none; }
  .swatch[data-only="2"] .callout-markers i:nth-child(1),
  .swatch[data-only="2"] .callout-markers i:nth-child(n+3) { display: none; }
  .swatch[data-only="3"] .callout-markers i:nth-child(-n+2),
  .swatch[data-only="3"] .callout-markers i:nth-child(4) { display: none; }
  .swatch[data-only="4"] .callout-markers i:nth-child(-n+3) { display: none; }
</style></head><body>

<h2>一、方框四角编号（请记住 A/B/C/D 分别在哪里）</h2>
<p class="lead">这是一个普通方框，四个红字标出四个角的编号。角标就应当放在这四个位置上。</p>
<div class="refbox">
  <div class="paper-callout readAloud"><span class="callout-kind">Read Aloud</span><strong>朗读文本</strong></div>
  <span class="tag a">A</span><span class="tag b">B</span>
  <span class="tag c">C</span><span class="tag d">D</span>
</div>

<h2>二、四个角标元素（按代码中的顺序编号 1–4）</h2>
<p class="lead">每个图里只显示一个角标元素，放大 3 倍。请告诉我「#几 应该放在 A/B/C/D 哪个位置」。</p>
${swatches}

</body></html>`,
);
console.log(resolve(out, "map.html"));
