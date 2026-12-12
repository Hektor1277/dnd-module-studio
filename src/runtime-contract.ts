/**
 * Shared runtime state contract for the Installer Assistant and the Tauri
 * runtime resolver. Unknown artifact evidence stays unknown until verification
 * produces an evidence id; a path alone never makes a runtime executable.
 */
export type RuntimeId =
  | "bundled-minimal-texlive-2025"
  | "bundled-extended-texlive-2025"
  | "system-tex";

export type RuntimeAvailability =
  | "ready"
  | "checking"
  | "missing"
  | "unverified"
  | "blocked"
  | "unsupported"
  | "error";

export type VerificationState = "verified" | "unverified" | "expired" | "not-applicable";
export type OfflineState = "guaranteed" | "best-effort" | "not-guaranteed" | "unknown";

export interface RuntimeToolProbe {
  executable: "xelatex" | "latexmk";
  available: boolean;
  path: string | null;
  version: string | null;
  exitCode: number | null;
  message: string | null;
}

export interface RuntimeOption {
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
  version: { display: string | null; xelatex: string | null; latexmk: string | null };
  size: { bytes: number | null; display: string | null; known: boolean };
  licenses: Array<{
    id: string;
    label: string;
    noticePath: string | null;
    scope: "product-bundle" | "user-managed";
    status: "verified" | "pending" | "unknown";
  }>;
  offline: { state: OfflineState; reason: string };
  location: { kind: "app-bundle" | "user-selected" | "path-search" | "none"; path: string | null };
  tools: { xelatex: RuntimeToolProbe | null; latexmk: RuntimeToolProbe | null };
  reason: string | null;
}

export interface InstallerAssistantState {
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
  webview2: { mode: "downloadBootstrapper"; available: boolean | null; version: string | null };
}

export interface RuntimeInstallRequest {
  runtimeId: Exclude<RuntimeId, "system-tex">;
  artifactUrl: string;
}

export interface RuntimeInstallResult {
  runtimeId: Exclude<RuntimeId, "system-tex">;
  availability: "ready";
  verificationState: "verified";
  evidenceId: string;
  root: string;
  downloadedBytes: number;
}

/** The only condition under which a runtime can be selected for compilation. */
export function runtimeOptionUsable(option: RuntimeOption): boolean {
  return option.usable
    && option.availability === "ready"
    && (option.id === "system-tex"
      ? option.verification.state === "not-applicable"
      : option.verification.state === "verified" && Boolean(option.verification.evidenceId))
    && option.tools.xelatex?.available === true
    && option.tools.latexmk?.available === true;
}

/** Safe fixture used before a bundled artifact has passed release verification. */
export function unverifiedBundledRuntime(id: Exclude<RuntimeId, "system-tex">): RuntimeOption {
  return {
    id,
    label: id === "bundled-minimal-texlive-2025" ? "内置精简运行时（TeX Live 2025）" : "内置增强运行时（TeX Live 2025）",
    distribution: "bundled",
    baseline: "texlive-2025",
    availability: "unverified",
    usable: false,
    verification: { state: "unverified", evidenceId: null, checkedAt: null },
    version: { display: null, xelatex: null, latexmk: null },
    size: { bytes: null, display: null, known: false },
    licenses: [],
    offline: { state: "unknown", reason: "尚无可复核的组件闭包和离线编译证据" },
    location: { kind: "none", path: null },
    tools: { xelatex: null, latexmk: null },
    reason: "尚未完成安装器制品、许可证和干净系统复编验证",
  };
}
