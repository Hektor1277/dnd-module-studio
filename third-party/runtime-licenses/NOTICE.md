# 内置精简 TeX Live 2025 第三方声明

## TeX Live

本运行时包含 TeX Live 2025 的精简闭包。TeX Live 是多个独立软件包的集合，不存在覆盖全部内容的单一许可证。TeX Live 官方允许在遵守各包许可条件的前提下复制、修改和再分发，包括商业分发。对发行版或其中包的修改必须显著说明修改内容，不能将整个发行版声明为我方作品或附加“禁止复制”等限制。

官方文本：

- <https://www.tug.org/texlive/LICENSE.TL>
- <https://www.tug.org/texlive/copying.html>
- <https://ctan.org/pkg>（按包查询，包内法律声明优先）

本目录的 `package-inventory.json` 是实际精简 payload 的包级索引。它不是完整许可证正文。发布包应同时保留 payload 已包含的许可证文件，并按索引对缺失正文的包提供可取得来源。

## 我方改动记录

精简运行时来自 `E:\Tools\texlive\2025`，由依赖闭包选取运行文件、文档文件、Windows 工具和 Perl 运行时组成。为便于应用内相对路径运行，构建过程会重写 `texmf-var/fonts/conf/fonts.conf`，生成或携带格式和字体缓存配置，并将主题字体复制到 `texmf-dist/fonts/opentype/local/dnd`。这些动作属于我方分发制品的裁剪、重定位或生成文件，应在发布包说明中保留本段改动记录。

精简闭包当前以 XeLaTeX、latexmk、中文排版和应用主题样式为根包。实际根包与传递依赖以生成的 `package-inventory.json` 为准。缺失包元数据、未识别的许可证文件或 `unresolved` 条目表示需要追溯来源，不表示该包禁止分发。

## 独立字体

应用主题字体和 Noto CJK 字体的版权、来源与变更记录见 `fonts/README.md`。字体嵌入生成的 PDF 不会自动改变 PDF 文档的许可证。独立随包交付字体文件时，应保留字体版权和许可文本。

