# Paged 后端技术 spike（WP3）

同一个**中文、双栏、含全宽块与强制分页**的 fixture，用三种“HTML/文档 → PDF”后端渲染并量测，
为 M3 是否引入 HTML Paged 后端提供依据。完整结论见 [`docs/PAGED-BACKEND-SPIKE.md`](../../docs/PAGED-BACKEND-SPIKE.md)。

| 后端 | 角色 | 入口 |
|---|---|---|
| Chromium `--print-to-pdf` | 桌面端最可能落地的 HTML 引擎（Windows 上 Reuse WebView2/Edge/Chrome） | `render.mjs` 自动探测系统 Chrome/Edge |
| WeasyPrint 70 | CSS Paged Media 能力最全的开源实现（优先候选） | 本机不可直接跑 → Docker 镜像 `docker/` |
| Typst 0.15 | 可选对照：单二进制、高质量排版，但**不是 HTML 引擎** | `tools/` 下的二进制或 `TYPST_PATH` |

## 目录

```
fixture/          共享输入：document.html + styles.css + fonts/ + typst/document.typ
probe/            能力探针：features.html（页眉/页码/注脚）、font-embedding.html（OTF vs TTF）
docker/           WeasyPrint 可复现镜像（python:3.12-slim + pango/harfbuzz + weasyprint==70.0）
out/              生成物：*.pdf、*-N.png 页图、preview-chromium.png、measurements.{json,md}、render-log.json
out/evidence-pagebreak/  分页行为最小复现（空 div / 1px div / h1 column-span 等）
render.mjs        渲染编排（Chromium / WeasyPrint / Typst → 光栅化 → measure）
measure.mjs       PDF 量测（页数/字体/图像/每题墨量/分栏/页眉页脚/注脚落点）
```

## 前置条件

- Node.js ≥ 18（无 npm 依赖）
- Chrome 或 Edge（Windows 默认路径即可；`CHROME_PATH` 可覆盖）
- PDF 工具：`pdfinfo` `pdffonts` `pdftotext` `pdftoppm` `pdfimages`（Poppler 或 Xpdf 均可）
- WeasyPrint：Docker（推荐）或 Linux/macOS 上 `pip install weasyprint` + 系统 pango
- Typst（可选）：单二进制放入 `tools/typst-*/typst(.exe)`，或设置 `TYPST_PATH`

### 字体与 Typst 二进制的获取（未提交进仓库）

```bash
cd scripts/paged-backend-spike
mkdir -p fixture/fonts tools

# Noto Sans SC（OFL）静态字重：OTF 下载后转 TTF
# 说明：Chromium 无法把 CFF/OTF webfont 子集嵌入 PDF（退化成 Type 3），
#       因此 fixture 使用转换后的 TTF；OTF 仅用于 probe/font-embedding.html 对照。
curl -L -o fixture/fonts/NotoSansSC-Regular.otf \
  https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/SubsetOTF/SC/NotoSansSC-Regular.otf
curl -L -o fixture/fonts/NotoSansSC-Bold.otf \
  https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/SubsetOTF/SC/NotoSansSC-Bold.otf
python -m pip install --target .wp62 otf2ttf            # 仅一次性工具
PYTHONPATH=.wp62 python - <<'PY'
from fontTools.ttLib import TTFont
from otf2ttf.cli import otf_to_ttf
for name in ('Regular', 'Bold'):
    f = TTFont(f'fixture/fonts/NotoSansSC-{name}.otf')
    otf_to_ttf(f)
    f.save(f'fixture/fonts/NotoSansSC-{name}.ttf')
PY

# Typst 0.15.1（Windows x64；其他平台换对应 asset）
curl -L -o tools/typst.zip \
  https://github.com/typst/typst/releases/download/v0.15.1/typst-x86_64-pc-windows-msvc.zip
cd tools && unzip -q typst.zip && cd ..
```

## 一键复现

```bash
# 全部后端（缺失的自动跳过并提示）
node scripts/paged-backend-spike/render.mjs

# 只渲染某个后端；WeasyPrint 首次使用需构建镜像
node scripts/paged-backend-spike/render.mjs --backend=chromium
node scripts/paged-backend-spike/render.mjs --backend=weasyprint --rebuild-weasyprint
node scripts/paged-backend-spike/render.mjs --backend=typst

# 只重算量测（不重渲染）
node scripts/paged-backend-spike/measure.mjs
```

WeasyPrint 镜像也可单独构建/运行：

```bash
docker build -t paged-spike-weasyprint scripts/paged-backend-spike/docker
docker run --rm -v "$PWD/scripts/paged-backend-spike:/work" -w /work \
  paged-spike-weasyprint fixture/document.html out/weasyprint.pdf
```

> Git Bash 下调用 `docker run -w /work` 需要 `MSYS_NO_PATHCONV=1`，否则 `/work` 会被改写成 Windows 路径；
> `render.mjs` 内部通过 Node `spawnSync` 调用，不受此影响。

## 产物（`out/`）

| 文件 | 说明 |
|---|---|
| `chromium.pdf` / `weasyprint.pdf` / `typst.pdf` | 主 fixture 的三份 PDF |
| `chromium-1..4.png` / `weasyprint-1..3.png` / `typst-1..4.png` | 各页 110 dpi 页图 |
| `preview-chromium.png` | HTML 在屏幕媒体下的连续预览截图（对照：无分页/页眉/页码） |
| `chromium-browser-header.pdf` | 保留浏览器自带页眉页脚的对照（不传 `--no-pdf-header-footer`） |
| `probe-features-*.pdf` | 页框/运行页眉/页码/注脚能力探针 |
| `probe-font-*.pdf` | OTF(CFF) vs TTF 字体嵌入探针 |
| `measurements.json` / `measurements.md` | 量测结果（报告表格的来源） |
| `render-log.json` | 渲染命令、耗时、工具版本 |
| `evidence-pagebreak/` | 分页行为最小复现（Chromium 与 WeasyPrint 对 `break-before` 的差异） |

## 入库范围与依赖（WP3 收尾约定）

**入库（可复跑最小集，源码/文档约 100 KB）**：

```
README.md  render.mjs  measure.mjs  .gitignore  docker/Dockerfile
fixture/document.html  fixture/styles.css  fixture/typst/document.typ
probe/features.html  probe/probe.css  probe/font-embedding.html
out/evidence-pagebreak/*.html   # 分页行为最小复现（纯 HTML/CSS，几 KB）
```

**不入库**（`.gitignore` 已排除；本地可保留用于复核，删除后按上方命令重建）：

| 产物 | 本机体积 | 来源 | 许可 |
|---|---|---|---|
| `.wp62/` | 49 MB | 一次性 Python 环境（`weasyprint==62.3` + `otf2ttf`），只用于把 OTF 转 TTF；**已删除** | — |
| `tools/` | 72 MB | Typst 0.15.1 发布包（zip 22 MB + 解压 50 MB） | Apache-2.0 |
| `fixture/fonts/` | 36 MB | Noto Sans SC 静态字重 OTF（notofonts/noto-cjk）→ `otf2ttf` 转 TTF；TTF 用于主 fixture，OTF 用于字体嵌入选针 | OFL-1.1 |
| `out/` | 4 MB | `render.mjs` / `measure.mjs` 生成：PDF、页图、预览截图、measurements | — |
| Docker 镜像 `paged-spike-weasyprint` | 294.2 MB | `docker/Dockerfile` 构建 | 混合（Debian/Python/WeasyPrint） |

依赖版本（实测）：Node v22.17.1、Chrome 156.0.8078.49、WeasyPrint 70.0（Docker `python:3.12-slim` + Pango/HarfBuzz/fontconfig）、Typst 0.15.1、PDF 工具 Xpdf/Poppler 命令行。

> 注：仓库基线安装包（`src-tauri/target/release/bundle/nsis`）为 42.9 MB；本 spike 的 PDF/页图只是技术证据，不进入产品包。

## 已知环境限制（2026-10 实测）

- **Windows 原生 WeasyPrint 需要 GTK3 运行时**：`pip install weasyprint` 可以装成功，但
  `import weasyprint` 会报 `could not import some external libraries`（缺 `libgobject-2.0-0` 等）。
  本 spike 用 Docker（Linux）跑 WeasyPrint；若要原生 Windows，需要 GTK3 runtime
  （例如 tschoonj 的 GTK3-Runtime 安装包，约 47 MB 下载），并用 `WEASYPRINT_DLL_DIRECTORIES`
  指向 GTK 的 `bin` 目录。系统里只有一套很旧的 GTK（Pango 1.40），不满足 WeasyPrint 70 对 Pango 的要求。
- Chromium 的 `--print-to-pdf` 需要绝对 Windows 路径作为输出；`--user-data-dir` 建议放在 `out/`。
- 中文字体：Chromium 对 **OTF/CFF** webfont 会退化为 Type 3，对 **TTF** 才嵌入 CID TrueType；
  因此 fixture 分发 TTF（36 MB，未提交），生产上应使用 TTF/WOFF2 并提供字体子集化。
