# 安装与运行环境

本文说明安装 D&D Module Studio 后哪些功能可以直接使用，以及桌面 PDF 编译所需的外部组件。

## 功能分层

安装包包含编辑器、固定主题、项目资源处理逻辑和已验证的精简 TeX Live 2025 运行时。安装后无需用户另行安装 LaTeX 即可：

- 创建和编辑项目、章节、提示框、生物资料块、表格和图片；
- 使用内容预览、PDF 预览、项目校验、撤销/重做以及本地恢复；
- 导入和导出 `.dndproj` 项目包，并生成 LaTeX 源码。

桌面版默认使用安装包内的精简运行时生成真实 PDF。用户也可以在环境检查中选择系统 TeX，或启动增强 TeX Live 2025 的后台下载。浏览器模式不会在浏览器内安装或运行 LaTeX，只会生成 LaTeX 源码并显示内容预览。

## Windows 依赖

### PDF 编译器

只有选择系统 TeX 时，才需要安装下列任一 TeX 发行版，并确保两个命令可以从应用进程的 `PATH` 找到：

- TeX Live（包含 XeLaTeX 和 `latexmk`）；
- MiKTeX（包含 XeLaTeX 和 `latexmk`，在 MiKTeX Console → Settings 中将 `Install missing packages` 设为 `Always`）。

在 PowerShell 中可以检查：

```powershell
xelatex --version
latexmk -v
```

如果命令在终端可用但编辑器仍提示缺失，请完全退出并重新启动编辑器，让它读取更新后的 `PATH`。编辑器不会修改系统 `PATH`。增强运行时由应用按固定版本后台下载和配置，不会替换用户的系统 TeX。

主题会按以下顺序回退字体：

| 用途 | 首选 | 回退 |
| --- | --- | --- |
| 中文正文 | DengXian | Microsoft YaHei、Noto Sans CJK SC、Noto Sans SC |
| 中文标题 | SimHei | Microsoft YaHei、Noto Sans CJK SC、Noto Sans SC |
| 英文副标题 | Candara Light | Arial |
| 英文强调 | Times New Roman | Times |

缺少首选字体不会阻止编译，但可能改变字宽、换行和分页。跨设备发布前请运行 `npm run verify:font-fallback` 和 `npm run compile:layout-matrix`，并检查生成的 PDF 没有重叠或裁切。

### WebView2

Windows 桌面壳使用 Microsoft Edge WebView2。NSIS 安装器采用 Tauri 默认的联网 bootstrapper 模式：安装时需要网络连接来补齐 WebView2；安装器本身不携带约 127 MB 的离线运行时。如果设备已由系统或其他应用安装 WebView2，则无需再次安装。企业离线部署应预先安装 WebView2 Runtime，或在构建发布包时选择 Tauri 的 `offlineInstaller` 模式并接受安装包体积增加。

## 首次启动检查

桌面版启动时会检查当前选择的运行时。精简运行时就绪时可以直接编译。选择系统 TeX 时，缺少任一组件会打开“编译环境检查”面板，显示检测结果、可执行文件路径和版本，并阻止无效的 PDF 编译调用。增强任务运行中会显示下载和安装状态，完成后用户可以重新检测并切换。

安装或修复环境后点击“重新检测”即可继续。若终端中命令可用而面板仍显示缺失，请完全退出并重新启动编辑器，让它读取更新后的 `PATH`。

检查通过只证明两个程序可启动；具体主题宏包或字体问题仍会显示在编译日志中。编译失败时打开“编译日志”，根据缺少的宏包名称在 TeX 发行版中安装对应组件，然后重新编译。

## 开发环境

只有需要从源码构建编辑器或运行完整发布回归时，才需要额外安装 Node.js、npm、Rustup、Visual Studio C++ Build Tools 和 Windows SDK。开发环境要求与普通用户运行已安装的 NSIS 包不同，详见 [README](../README.md) 的 Desktop build 小节。


## 精简运行时的 Windows 前置组件

当前候选包将微软运行库交由系统提供。Windows x64 需具备 Visual C++ 2010 SP1 x64 和 v14 x64 运行库。缺少组件时，图形安装器可打开微软的官方获取页面，完成安装后可重试。离线设备可提前由系统管理员安装。参见[微软支持的运行库版本与下载入口](https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist)。精简运行时共 26,793 项，移出的 26 项列于第三方清单 external-runtime-files.json。此前 26,819 项为原始候选包统计。
