# 安装助手运行时状态契约

## 0.9.6 当前状态

本文件早期段落保留了运行时方案的历史基线。当前实现已验证精简运行时的安装、探测、smoke 编译、原子切换、失败回滚和选择持久化；增强运行时由应用调用 TeX Live 2025 官方 `install-tl` 与固定 `tlnet-final` 仓库完成下载、安装、探测和 smoke 编译，并已通过异机流程验收。本地完整快照 ZIP 不属于当前安装器交付物。精简运行时及随包字体的许可证闭包仍待逐项审阅。产品当前只使用 LaTeX 后端，早期 HTML/Paged 实验不属于运行时契约。

状态：**契约已实现，制品仍未发布**。本文件定义安装助手（Installer Assistant）与运行时探测（Runtime Probe）的接口边界；UI、探测和验证安装命令已接入，但没有固定 TeX 制品进入 NSIS。两个内置 TeX Live 候选在完成发布门禁前必须保持 `unverified`，不能被解析为可执行路径。

实现准备：Rust 运行时解析器已接入 `detect_latex`/`compile_latex` 的可选 `runtimeId` 参数。`system-tex` 保持原有 `PATH` 探测；内置候选只从应用私有运行时目录读取 `runtime-manifest.json`，并在 `schemaVersion=1`、runtimeId 匹配、`verificationState=verified`、`evidenceId` 非空、工具路径位于运行时目录且版本探针成功时，使用解析后的绝对路径执行。Bundled 编译固定使用 manifest 声明的 `perl` 与 `latexmk.pl`，不会依赖系统 PATH。安装服务接受 `file://` 本地测试制品；配置固定 HTTPS 发布目录后也可从该目录下载，禁止 HTTP 与跳转。下载内容写入临时文件，随后执行 ZIP 安全解压、manifest/工具探针、smoke 编译与原子切换；任一步失败都保留当前运行时。当前策略不执行哈希校验，因此不提供哈希级完整性保证。未验证制品不会进入执行路径。

## 1. 基线与已验证事实

本契约针对软件候选提交 `4f64ccd`（运行时分发审计）和 `73f67e5`（版式修复）设计，当前仓库实现基线仍是外部 TeX。

| 边界 | 当前事实 | 契约要求 |
| --- | --- | --- |
| PDF 后端 | Rust `detect_latex` 按进程 `PATH` 探测 `xelatex` 与 `latexmk`，两者都成功才允许 PDF 编译 | 保留 `system-tex` 的兼容行为；增加显式运行时选择前不得改变现有探测语义 |
| Tauri | `src-tauri/tauri.conf.json` 使用 `downloadBootstrapper`，`silent: false` | 安装助手不得把 WebView2 安装状态误报为 TeX 状态 |
| NSIS | `src-tauri/nsis-hooks.nsh` 只刷新安装/卸载后的图标缓存 | 不在 NSIS hook 中下载或写入 TeX；离线安装验证单独进行 |
| runtime verify | 候选脚本 `scripts/verify-runtime-dependencies.ps1` 输出 `schemaVersion: 1`，检测 WebView2、字体、`xelatex`、`latexmk`；`texBundled=false` | 扩展 JSON 时保留 `texBundled=false` 的事实，未验证候选不得报告 `ready` |
| 当前发行边界 | 安装器不含 TeX；缺失 TeX 时仍可编辑、导入/导出和生成 LaTeX 源码 | 内置候选只能显示为待验证，不能宣称安装后可编译 |

以上是仓库证据（FACT）。关于内置运行时可行性、体积和离线能力的判断均属于待验证工程推论（INFERENCE）。

## 2. 运行时选项

`runtimeId` 是持久化和日志中的稳定标识，不得使用展示文案作为 ID。

| `runtimeId` | 展示名称 | 发行方式 | 当前状态 | 可执行条件 |
| --- | --- | --- | --- | --- |
| `bundled-minimal-texlive-2025` | 内置精简运行时（TeX Live 2025） | 应用目录内置 | `unverified` | 精简组件闭包、文本 manifest、许可证清单、离线复编矩阵和安装器文件清单全部通过 |
| `bundled-extended-texlive-2025` | 内置增强运行时（TeX Live 2025 同基线扩展） | 应用目录内置 | `unverified` | 与上行相同；另需证明扩展包集合与产品主题/导出包的兼容性 |
| `system-tex` | 系统 TeX（用户自选） | 用户已有安装 | 由探测决定 | 用户选择的路径或当前进程 `PATH` 中 `xelatex`、`latexmk` 均能启动并返回版本 |

**禁止事项：** 未通过验证的内置候选不得出现在 `PATH`、不得拼接到编译命令、不得被标记为“已安装/可用”，也不得因存在探针目录而自动启用。

## 3. 状态数据契约

以下为 TypeScript 形状（实现可使用 Rust/Serde，但字段名和枚举值必须保持一致）。所有版本、大小和许可证字段都要能区分“未知”和“已确认”。

```ts
type RuntimeId =
  | "bundled-minimal-texlive-2025"
  | "bundled-extended-texlive-2025"
  | "system-tex";

type RuntimeAvailability =
  | "ready"       // 可用于 PDF 编译
  | "checking"    // 正在探测或验证
  | "missing"     // 已选择但必需工具不存在
  | "unverified"  // 候选存在描述，但证据不足，永远不可执行
  | "blocked"     // 被策略或平台阻止
  | "unsupported" // 当前平台/构建不支持
  | "error";

type VerificationState =
  | "verified"
  | "unverified"
  | "expired"
  | "not-applicable";

type OfflineState =
  | "guaranteed"    // 已验证闭包，编译不依赖网络
  | "best-effort"   // 预计可离线，但仍可能触发用户发行版行为
  | "not-guaranteed"
  | "unknown";

type ToolProbe = {
  executable: "xelatex" | "latexmk";
  available: boolean;
  path: string | null;
  version: string | null;
  exitCode: number | null;
  message: string | null;
};

type RuntimeOption = {
  id: RuntimeId;
  label: string;
  distribution: "bundled" | "system";
  baseline: "texlive-2025" | "user-selected";
  availability: RuntimeAvailability;
  usable: boolean;
  verification: {
    state: VerificationState;
    evidenceId: string | null;
    checkedAt: string | null;
  };
  version: {
    display: string | null;
    xelatex: string | null;
    latexmk: string | null;
  };
  size: {
    bytes: number | null;
    display: string | null;
    known: boolean;
  };
  licenses: Array<{
    id: string;
    label: string;
    noticePath: string | null;
    scope: "product-bundle" | "user-managed";
    status: "verified" | "pending" | "unknown";
  }>;
  offline: {
    state: OfflineState;
    reason: string;
  };
  location: {
    kind: "app-bundle" | "user-selected" | "path-search" | "none";
    path: string | null;
  };
  tools: {
    xelatex: ToolProbe | null;
    latexmk: ToolProbe | null;
  };
  reason: string | null;
};

type InstallerAssistantState = {
  schemaVersion: 1;
  platform: "windows-x64";
  selectedRuntimeId: RuntimeId | null;
  selectionSource: "default-system" | "user";
  options: RuntimeOption[];
  pdfCompile: {
    requiredTools: ["xelatex", "latexmk"];
    ready: boolean;
    blockedReason: string | null;
  };
  webview2: {
    mode: "downloadBootstrapper";
    available: boolean | null;
    version: string | null;
  };
};
```

### 3.1 字段不变量

1. `usable` 只有在 `availability === "ready"`、`verification.state === "verified"`（`system-tex` 可使用 `not-applicable`）且两个 `tools.*.available` 均为 `true` 时才允许为 `true`。
2. 内置候选在 `verification.state !== "verified"` 时必须是 `availability: "unverified"`、`usable: false`、`location.kind: "none"`、`location.path: null`。
3. 内置候选的 `size.known`、`version.display`、许可证 `status` 和 `offline.state` 不能用估算值冒充已验证值。未知值分别使用 `null`、`"待验证"` 或 `"unknown"` 的展示转换，不写入假定数值。
4. `system-tex` 的 `scope` 必须是 `user-managed`；产品不代用户分发或重新许可该发行版。
5. `pdfCompile.ready` 必须等于当前 `selectedRuntimeId` 对应选项的 `usable`。无选择、选项缺失或验证过期时为 `false`。
6. 任何运行时探测失败只能产生 `missing` 或 `error`，不得回退到另一个未验证的内置候选。
7. 选择路径只影响应用进程；安装助手不得修改用户或系统级 `PATH`，也不得在后台下载 TeX。

### 3.2 未验证候选的最小安全示例

```json
{
  "id": "bundled-minimal-texlive-2025",
  "label": "内置精简运行时（TeX Live 2025）",
  "distribution": "bundled",
  "baseline": "texlive-2025",
  "availability": "unverified",
  "usable": false,
  "verification": { "state": "unverified", "evidenceId": null, "checkedAt": null },
  "version": { "display": null, "xelatex": null, "latexmk": null },
  "size": { "bytes": null, "display": null, "known": false },
  "licenses": [],
  "offline": { "state": "unknown", "reason": "尚无可复核的组件闭包和离线编译证据" },
  "location": { "kind": "none", "path": null },
  "tools": { "xelatex": null, "latexmk": null },
  "reason": "尚未完成安装器制品、许可证和干净系统复编验证"
}
```

## 4. 状态转换与安装助手行为

### 4.1 允许的转换

| 事件 | `system-tex` | 内置候选 |
| --- | --- | --- |
| `open` | `checking` → `ready` / `missing` / `error` | `unverified`，不执行探测 |
| `select` | 保存用户选择，按路径或 `PATH` 重新探测 | 只能保持 `unverified`，选择动作应返回“尚未验证” |
| `recheck` | 重新运行 `detect_latex` 或显式路径探测 | 只刷新证据元数据，不得越过验证门禁 |
| `verifyArtifact` | 不适用 | 仅在完整证据存在时 `unverified` → `checking` → `ready` 或 `blocked` |
| `compile` | `ready` 时允许调用现有 Rust 编译命令 | `unverified`、`blocked`、`missing` 一律拒绝 |

### 4.2 UI 最低展示要求

每个选项必须同时显示：**版本**、**体积**、**许可证**、**离线状态**、当前可用性和不可用原因。

- 内置选项：显示“未验证，暂不可用”；版本/体积显示“待验证”，许可证显示“待清单确认”，离线显示“未知”。
- 系统 TeX：显示实际探测到的 `xelatex`/`latexmk` 版本和路径；体积显示“由用户管理/未计算”，许可证显示发行版自带许可责任，离线显示“无法由应用保证”。
- 只有 `ready` 的选项可作为编译目标。选中未验证候选时，编译按钮保持禁用并给出明确原因，不打开任何假定路径。
- WebView2 状态放在编辑器运行时区域，不与 TeX 选项合并为一个“环境就绪”结论。

## 5. 验证门禁（内置候选）

内置精简/增强运行时均需独立证据。下面任何一项缺失，状态都必须保持 `unverified`：

1. 固定 TeX Live 2025 的组件清单、依赖闭包、构建来源和文本 manifest。
2. `xelatex`、`latexmk`、产品主题 `.sty`、随包字体和导出项目在干净 Win10/Win11 x64 上编译通过。
3. 真实安装器文件清单、安装后路径、升级/卸载行为以及安装器 SHA-256。
4. 组件、字体、脚本、宏包和许可证/署名文件的逐项清单；不能只引用 TeX Live 总许可证。
5. 断网条件下的安装和至少一个完整 PDF 编译证据；若仍可能触发网络，则离线状态只能是 `not-guaranteed`。
6. 运行时更新/回滚策略和失败恢复行为；没有策略时不得开启“自动更新”。

## 6. 测试计划

此矩阵是实现前的验收计划；当前只执行与现有外部运行时和文档一致的只读检查，内置候选测试在制品准备完成前保持阻塞。

| 层级 | 场景 | 断言 | 证据/命令 |
| --- | --- | --- | --- |
| 契约单测 | 三个 `runtimeId`、状态枚举、JSON 序列化 | 字段齐全；未知值不被转换成已知值；schemaVersion=1 | 新增 reducer/serializer 测试 |
| 契约单测 | 内置候选默认状态 | `unverified`、`usable=false`、无路径、无估算大小/版本 | 固定 fixture，禁止读取探针目录 |
| 契约单测 | 验证门禁缺一项 | 保持 `unverified` 或转为 `blocked`，绝不 `ready` | 缺 manifest、缺许可、缺干净系统、缺离线证据各一例 |
| Rust 探测 | `PATH` 中只有 `xelatex` 或只有 `latexmk` | `ready=false`，缺失工具原因可见 | `cargo test --locked`；现有 `detect_latex` 回归 |
| Rust 探测 | 工具返回非零/版本输出异常/路径含空格 | `error` 或 `missing`，不崩溃、不修改 `PATH` | 模拟命令 fixture |
| Rust 探测 | 用户显式选择系统 TeX 目录 | 只在应用进程解析目录；两个工具可启动才 `ready` | 临时目录 + fake executable；不得写用户 PATH |
| 前端 UI | 三个选项均展示版本/体积/许可证/离线字段 | 文案不把未知值写成数字或“已就绪” | Vitest + Testing Library |
| 前端 UI | 点击未验证内置候选并编译 | 选择被拒绝或显示待验证；编译按钮禁用；不调用 Rust 编译命令 | `src/__tests__/App.test.tsx` |
| 前端 UI | 系统 TeX 缺失后重新检测 | 面板显示 `missing`；编辑和 LaTeX 源码导出仍可用 | 现有 App 环境检查回归 |
| verify 脚本 | `verify-runtime-dependencies.ps1 -Json` | 保留 WebView2/font/PDF 结果；`texBundled=false`；新增字段不改变退出码语义 | PowerShell 5.1/7，独立 `ConvertFrom-Json` |
| verify 脚本 | 无 WebView2、无 TeX、缺字体 | 非零退出码和机器可读原因；不生成可用内置 runtime 字段 | 隔离注册表/进程 PATH fixture |
| NSIS | 预装 WebView2、缺 WebView2、断网 | `downloadBootstrapper` 行为可见；安装错误不静默吞掉；不安装 TeX | 干净 Win10/Win11 x64 安装日志 |
| NSIS | 安装/升级/卸载/重装 | HKCU 卸载项、用户项目和导入导出数据边界符合文档；无 TeX 路径写入 | 安装器 SHA-256、文件清单、注册表快照 |
| 内置运行时（阻塞） | 精简/增强包安装后复编 | 只有在全部验证门禁通过后才允许 `unverified` → `ready` | 制品 manifest、编译日志、PDF 和断网证据；不执行哈希校验 |

## 7. 当前实现边界与交接

- 当前实现继续支持 `system-tex` 的 `detect_latex`，并提供受验证 manifest 保护的 app-private runtime resolver 与 `install_verified_runtime` Tauri 命令。构建时设置 `DND_RUNTIME_HTTPS_BASE_URL` 为无认证、无端口、无查询参数且以 `/` 结尾的固定 HTTPS 目录，例如 `https://downloads.example.invalid/texlive-2025/`；请求 URL 必须位于该目录且指向 `.zip`。未配置时 HTTPS 请求明确失败，`file://` 测试路径仍可用。下载使用 TLS、禁止重定向、全局 300 秒超时和 8 GiB 响应上限；运行时校验只检查 ZIP、manifest、工具探针和 smoke 编译，不执行哈希。当前尚无最终固定快照或安装器 payload。
- `bundled-minimal-texlive-2025` 与 `bundled-extended-texlive-2025` 只在契约和 UI 设计中存在，不能出现在产品运行时 PATH 或 NSIS 文件清单中。
- 运行时状态类型和门禁 helper 位于 `src/runtime-contract.ts`，未验证候选 fixture 与可执行条件有 Vitest 覆盖；任何“验证通过”状态都必须引用可复核 `evidenceId`。
- 现有安装器的 `downloadBootstrapper` 只覆盖 WebView2，不代表 TeX 可离线；离线状态必须在 TeX 运行时选项中单独表达。

### 7.1 安装器前置门禁与无 WebView2 helper

- `scripts/build-installer.ps1` 的正式入口默认要求 `bundled-minimal-texlive-2025`，并必须提供 `-RuntimePayload`、`-RuntimeManifest` 和 `-RuntimeEvidenceId`。脚本读取 ZIP 内 `runtime-manifest.json` 与独立包清单，文本核对 runtimeId、verificationState、evidenceId、文件数及必需工具条目；构建和安装不计算哈希，损坏文件由 ZIP、manifest、工具探针和 smoke 编译识别，不能宣称具备哈希级完整性保证。只有显式 `-DevelopmentSystemOnly -RuntimeId system-tex` 才允许生成无精简 payload 的开发安装包。
- `bundled-extended-texlive-2025` 不允许把大型增强包塞入普通 NSIS 文件段；它必须由固定 HTTPS catalog 下载。当前下载流程只执行 URL、ZIP、manifest、工具探针和 smoke 校验，不执行哈希校验。
- 原生 helper 支持 `dnd-module-studio.exe --install-runtime <runtime-id> <artifact-url>`，在 WebView2/Tauri 窗口启动前执行 ZIP、manifest、工具探针、smoke、原子切换和回滚逻辑，并将阶段/字节数写到 stdout；参数错误返回退出码 2，安装失败返回退出码 1。
- 当前 0.9.6 安装包已将经过 manifest 验证的精简运行时 ZIP 写入 NSIS 文件清单，并通过 `nsDialogs` 接入三选项安装页。精简版在安装阶段安装并完成 smoke 编译，增强版先启用精简版，再启动后台下载任务。系统 TeX 仍只由应用进程探测，不修改用户或系统 `PATH`。
- 精简运行时已完成另一台 Windows 设备的安装、实际 PDF 编译和卸载验收。增强运行时已完成另一台设备的下载、后台任务、重试、安装、切换和实际 PDF 编译验收。精简 payload 与随包字体公开分发前的逐组件许可证闭包仍属于发布门槛；增强完整快照未由当前安装器交付。

