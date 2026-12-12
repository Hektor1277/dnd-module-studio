# 包源码和许可证获取

TeX Live 包应按 `package-inventory.json` 中的包名、修订和许可证字段逐包追溯。通用入口如下：

- CTAN 包页：`https://ctan.org/pkg/<package-name>`
- TeX Live 发行版和安装器：`https://www.tug.org/texlive/`
- TeX Live 源码镜像：`https://www.tug.org/svn/texlive/`

包页通常提供 CTAN 源码归档、许可证说明和上游项目链接。对于 GPL、LPPL、BSD、MIT、OFL、Knuth、Public Domain 或 `other-free` 等字段，字段本身不是许可证正文，发布时应以包内声明和包页提供的源码为准。包记录缺少 `catalogue-license` 时，必须人工打开包目录或源码归档定位声明，并将结果补入发布材料。

本候选对应 2025-03-08 发行镜像。镜像名称、SHA-512 和运行时 SHA-256 见上一级 snapshot-verification.json。

对于 GPL 组件，若发布二进制并采用在线源码获取方式，应在发布包或对应页面明确源码地址，并确保接收者能够取得与该二进制对应的源码。对于 LPPL 组件，按照作品是否完整、编译产物或修改后的衍生作品适用相应条款，并保留修改记录。

