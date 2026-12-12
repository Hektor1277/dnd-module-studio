# 精简运行时许可证闭包队列

本文定义 `bundled-minimal-texlive-2025` 的许可证闭包（license closure）准备结果。许可证闭包表示实际交付文件、上游包、版本、许可证依据、版权声明、源码取得方式和项目修改记录之间存在可审查的对应关系。本文不替代法律意见。

## 2026-12-11 候选包实物核对

`third-party/runtime-licenses/generated/actual-file-owners.json` 记录 26,819 个路径、运行时包的 SHA-256、252 个实际命中的 TeX Live 包及其修订。此前的 159 条是声明清单，包含无文件的依赖项。按完整发行数据库核对后，26,794 个路径有上游包归属，另 25 个属于项目字体、许可材料、配置和生成输出。

实际交付的 252 个包中有 18 个缺少目录许可字段。附件 upstream-evidence 保存了中文拼音断词、XeTeX 裁切配置、基础断词配置、Adobe 字形表和两项字体生成脚本中的原始声明。目录字段、源脚本及生成物的适用范围需分别核对。公开分发精简运行时仍待 Windows 二进制、Perl 及其他混合许可组件的对应源码、通知和适用范围逐项复核。

## 当前交付范围

当前安装器随包交付的是 `runtime-payload.zip`，不是本地完整 TeX Live 快照。增强运行时由应用从 TeX Live 2025 官方 `tlnet-final` 仓库安装，完整快照候选 `texlive-2025-full-windows.zip` 未纳入当前安装器交付范围。

因此本文件只审阅精简 payload 与随包主题字体。未来若托管完整快照，必须以该快照重新生成一份独立闭包，不得复用本文件的范围结论。

## 已准备材料

| 材料 | 路径 | 作用 |
| --- | --- | --- |
| TeX Live 总体条件 | `third-party/runtime-licenses/licenses/TeX-Live-LICENSE.TL` | 说明发行版复制、修改和再分发的总条件 |
| 实际包清单 | `third-party/runtime-licenses/generated/package-inventory.json` | 记录精简 payload 中的包名、修订、文件数和来源入口 |
| payload 内许可证候选 | `third-party/runtime-licenses/generated/payload-notices/` | 保存实际 ZIP 中检测到的许可证/版权文件 |
| 生成器 | `scripts/generate-runtime-license-notices.py` | 从 payload、`texlive.tlpdb` 和闭包 JSON 重新生成报告 |
| 主题字体材料 | `third-party/runtime-licenses/fonts/README.md`、`themes/fonts/`、`themes/official-5e/fonts/` | 记录 Noto 与 Solbera 字体的许可证和来源 |
| 修改记录 | `third-party/runtime-licenses/NOTICE.md` | 说明裁剪、重定位、字体复制和配置生成 |

## 生成报告中的待审阅项

下表来自当前生成的精简 payload 报告。`unresolved` 只表示工具没有得到可直接引用的包级许可证字段，不表示该包禁止分发。

| 包 | 当前证据 | 下一步 |
| --- | --- | --- |
| `garuda-c90` | payload 文件和 CJK 源脚本存在，包元数据未给出字段 | 已核对 fontinst 生成脚本声明 GPL-2.0-or-later；生成的度量文件及依赖字体需分别核对 |
| `glyphlist` | payload 含 glyph list 映射文件 | 查阅包内声明和 Adobe Glyph List 上游声明 |
| `hyphen-base` | TLCore 文件 | 以 TeX Live 总体条件为入口，补充对应源码树声明 |
| `hyphen-chinese` | TLCore 文件 | 以 TeX Live 总体条件为入口，补充对应源码树声明 |
| `latex-bin` | TLCore，无直接 payload 文件 | 记录为依赖/格式元数据，确认安装闭包是否需要保留该记录 |
| `latex-bin.windows` | Windows 启动文件 | 查阅 TeX Live 核心源码和发行版声明 |
| `latexconfig` | `epstopdf-sys.cfg`、`lualatexiniconfig.tex` | 查阅包目录声明 |
| `luahbtex` | TLCore 二进制组件 | 查阅源码树中的版权、许可证和源码取得说明 |
| `luahbtex.windows` | Windows 二进制组件 | 与 `luahbtex` 使用同一上游版本证据 |
| `mptopdf` | ConTeXt 脚本和工具 | 查阅 ConTeXt 组件声明 |
| `mptopdf.windows` | Windows 工具 | 与 `mptopdf` 使用同一上游版本证据 |
| `norasi-c90` | payload 文件和 CJK 源脚本存在 | 已核对 fontinst 生成脚本声明 GPL-2.0-or-later；生成的度量文件及依赖字体需分别核对 |
| `texlive-scripts-extra` | TLCore 脚本集合 | 查阅 TeX Live 源码树中的组件声明 |
| `texlive-scripts-extra.windows` | Windows 脚本 | 与对应 TLCore 组件建立版本映射 |
| `ttfutils` | TLCore 工具 | 查阅 TeX Live 源码树和工具自身声明 |
| `ttfutils.windows` | Windows 工具 | 与对应 TLCore 组件建立版本映射 |
| `xetexconfig` | `crop.cfg` | 查阅 XeTeX 上游声明和包目录说明 |

报告还指出 `ctex-faq`、`latex-bin`、`luahbtex`、`ptex`、`uptex` 是闭包记录中没有直接 payload 文件的条目。它们应被标记为依赖记录或从正式闭包 JSON 中移除，不能继续作为“已交付文件”的证明。

## 文件归属核对

当前报告中尚未归属的文件主要来自以下类别：

1. `tlpkg/tlperl/` 中随精简运行时提供的 Perl 解释器和模块。
2. `texmf-dist/` 中由格式生成、字体配置和运行时目录筛选产生的文件。
3. `bin/` 中由 TeX Live Windows 工具链提供的动态库和启动程序。
4. `texmf-var/` 中由构建过程生成的格式、缓存和字体配置。

这些文件不能只依靠文件名猜测许可证。正式闭包需要补充来源包映射，保留对应上游声明，并记录本项目生成或重定位的文件。`runtime-payload.zip` 中的 `runtime-manifest.json`、项目复制的主题字体和生成配置应单独标记为项目文件或项目修改文件。

## 人工参与边界

我可以完成机械准备，包括重新生成清单、提取 payload 内许可证文件、列出未归属文件、建立包版本和来源入口、整理修改记录，以及把结果放入安装包的第三方声明目录。

需要人工参与的是逐项确认上游声明是否覆盖实际文件、GPL/LPPL 等许可证的源码提供方式是否满足发布渠道要求、字体和生成文件的版权归属是否准确，以及最终是否允许公开分发。这一步不能由自动化脚本替代，也不能把 `catalogue-license` 元数据字段直接当成完整法律结论。

## 关闭条件

精简运行时闭包可以在以下条件同时满足后标记为 `reviewed`：

- 正式发布 payload 已重新生成报告。
- 每个 payload 文件都有包归属或项目生成标记。
- 17 个未解析包均补有包内声明、上游声明或明确的 TeX Live 源码依据。
- 5 个无文件匹配的闭包条目已改为依赖记录或从闭包范围移除。
- Perl、Windows 二进制、格式文件、缓存配置和主题字体均有许可证依据。
- 第三方声明、版权、源码入口和项目改动记录随安装包可访问。
- 维护者完成逐项人工审阅并记录日期和结论。

在这些条件完成前，技术安装和编译验收可以通过，但公开分发许可证闭包仍应标记为 `pending-review`。

## 精简运行时的 Windows 前置组件

当前候选包将微软运行库交由系统提供。Windows x64 需具备 Visual C++ 2010 SP1 x64 和 v14 x64 运行库。缺少组件时，图形安装器可打开微软的官方获取页面，完成安装后可重试。离线设备可提前由系统管理员安装。参见[微软支持的运行库版本与下载入口](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist)。精简运行时共 26,793 项，移出的 26 项列于第三方清单 external-runtime-files.json。此前 26,819 项为原始候选包统计。
