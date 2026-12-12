# 增强运行时复用验收包

本包用于验证后台增强运行时流程，不重复下载完整 TeX Live 2025。

## 前置条件

测试机必须已经完成增强运行时安装，并保留：

\`%LOCALAPPDATA%\\studio.dndmodule.editor\\runtimes\\bundled-extended-texlive-2025\\runtime-manifest.json\`

应用的当前运行时选择也必须是 \`bundled-extended-texlive-2025\`。如果当前仍是精简版，请先打开应用的“设置 → 环境检查”，选择增强版并点击切换。这个切换不会下载。

## 验收步骤

1. 解压整个压缩包，路径可以包含空格和中文。
2. 双击 \`Verify-Background-Reuse.cmd\`。
3. 脚本只执行状态检查、运行时选择保持检查和真实样例编译，不启动增强版下载。
4. 看到 \`PASS. Existing TeX Live runtime reused. No TeX Live download was started.\` 后，打开 \`results\\<运行编号>\\report.json\` 和生成的 \`export\\compiled.pdf\`。
5. 关闭并重新打开应用，进入环境检查页，确认增强版仍显示已就绪，当前选择没有被脚本改变。

## 通过标准

- 增强运行时状态为 \`ready\`。
- 运行时选择保持增强版。
- 样例 PDF 成功生成。
- \`report.json\` 中所有 \`pass\` 均为 \`true\`。
- 测试期间没有出现 TeX Live 下载进程或新的长时间安装任务。

如果测试机没有上一轮的增强运行时，本包会立即失败并明确提示，不会自动联网下载。需要重新验证下载流程时，使用原 F12 专项包。
