# D&D模组编辑器

**D&D模组编辑器（D&D Module Studio）**是一款面向桌面角色扮演游戏模组作者的 Windows 可视化编辑器。它把章节、正文、图片、表格、生物资料卡、朗读框和提示框组织成可持续编辑的项目，并将项目编译为适合打印和分享的 PDF。

## 项目目的

本项目希望降低模组排版和维护的门槛。作者可以在编辑区管理结构化内容，同时保留 LaTeX（LaTeX）带来的稳定排版能力。项目源文件是可迁移的 `.dndproj` 文件，生成的 PDF 是输出物，不作为编辑源。

## 主要特性

- 按章节组织模组内容，支持目录和章节导航。
- 编辑正文、标题、列表、表格、图片、跨栏图片、朗读框、提示框和生物资料卡。
- 支持 `storm-isle` 复刻主题和 `official-5e` 主题。
- 支持系统 TeX、内置精简 TeX Live 2025，以及可在环境检查中配置的增强运行时。
- 提供页面诊断、编译日志和失败定位信息。
- 支持项目文件和资源一同保存，便于备份和迁移。

## 安装和运行

Windows 用户应使用项目发布的安装包。安装时可以选择系统 TeX 或内置精简运行时。系统 TeX 需要用户自行安装兼容的 XeLaTeX 环境。内置精简运行时由安装包管理，首次使用可能需要等待运行时配置完成。增强运行时不包含在公开源码仓库中，应通过应用内环境检查按提示配置。

安装器会在缺少 WebView2 时联网下载微软的安装引导程序。精简运行时依赖的 Visual C++ 2010 SP1 和 v14 x64 运行库不包含在安装包中，缺少时安装器会提示从微软官方下载并在安装后重试。

安装完成后打开应用，创建新项目或打开 `.dndproj` 文件，在环境检查页选择可用运行时，再点击编译。编译失败时先查看诊断面板和编译日志，日志中的章节定位可以帮助找到需要修改的项目内容。

## 编译环境区别

| 环境 | 来源 | 适用场景 | 注意事项 |
| --- | --- | --- | --- |
| 系统 TeX | 用户电脑已有的 TeX 发行版 | 已有完整 TeX 环境的用户 | 版本和宏包由系统管理，结果可能因本机配置不同而变化 |
| 内置精简 TeX Live 2025 | 安装包提供的固定运行时 | 希望开箱即用和保持结果一致 | 运行时体积较大，首次安装或配置需要时间 |
| 增强运行时 | 应用内单独配置的完整资源 | 需要更多宏包或更高兼容性的项目 | 下载量较大，配置期间请保持磁盘空间和网络可用 |

同一项目在不同运行时上可能出现字体、宏包或版本差异。需要复现他人 PDF 时，应记录主题、运行时标识和编译日志。

## 从源码开发（仅开发者）

本节仅适用于从源码构建或运行开发测试。普通用户运行已安装的 Windows 应用不需要安装这些开发工具。开发环境需要 Node.js 22、npm、Rust、Windows C++ 构建工具和 WebView2。PDF 相关测试还需要 XeLaTeX、latexmk、Poppler，以及部分测试脚本使用的 Python 和 Pillow。

```powershell
npm ci
npm run dev
```

启动桌面开发模式：

```powershell
npx tauri dev
```

## 测试和构建

```powershell
npm test
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run verify:release
npx tauri build --no-bundle
```

构建 Windows 安装包需要与运行时清单匹配的运行时压缩包：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-installer.ps1 `
  -Bundles nsis `
  -RuntimePayload <runtime-payload.zip 路径> `
  -RuntimeManifest third-party/runtime-licenses/generated/package-inventory.json `
  -RuntimeEvidenceId <证据编号>
```

仅用于使用系统 TeX 的开发安装包：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-installer.ps1 `
  -Bundles nsis -DevelopmentSystemOnly -RuntimeId system-tex
```

## 项目文件和输出物

`.dndproj` 项目文件包含结构化内容和项目资源。建议将项目源文件纳入用户自己的备份系统。提交问题时请使用可以公开分发的最小复现项目。

## 许可证和第三方材料

项目代码采用 Apache License 2.0，详见 [LICENSE](LICENSE)。第三方依赖、字体和 TeX Live 运行时的版权与许可证见 [NOTICE](NOTICE) 以及 [第三方许可证目录](third-party/runtime-licenses/README.md)。运行时对应源码、组件说明和依赖声明应与二进制交付物一同保存。

## 问题反馈

提交问题时请说明应用版本、Windows 版本、主题、运行时标识和编译日志。请使用能够公开分发的最小原创项目复现问题，不要上传受版权限制的模组原文或 PDF。

English documentation: [README.md](README.md).
