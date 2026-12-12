// Render candidate icons for the "insert stat block" action to a static HTML page,
// server-rendering the real Lucide components so the sheet matches the toolbar
// exactly. Fixture only; writes an HTML file under outputs/.
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  Activity, BookOpen, Bug, ClipboardList, Dna, FileText, PawPrint, ScrollText,
  ShieldCheck, SquareUser, Swords, VenetianMask,
} from "lucide-react";

const out = resolve("outputs/ui-smoke/icons");
mkdirSync(out, { recursive: true });

const candidates: Array<[string, React.ComponentType<{ size?: number }>, string]> = [
  ["ShieldCheck", ShieldCheck, "当前所用（盾牌）—— 与“生物”语义不符"],
  ["Swords", Swords, "交叉双剑 —— 本次已改为它"],
  ["Dna", Dna, "DNA 双螺旋 —— 生物 / 物种感强"],
  ["Bug", Bug, "甲虫 —— 字面“生物”，偏现代科技感"],
  ["PawPrint", PawPrint, "爪印 —— 只适合兽类，元素/构装体不合适"],
  ["Activity", Activity, "心跳折线 —— 偏“生命值”而非资料块"],
  ["ScrollText", ScrollText, "卷轴 —— 接近“资料 / 条目”"],
  ["BookOpen", BookOpen, "打开的书 —— 侧栏已用，可能重复"],
  ["FileText", FileText, "文档 —— “插入正文段落”已用，会重复"],
  ["ClipboardList", ClipboardList, "清单板 —— 资料块字段感"],
  ["SquareUser", SquareUser, "人物方框 —— 角色 / NPC 感"],
  ["VenetianMask", VenetianMask, "面具 —— 角色扮演感"],
];

const rows = candidates.map(([name, Icon, note], index) => `
  <div class="row${name === "Swords" ? " is-picked" : ""}">
    <span class="glyph">${renderToStaticMarkup(React.createElement(Icon, { size: 20 }))}</span>
    <span class="name">${index + 1}. ${name}</span>
    <span class="note">${note}</span>
    ${name === "Swords" ? '<span class="tag">本次已采用</span>' : ""}
  </div>`).join("");

const inUse = ["FileText 插入正文段落", "Heading 插入标题", "LayoutTemplate 插入提示框", "Table2 插入表格", "List 插入列表", "ImagePlus 插入图片", "Braces 插入分隔线", "FilePlus2 插入分页"];

writeFileSync(
  resolve(out, "icons.html"),
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>图标候选</title>
<style>
 body { margin: 0; padding: 26px 30px 40px; background: #f0f3f5; color: #22323c; font-family: "Microsoft YaHei", system-ui, sans-serif; }
 h1 { margin: 0 0 4px; font-size: 17px; }
 h2 { margin: 26px 0 8px; font-size: 13px; color: #4d616d; }
 p.lead { margin: 0 0 20px; color: #6c7d86; font-size: 12px; }
 .row { display: flex; align-items: center; gap: 16px; padding: 11px 14px; margin-bottom: 7px; background: #fff; border: 1px solid #d6e0e4; border-radius: 8px; }
 .row.is-picked { border-color: #e0bf72; background: #fdf7e8; }
 .glyph { display: grid; place-items: center; width: 40px; height: 40px; color: #5b7280; background: #f4f8f9; border: 1px solid #dde6ea; border-radius: 7px; flex: 0 0 40px; }
 .row.is-picked .glyph { color: #b07d1c; background: #fbf1d8; border-color: #ecd9a8; }
 .glyph svg { width: 20px; height: 20px; }
 .name { width: 168px; font-size: 13px; font-weight: 600; }
 .note { color: #6c7d86; font-size: 12px; }
 .tag { margin-left: auto; padding: 3px 9px; color: #7a5a10; background: #f6e7bf; border-radius: 20px; font-size: 10.5px; }
 ul { margin: 0; padding-left: 20px; color: #6c7d86; font-size: 12px; line-height: 1.9; }
</style></head><body>
<h1>「插入生物资料块」图标候选</h1>
<p class="lead">全部取自项目已在用的 Lucide 图标库，20px、统一线宽，风格与工具栏其余按钮一致。请回复编号或名称。</p>
${rows}
<h2>工具栏当前已占用的图标（避免重复）</h2>
<ul>${inUse.map((item) => `<li>${item}</li>`).join("")}</ul>
</body></html>`,
);
console.log(resolve(out, "icons.html"));
