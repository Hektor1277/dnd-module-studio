# 内置精简 TeX 运行时许可材料

这个目录为 `bundled-minimal-texlive-2025` 精简运行时和应用单独分发的字体提供许可证准备材料。增强 TeX Live 当前由应用从官方仓库安装，本地完整快照 ZIP 不属于当前安装器交付物。此目录不是 TeX Live 的单一许可证，也不替代各包随附的许可文本。正式发布时应将适用的 NOTICE、包清单、来源说明、字体说明和许可证文本放入安装包可访问的第三方声明位置。

## 交付范围

- `NOTICE.md` 说明 TeX Live 总体再分发条件和本项目对精简、重定位及字体实例的改动。
- `package-inventory.json` 由 `scripts/generate-runtime-license-notices.py` 根据实际 payload 和 `texlive.tlpdb` 生成。它记录 payload 中的包闭包、版本修订、许可证字段和包级来源页面，不计算或写入哈希。
- `sources/README.md` 给出完整 TeX Live 源码获取入口和按包追溯规则。在线源码服务器、发行版仓库和本地 `source.path` 必须与实际构建记录一致。
- `fonts/README.md` 覆盖应用主题字体和 CJK 回退字体。字体是独立交付内容，不能只依赖 TeX Live 的包清单。

## 打包步骤

```powershell
python scripts/generate-runtime-license-notices.py `
  --payload src-tauri/target/release/runtime-payload.zip `
  --tlpdb E:\Tools\texlive\2025\tlpkg\texlive.tlpdb `
  --closure path\to\minimal-closure.json `
  --output third-party/runtime-licenses/generated
```

生成器只读取 ZIP 中的 `runtime-manifest.json`、`tlpdb`、构建闭包 JSON 和包元数据，不修改 runtime hooks，不重建 payload，也不计算 SHA-256。`--closure` 是必要的范围证据，避免把完整 `tlpdb` 误报为实际交付的包集合。没有 `tlpdb` 时可以生成文件路径清单，但包级许可证字段会标为 `unresolved`，此状态不得被解释为完成。

## Windows x64 精简候选

实际文件归属见 `generated/actual-file-owners.json`。与 2025-03-08 官方安装镜像核对的修订数、文件数和校验值见 `snapshot-verification.json`。252 个实际包中有 18 个缺少目录许可字段，逐包交付说明和实际路径见 `component-notes.json`。安装计划生成的包清单与实际文件归属统计口径不同。

分发该候选时，同处提供应用和 TeX 对应源码、第三方声明、补充上游材料与校验清单。安装器自带项目、字体和应用依赖声明。增强环境使用独立来源，变更为镜像再分发时需核对实际镜像。上游逐文件条款优先。参见 [TeX Live 再分发条件](https://tug.org/texlive/copying.html) 和 [2025 发行归档](https://ftp.tu-chemnitz.de/pub/tug/historic/systems/texlive/2025/)。
