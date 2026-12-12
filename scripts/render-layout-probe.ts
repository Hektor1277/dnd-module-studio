// Measure the editor toolbar layout at several viewport widths in a real browser
// engine, so "are the action buttons reachable?" is answered by geometry rather
// than by eye.
//
// The measuring script runs synchronously at the end of <body>, so the result is
// already in the DOM by the time Chrome dumps it. The markup mirrors
// src/App.tsx's topbar and editor toolbar, and the styles come from the real
// src/styles.css, so this exercises the actual layout rules.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const css = readFileSync("src/styles.css", "utf8");
const out = resolve("outputs/ui-smoke/layout");
mkdirSync(out, { recursive: true });

const toolbarLeft = `
  <div class="toolbar-group">
    <span class="toolbar-label">插入</span>
    ${Array.from({ length: 8 }, (_, i) => `<button class="view-toggle" type="button">工具${i + 1}</button>`).join("")}
  </div>`;

const toolbarRight = `
  <div class="toolbar-group toolbar-right">
    <button class="secondary-button" type="button">检查项目（0）</button>
    <button class="primary-button" type="button">编译预览</button>
  </div>`;

const topbar = `
  <header class="topbar">
    <div class="brand-lockup"><strong>D&D模组编辑器</strong><span>D&amp;D Module Studio</span></div>
    <nav class="menu-bar">
      ${["项目", "视图", "工具"].map((m) => `<div class="menu-root"><button class="menu-trigger" type="button">${m}</button></div>`).join("")}
    </nav>
    <div class="topbar-center">
      <span class="project-name">风暴湾的余烬</span>
      <span class="save-indicator">已自动保存</span>
    </div>
    <div class="topbar-actions">
      <button class="secondary-button" type="button">撤销</button>
      <button class="secondary-button" type="button">重做</button>
      <span class="topbar-divider"></span>
      <button class="secondary-button" type="button">检查项目（0）</button>
      <button class="primary-button" type="button">编译预览</button>
    </div>
  </header>`;

const body = `
<div class="app-shell">
  ${topbar}
  <div class="workspace">
    <aside class="sidebar"><div class="sidebar-head"><span class="eyebrow">项目结构</span></div></aside>
    <main class="main-column">
      <div class="editor-toolbar">${toolbarLeft}${toolbarRight}</div>
      <div class="content-stage with-preview">
        <div class="editor-pane"><div class="block-editor"><p>正文</p></div></div>
        <section class="preview-pane"><div class="preview-toolbar">排版预览</div></section>
      </div>
    </main>
  </div>
</div>`;

const probe = `
<script>
(function () {
  const r = (sel) => {
    const e = document.querySelector(sel);
    if (!e) return null;
    const b = e.getBoundingClientRect();
    return { left: Math.round(b.left), right: Math.round(b.right), width: Math.round(b.width) };
  };
  const data = {
    viewport: { w: window.innerWidth, h: window.innerHeight },
    docScrollW: document.documentElement.scrollWidth,
    topbarCenter: r(".topbar-center"),
    topbarActions: r(".topbar-actions"),
    toolbarRight: r(".toolbar-right"),
    editorPane: r(".editor-pane"),
    previewPane: r(".preview-pane"),
    compileButton: r(".editor-toolbar .primary-button"),
    topbarCompile: r(".topbar-actions .primary-button")
  };
  const pre = document.createElement("pre");
  pre.id = "layout-probe-result";
  pre.textContent = "PROBE:" + JSON.stringify(data);
  document.body.appendChild(pre);
})();
</script>`;

writeFileSync(
  resolve(out, "toolbar-layout.html"),
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>${css}</style></head><body>${body}${probe}</body></html>`,
);
console.log(resolve(out, "toolbar-layout.html"));
