# 应用字体许可和来源

## 主题字体

`themes/official-5e/fonts` 中的 Bookinsanity、Mr Eaves Small Caps、Nodesto Caps Condensed 和 Scaly Sans 字体是 Solbera D&D 社区字体，来源为 `jonathonf/solbera-dnd-fonts`，以 **知识共享署名-相同方式共享 4.0 国际许可（Creative Commons Attribution-ShareAlike 4.0 International, CC-BY-SA-4.0）** 发布。目录中的 `LICENSE` 是完整的 CC-BY-SA-4.0 文本，`README.md` 保留 Solbera、Ryrok、Ners、LUCASTUCIOUS 及其他贡献者署名。项目只做文件名规范化以供 `fontspec` 的 `Path=` 查找，没有把商业原字体随包分发。

来源和许可证入口：

- 字体目录：`themes/official-5e/fonts`
- 随包许可证：`themes/official-5e/fonts/LICENSE`
- Solbera 字体来源：<https://github.com/jonathonf/solbera-dnd-fonts>
- CC-BY-SA-4.0 官方文本：<https://creativecommons.org/licenses/by-sa/4.0/legalcode>
- OFL 常见问题：<https://openfontlicense.org/ofl-faq/>

## Noto CJK 字体

`themes/fonts` 中的 Noto Sans SC 和 Noto Serif SC 静态 Regular/Bold 文件依据各自随附的 OFL 1.1 文本从 Google Fonts 上游可获取的可变字体源生成。源目录和静态实例说明见 `themes/fonts/README.md`。静态实例用于原生 XeLaTeX，避免旧版 `xdvipdfmx` 对可变字体索引的兼容问题。该生成属于格式转换或派生字体交付，应保留来源、许可证、版权声明并核对保留字体名称。

- Noto Sans SC：<https://github.com/google/fonts/tree/main/ofl/notosanssc>
- Noto Serif SC：<https://github.com/google/fonts/tree/main/ofl/notoserifsc>
- 随包许可证：`themes/fonts/OFL-NotoSansSC.txt`、`themes/fonts/OFL-NotoSerifSC.txt`

应用在 PDF 中嵌入字体不改变 PDF 文档本身的许可证。单独分发字体文件时仍须随附上述材料。

