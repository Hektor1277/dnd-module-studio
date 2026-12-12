# D&D模组编辑器 · D&D Module Studio

中文完整说明见 [README.zh-CN.md](README.zh-CN.md)。

D&D模组编辑器是面向桌面角色扮演游戏模组作者的 Windows 编辑器。作者可以按章节编写正文、地图、表格、生物资料卡和朗读框，保存为可继续编辑的 `.dndproj` 项目，并使用 XeLaTeX 生成可打印的 PDF。

## 开始使用

在桌面版中打开原创示例，或者新建一个模组。在环境检查页选择可用的 TeX 运行时，再点击编译查看最终排版。项目文件包含正文和图片资源。详细操作见[用户指南](docs/USER-GUIDE.md)和[环境配置](docs/ENVIRONMENT-SETUP.md)。

## 本地开发

本节仅面向从源码构建或运行开发测试的人员。普通用户安装 Windows 安装包时不需要安装下列开发工具。

前端使用 Node.js 22 和 npm。桌面端还需要 Rust、Windows C++ 构建工具和 WebView2。PDF 编译测试需要 XeLaTeX、latexmk、Poppler，以及部分夹具使用的 Python 和 Pillow。

```powershell
npm ci
npm run dev
```

浏览器开发模式支持文档编辑。运行桌面编辑器可执行 `npx tauri dev`。

## 测试与构建

```powershell
npm test
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run verify:release
npx tauri build --no-bundle
```

正式 Windows 安装包通过 `scripts/build-installer.ps1` 构建，使用与运行时清单匹配的精简 TeX Live 压缩包。系统 TeX 开发安装包可以用以下命令构建。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-installer.ps1 -Bundles nsis -DevelopmentSystemOnly -RuntimeId system-tex
```

## 许可证与素材

项目代码采用 [Apache License 2.0](LICENSE)。字体、运行时与其他第三方组件各自的版权和分发说明见 [NOTICE](NOTICE) 和[运行时许可证目录](third-party/runtime-licenses/README.md)。

## 反馈问题

请提供应用版本、Windows 版本、使用的排版主题和运行时。报告编译问题时，可附上能复现问题的最小原创项目、预期效果和编译日志。
