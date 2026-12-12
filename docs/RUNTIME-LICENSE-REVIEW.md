# LaTeX 运行时许可证审阅

本文供安装器维护和发布人员使用，覆盖 Windows 安装器提供的三个 TeX 运行时选项及其分发义务。

## 已核实的事实

**TeX Live（TeX 排版软件发行版）允许复制、修改和再分发，包括商业分发**。发行版汇集了采用不同许可证的软件包，分发者应履行实际内容所适用的条款。裁剪或修改发行版时，应显著说明变更。包内的法律声明是该包许可的最终依据，上游列出的再分发条件无需另行向项目申请授权，也无需律师签字。（[TeX Users Group 复制与再分发说明](https://www.tug.org/texlive/copying.html) · [TeX Live 复制条件](https://www.tug.org/texlive/LICENSE.TL)）

当前内置精简选项从安装包读取 `runtime-payload.zip`，属于项目再分发。增强选项由应用从 TeX Live 2025 官方历史仓库下载 `install-tl`，再通过安装配置直接安装；当前应用不托管或分发本地完整快照 ZIP。项目目录中保留的 `texlive-2025-full-windows.zip` 是 **6,184,361,771 字节（约 6.18 GB）**的未发布候选制品，来源记录指向 `E:\Tools\texlive\2025`，并包含配置调整。除非未来决定托管或随包交付该 ZIP，否则不应把它计入当前安装器的分发闭包。（[安装器钩子](../scripts/nsis-runtime-hooks.nsh) · [运行时下载实现](../src-tauri/src/lib.rs) · 本地候选制品 `tmp/texlive-full-snapshot-20261115/manifest.json`）

## 三种安装选项的发布判断

| 用户选项 | 实际交付路径 | 我方需要履行的义务 |
| --- | --- | --- |
| **内置精简运行时** | 随安装包交付裁剪后的 TeX Live 2025。 | 我方再分发。以实际交付文件为范围确认包及修订，按适用条款保留许可证、版权声明及需要的通知文件（NOTICE），提供相应源码或采用该许可证允许的提供方式，并显著记录裁剪与修改。 |
| **增强运行时，当前实现** | 应用从 TeX Live 2025 官方历史仓库下载 `install-tl`，并从同一上游仓库下载所需软件包。 | 当前增强组件由上游直接交付，项目仍需履行自身安装器、配置、主题字体和其他随包文件的许可证义务。若未来改为托管、转发、随包附带或修改完整运行时制品，应按实际制品重新审阅再分发义务。 |
| **系统 TeX** | 使用用户自行安装的 TeX。 | 我方不交付其系统 TeX。随应用提供的主题字体及其他文件仍按各自许可证处理。 |

增强路径已接入官方 `install-tl`，通过安装配置执行无人值守安装，并将软件包仓库固定到 TeX Live 2025 `tlnet-final`。**TeX Live 2025** 是发行版年份，与开发机运行时一致还取决于仓库快照、具体包修订、引擎构建和字体。**XeLaTeX（XeTeX 的 LaTeX 编译入口）**与 **latexmk（LaTeX 自动化构建工具）**是运行入口，编译还需要依赖的软件包、格式文件和字体。（[TeX Live 官方安装器手册](https://www.tug.org/texlive/doc/install-tl.html) · [TeX Live 官方获取与历史版本说明](https://www.tug.org/texlive/acquire.html)）

### 实际分发内容的许可判断

- **LaTeX 项目公共许可证（LaTeX Project Public License, LPPL）1.3c**。第 2 条允许分发收到的完整未改作品，单独裁掉同一作品的部分按修改处理。第 3 条允许分发从完整未改作品生成的编译作品，条件是接收者可按原方式安装。非现任维护者分发衍生作品适用第 6 条，应按条件标明改动并提供完整原作或足以取得原作的信息。可直接替换的组件在原组件会向用户自我标识的交互场景中，须明确标识为修改版。由衍生作品生成的编译作品还适用第 7 条。规则应按各包定义的作品范围和声明判断，1.3c 没有统一改名要求。（[LPPL 1.3c 第 2、3、6、7 条](https://www.latex-project.org/lppl/lppl-1-3c/)）
- **GNU 通用公共许可证（GNU General Public License, GPL）**。发布 GPL 可执行文件时，按该组件所用版本履行许可与对应源码义务。以 GPL 3.0 第 6(d) 条为例，在线交付可指向另一个提供等效下载的源码服务器，制品旁应清楚标注地址，分发方仍须确保源码可得。应用通过独立命令行进程调用 `latexmk` 等工具。只要作品彼此独立且构成汇集分发（aggregate），GPL 3.0 第 5 条对该组件的要求不扩及其他作品，应用本体可继续采用 **Apache 许可证 2.0（Apache License 2.0）**。若将来整合 GPL 代码或形成单一作品，应按实际集成方式重新判断。（[GNU GPL 3.0 第 5、6 条](https://www.gnu.org/licenses/gpl-3.0.html) · [Apache 许可证 2.0](https://www.apache.org/licenses/LICENSE-2.0) · [当前命令行调用](../src-tauri/src/lib.rs) · [应用许可证](../LICENSE)）
- **SIL 开放字体许可证（SIL Open Font License, OFL）**。按该许可证将字体嵌入 PDF 文档无需改变文档许可或公开文档源码。交付可独立使用的字体文件时，应随附字体版权声明和许可文本。我方从可变字体生成并交付静态字体文件时，按 OFL 的修改版定义核对原版发布内容。若文件属于我方生成的修改版且原版声明了保留字体名称（Reserved Font Name, RFN），继续使用该名称须有版权人的明确书面许可。（[OFL 官方文本](https://openfontlicense.org/open-font-license-official-text/) · [OFL 官方常见问题](https://openfontlicense.org/ofl-faq/) · [OFL 保留字体名称说明](https://openfontlicense.org/ofl-reserved-font-names/)）

## 元数据筛查及待核对范围

完整快照候选的历史筛查统计 **4,825** 条元数据包记录，其中 **383** 条缺少 `catalogue-license` 字段、**182** 条标为 `other-free`。该统计既不代表完整快照中的实际安装闭包，也不代表当前安装器交付范围。包目录中的许可证声明可能位于源码、文档、其他命名文件或上游发布材料中。

当前发布闭包应以安装器实际交付的精简 payload、应用主题字体及其他随包资源为准。若发布完整快照候选，则另行按快照实际文件重新生成闭包，并对证据不足或冲突的组件追溯上游。核对范围覆盖包版本、版权及许可通知、源码取得方式和项目改动记录。元数据筛查和 `verified` 技术验收都不能替代逐项许可审阅。

## 精简运行时交付材料

仓库中的 [third-party/runtime-licenses](../third-party/runtime-licenses) 是精简运行时的自包含许可目录。安装助手打包时应将目录中的 `NOTICE.md`、`sources/README.md`、`fonts/README.md`、`licenses/` 及生成的 `generated/package-inventory.json` 放入可访问的第三方声明位置。

生成脚本为 [generate-runtime-license-notices.py](../scripts/generate-runtime-license-notices.py)。它读取 payload、对应 `texlive.tlpdb` 和构建闭包 JSON，记录包修订、元数据许可证字段、CTAN 包页和 payload 内候选许可证文件。当前已生成的精简包报告包含 **159 个包记录、17 个未解析许可证字段、5 个没有直接匹配到 payload 文件的闭包条目，以及 98 个闭包外候选包名**。报告另统计到 **6,567 个尚未归属到包记录的文件**，其中包括 TeX Live Perl 目录和 `texmf-dist` 文件。生成器的包级关联仍需核对，不能仅凭该报告声称精简运行时许可证闭包已完成。详见 [许可证审阅队列](RUNTIME-LICENSE-CLOSURE.md)。脚本不修改运行时钩子、不重建 payload，也不计算哈希。

字体材料区分两类。`themes/official-5e/fonts` 的 Solbera 社区字体按 **CC-BY-SA-4.0** 随包交付并保留署名和完整许可文本。`themes/fonts` 的 Noto Sans SC 与 Noto Serif SC 按 **OFL 1.1** 交付，静态实例的来源和生成说明随目录保留。两类字体的版权、源码入口和改动描述见 [fonts/README.md](../third-party/runtime-licenses/fonts/README.md)。
