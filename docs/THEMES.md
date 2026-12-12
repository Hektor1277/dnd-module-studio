# 主题系统（双主题）

更新时间：2026-10-28

编辑器支持两套可切换的视觉主题，项目在 `settings.theme` 中保存选择：

| 主题 id | 显示名 | 目标风格 | 样式文件 |
|---|---|---|---|
| `storm-isle` | **D&D5版中文版式** | 面向中文 D&D 第五版模组：白底、DengXian 无衬线正文、酒红标题、蓝/绿提示框、米色资料块；组件结构采用 rpgtex 模板规则 | `themes/storm-isle/dnd-module.sty` |
| `official-5e` | **official-5e** | 源自 `rpgtex/DND-5e-LaTeX-Template`（MIT，针对 D&D 第五版）的社区模板风格：羊皮纸底、衬线正文、深棕红小型大写标题、官方书页式框体；支持“适配/严格”两种产品尺度。不是 WotC 官方产品，也不代表 WotC 背书 | `themes/official-5e/dnd-module.sty` |

`storm-isle` 仍是新项目和历史项目的默认主题；`official-5e` 需要显式选择。导入的复刻项目（`layoutMode: "source-positioned"`）**锁定**为 `storm-isle`，保证复刻诊断指标不被主题切换影响（`projectTheme()`）。

## 选择与数据

- 编辑器：顶层菜单 **设置 → 全局设置… → 主题**（旧版“工具 → 页面设置”入口已迁移）。

- `official-5e` 另有 **official 布局** 选项（`settings.officialLayout`）：
  - `adapted`（默认）：A4/8.5pt 正文、标题 ×0.85、54pt 页面边距，面向产品阅读密度；
  - `strict`：rpgtex 模板绝对规则（Letter/10pt、模板几何），用于 1:1 对照；
  - 渲染器在 `\usepackage{dnd-module}` 前写入 `\DNDOfficialScale`，主题据此切换几何、正文、标题与资料块标题字号；`npm run compile:official-strict` 固定 strict 样张。
- 旧项目没有 `theme` 字段时迁移为 `storm-isle`；无法识别的主题在加载时明确报错（`项目主题不受支持`），不会静默降级。
- 非法 `officialLayout` 值会被迁移拒绝（`项目主题布局不受支持`）。
- 项目包（`.dndproj`）导出/导入保留主题与布局字段。

## 代码结构

| 位置 | 职责 |
|---|---|
| `src/themes.ts` | 主题注册表、`ThemeName` 校验、`defaultTheme`、`projectTheme()`（复刻锁定） |
| `themes/<id>/theme.json` | 供编辑器/预览使用的令牌：页面、字体、颜色、默认角标 |
| `themes/<id>/dnd-module.sty` | 编译 PDF 的唯一视觉来源；必须提供渲染器依赖的宏/颜色/盒环境接口 |
| `themes/official-5e/fonts/` | 随包分发的 solbera 字体克隆（CC-BY-SA-4.0，含 `LICENSE` 与署名） |
| `scripts/theme-files.ts` | 把选中的 `.sty` 与 `fonts/` 暂存到 LaTeX 工作目录 |
| `src-tauri/src/lib.rs` | 桌面编译内嵌两套 `.sty` 与 official-5e 字体，按 `theme` 参数写入临时目录 |
| `src/App.tsx` + `src/styles.css` | 预览根节点的 `data-theme`、official-5e 的 `@font-face` 与预览样式覆盖 |

### 渲染器与主题的接口

渲染器不直接嵌入具体颜色/组件实现，而是输出语义标记；每个主题的 `.sty` 必须提供：

- 颜色：`dndwine`、`dndblue`、`dndbluebg`、`dndgreenbg`、`dndsand`、`dndstatbg`、`dndgold`、`dndink`、`dndcalloutink`（以及参考管线用的 `dndmuted`）。
- 盒环境：`dndreadbox`、`dndnotebox`、`dndimportantbox`、`dndwarningbox`、`dndstorybox`。
- 宏：`\DNDTitle`、`\DNDTitleTimes`、`\DNDChapter`、`\DNDChapterWithToc`、`\DNDChapterNoPage`、`\DNDHeading`、`\DNDCallout`、`\DNDStatBegin`/`\DNDStatEnd`（含 `\DNDCreatureType`、`\DNDStatField`、`\DNDStatSection`、`\DNDStatAction`、`\DNDStatActionsBegin`）、`\DNDDivider`、`\DNDKeepIfFits`、`\DNDBottomColumnStart`、`\DNDBottomColumnEnd`、`\DNDBottomPageBlock`、`\DNDBottomFullPageBlock`、`\DNDAbilityRow`、`\DNDSourceText`、`\DNDBodySetup`、`\DNDTableSetup`/`\DNDTableHeaderStart`/`\DNDTableHeaderCell`/`\DNDTableHeaderEnd`/`\DNDTableTail`/`\DNDTableRowShade` 与 longtable 对应 hooks。完整契约见 [THEME-RULE-LAYER.md](THEME-RULE-LAYER.md)。
- 角标：`dnd-marker-*` tcolorbox 样式（none / 圆形 / 方形 / 三角形，实心与描边）。
- 字体切换命令：`\dndheading`、`\dndenglish`、`\dndtimes`。

`scripts/renderer.test.ts` 与 `src/__tests__/themes.test.ts` 会校验两套 `.sty` 都提供上述接口；新增主题必须同时更新测试中的接口清单（如果接口扩展）。

## 字体策略（official-5e）

三级回退，按保真度排序：

1. 用户系统已安装的官方原字体（Bookmania / Mrs Eaves / Modesto / FF Scala Sans）——优先使用，不再分发；
2. 随仓库分发的 solbera 开源克隆（`themes/official-5e/fonts/`）；
3. 系统/TeX Live 的 Bookman 系列（最终回退）。

正文中文使用 SimSun（回退 Noto Serif CJK SC / Microsoft YaHei），标题中文为 SimSun 粗体；盒体/资料块使用 Scaly Sans + Microsoft YaHei。所有 bundled 字体通过 `fontspec` 的 `Path=fonts/` 加载，因此编译工作目录必须包含 `fonts/`——桌面端由 Rust 写入，脚本用 `stageTheme()` 复制。

两套主题共享 `themes/fonts/` 中的 **Noto Serif SC / Noto Sans SC**（SIL OFL 1.1）作为最后的中文回退：当主机没有任何中文系统字体时，仍能编译和预览中文内容。系统字体优先，因此中文 Windows 上的输出不受影响。

版式基线：`storm-isle` 保持参考 PDF 的 18pt 行距网格；`official-5e` 采用官方书籍的 12pt 行距（官方示例实测 11.95pt）与 1em 首行缩进，由主题的 `\DNDBodySetup` 钩子设置（渲染器不再硬编码 8.5pt/18pt）。两种主题的三角/方形角标都以框角为直角顶点、两条直角边贴着边框向内；official-5e 的朗读框使用官方 1.5pt 红色角点。official-5e 另提供 rpgtex 严格模式对照样张（`npm run compile:official-strict`，Letter/10pt/模板几何），供与模板 example 对照；产品化适配（A4/8.5pt 或双模式）在发布前评审。storm-isle 的组件结构遵循 rpgtex 模板，外观由参考 PDF 覆盖；参考 PDF 无页脚，因此 storm 不加页码。

2026-10-26 复查后，参考 PDF 的正文 18pt 行距/21pt 缩进、标题 16/14/12pt 与前后间距、朗读框/边栏内边距、表格 18pt 行高与“表头 sand、第一数据行白”的条纹都已写入 storm 规则；完整数据、测量脚本与已知偏差见 [REFERENCE-LAYOUT-METRICS.md](REFERENCE-LAYOUT-METRICS.md)。official-5e 修复了 `\DNDKeepIfFits` 测量 minipage 丢弃 tcolorbox `before/after skip` 的问题，组件外间距由 `\DNDKeepSpacingBefore/After` 按模板值补回；英文/中文同内容对照见 `build/official-mirror/mirror-compare-latest.png`、`build/official-cn-mirror/compare-cn.png`。

2026-10-27 0.2.3：章节结构（起始部分/正文/附录、固定 TocBlock、单章节预览）见 [CHAPTER-STRUCTURE.md](CHAPTER-STRUCTURE.md)；表格表题/垂直居中、资料块续段、角标定义、英文标题合成粗体已同步到两套主题；综合 PDF 的图片阴影/逐页审计见 [COMPREHENSIVE-AUDIT.md](COMPREHENSIVE-AUDIT.md)。

字体授权：solbera 字体为 **CC-BY-SA-4.0**，随仓库分发时保留 `themes/official-5e/fonts/LICENSE` 与署名说明；公开发布前需复核许可与「不要用这些字体收费」的作者声明。官方原字体不随包分发。

## 添加新主题

1. 在 `src/model.ts` 的 `ThemeName` 中加入 id；在 `src/themes.ts` 注册名称、描述、样式路径、可选字体目录与预览属性。
2. 新建 `themes/<id>/theme.json` 与 `dnd-module.sty`，实现上面的接口；如有字体，放入 `themes/<id>/fonts/` 并附许可。
3. 预览：在 `src/styles.css` 增加 `[data-theme="<id>"]` 覆盖（如需）。
4. Tauri：在 `src-tauri/src/lib.rs` 的 `theme_assets()` 中内嵌新 `.sty`（及字体）。
5. 运行 `npm run render:theme-preview <id>` 生成样例 PDF 与逐页 PNG；必要时更新 `src/__tests__/themes.test.ts`。

## 视觉验证

```powershell
# 同一份样例项目分别用两套主题编译（build/theme-preview/<id>/）
npm run render:theme-preview storm-isle
npm run render:theme-preview official-5e

# 纸张预览的 HTML 与截图（outputs/ui-smoke/theme-preview/）
npx vite-node scripts/render-theme-preview-html.ts official-5e
```

截图用无头 Chrome 生成时，`--user-data-dir` 与 `--screenshot` 必须使用**绝对路径**（相对路径会让 Chrome 以自身目录解析并弹出「无法创建数据目录」错误）：

```powershell
& "C:\Program Files\Google\Chrome\Application\chrome.exe" `
  --headless=new --disable-gpu --hide-scrollbars --allow-file-access-from-files `
  --virtual-time-budget=6000 --window-size=760,1500 `
  "--user-data-dir=E:\...\build\chrome-headless-profile" `
  "--screenshot=E:\...\outputs\ui-smoke\theme-preview\paper-preview-official-5e.png" `
  "file:///E:/.../outputs/ui-smoke/theme-preview/paper-preview-official-5e.html"
```

完整回归：`npm run verify:release`（16 步，默认使用 storm-isle）。私有复刻验证（`verify:reference*`）不受主题切换影响，因为复刻渲染器强制使用参考主题。

## 已知差距（official-5e）

- 预览是 HTML/CSS 近似，断行、分页与组件拆分为引擎差异，不能作为版式真值；以编译 PDF 为准（见 `docs/PREVIEW-VS-PDF-ANALYSIS.md`）。
- 官方的整页羊皮纸纹理改用纯色近似（`#F0E6D2`），未使用版权图片。
- 章首装饰、页码/页脚、四级标题（H4 行内粗斜体）与首字下沉尚未实现：渲染器没有对应内容模型。
- 表格表头与隔行色由渲染器输出（`\rowcolor{dndsand}`、`\arrayrulecolor{dndgold}`），主题只能重映射颜色，不能改变对齐；参考主题与官方主题共用同一表格流规则。
- 资料块细节（红楔线粗细、属性块全红排版）仍按 `build/refs/official-5e-spec.md` 有进一步贴近空间。

2026-10-27 0.2.4：storm 五类资料块统一为上下黑色 1pt 边框、无侧边、框内首行标题、4.2pt 黑色角标与 7.4pt 上下等距；跨栏续段 `pad at break*=5.4pt` 修复每段上下内边距；目录/章节标题改为严格所见即所得，不再自动编号。official 主题保持官方模板外观。编辑器自动高度/折叠只属于 HTML 预览层。
