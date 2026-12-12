// Corner-marker identification sheet, second attempt: larger, unambiguous.
//
// Two panels:
//   * the completed box with its four corners labelled A (top-left), B (top-right),
//     C (bottom-left), D (bottom-right)
//   * the four marker elements drawn one at a time, at 5x, each in its own row, with
//     the corner of the box shown as a guide line
// Fixture only; writes under outputs/.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const css = readFileSync("src/styles.css", "utf8");
const out = resolve("outputs/ui-smoke/marker-map");
mkdirSync(out, { recursive: true });

const markers = '<span class="callout-markers" aria-hidden="true"><i></i><i></i><i></i><i></i></span>';

const rows = [1, 2, 3, 4].map((n) => `
  <div class="row" data-only="${n}">
    <div class="label">#${n}</div>
    <div class="cell">
      <div class="paper-callout readAloud marker-triangle-filled">${markers}</div>
    </div>
  </div>`).join("");

writeFileSync(
  resolve(out, "map2.html"),
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>corner map 2</title>
<style>${css}
  body { margin: 0; padding: 24px 28px; background: #fff; font-family: "Microsoft YaHei", sans-serif; }
  h2 { margin: 0 0 6px; font-size: 17px; color: #111; }
  .lead { margin: 0 0 18px; font-size: 13px; color: #555; line-height: 1.7; }

  /* --- panel 1: the finished box ------------------------------------------- */
  .board { position: relative; width: 420px; margin: 44px 0 52px 34px; }
  .board .paper-callout { position: absolute; inset: 0; width: 420px; min-height: 120px; margin: 0; }
  .board .tag { position: absolute; font: 700 20px/1 "Microsoft YaHei", sans-serif; color: #d00; }
  .board .a { top: -32px; left: -26px; }
  .board .b { top: -32px; right: -26px; }
  .board .c { bottom: -32px; left: -26px; }
  .board .d { bottom: -32px; right: -26px; }

  /* --- panel 2: one marker at a time, at 5x -------------------------------- */
  .row { display: flex; align-items: flex-start; gap: 18px; margin-bottom: 10px; }
  .label { width: 46px; padding-top: 54px; font: 700 26px/1 "Microsoft YaHei", sans-serif; color: #d00; text-align: right; }
  .cell { position: relative; width: 560px; height: 168px; overflow: hidden; }
  /* A guide showing where the box corner sits: horizontal + vertical rule. */
  .cell::before { position: absolute; top: 14px; left: 14px; right: 0; height: 1px; content: ""; background: #d00; opacity: .55; }
  .cell::after { position: absolute; top: 14px; left: 14px; bottom: 0; width: 1px; content: ""; background: #d00; opacity: .55; }
  .cell .paper-callout { position: absolute; top: 14px; left: 14px; width: 300px; min-height: 130px; margin: 0; transform: scale(1.8); transform-origin: 0 0; }

  .row[data-only="1"] .callout-markers i:nth-child(n+2) { display: none; }
  .row[data-only="2"] .callout-markers i:nth-child(1),
  .row[data-only="2"] .callout-markers i:nth-child(n+3) { display: none; }
  .row[data-only="3"] .callout-markers i:nth-child(-n+2),
  .row[data-only="3"] .callout-markers i:nth-child(4) { display: none; }
  .row[data-only="4"] .callout-markers i:nth-child(-n+3) { display: none; }
</style></head><body>

<h2>一、四个角的位置编号</h2>
<p class="lead">下面方框的四个角：<b>A = 左上</b>　<b>B = 右上</b>　<b>C = 左下</b>　<b>D = 右下</b></p>
<div class="board">
  <div class="paper-callout readAloud"><span class="callout-kind">Read Aloud</span><strong>朗读文本</strong></div>
  <span class="tag a">A</span><span class="tag b">B</span>
  <span class="tag c">C</span><span class="tag d">D</span>
</div>

<h2>二、四个角标元素（红线交点 = 方框的左上角）</h2>
<p class="lead">每行只显示一个角标元素，按代码顺序编号 #1–#4。请告诉我：<b>#1–#4 各应放在 A / B / C / D 哪个位置</b>。</p>
${rows}

</body></html>`,
);
console.log(resolve(out, "map2.html"));
