// The binary is a GUI application in both development and release builds.
// Keep this crate aligned with main.rs so a debug launch does not expose a
// separate Windows console either.
#![cfg_attr(windows, windows_subsystem = "windows")]

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use fs2::{available_space, FileExt};
use serde::Deserialize;
use serde::Serialize;
use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::Command,
    sync::{Mutex, OnceLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::command;
use tauri::Emitter;
use tauri::Manager;
use ureq::Agent;
use url::Url;
use zip::ZipArchive;

fn background_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    command
}

const MAX_ARCHIVE_BYTES: u64 = 8 * 1024 * 1024 * 1024;
const MAX_EXPANDED_BYTES: u64 = 24 * 1024 * 1024 * 1024;
// The verified full TeX Live 2025 snapshot has 241,081 entries. Keep a bounded
// margin while retaining the archive and expanded-byte limits below.
const MAX_ZIP_ENTRIES: usize = 300_000;
const MIN_FREE_RESERVE_BYTES: u64 = 512 * 1024 * 1024;
const OFFICIAL_TEXLIVE_2025_BASE_URL: &str =
    "https://ftp.tu-chemnitz.de/pub/tug/historic/systems/texlive/2025/tlnet-final/";
const OFFICIAL_TEXLIVE_2025_INSTALLER_URL: &str =
    "https://ftp.tu-chemnitz.de/pub/tug/historic/systems/texlive/2025/tlnet-final/install-tl.zip";
const EXTENDED_JOB_STATE_FILE: &str = ".extended-texlive-job.json";
const EXTENDED_JOB_LOCK_FILE: &str = ".extended-texlive-job.lock";
const EXTENDED_JOB_TOKEN_FILE: &str = ".extended-texlive-job.token";

const STORM_ISLE_THEME: &str = include_str!("../../themes/storm-isle/dnd-module.sty");
const OFFICIAL_5E_THEME: &str = include_str!("../../themes/official-5e/dnd-module.sty");

/// A font file embedded in the desktop binary and staged next to the style file
/// so `fontspec`'s `Path=fonts/` lookup works in the temporary build directory.
struct ThemeFont {
    file: &'static str,
    bytes: &'static [u8],
}

const OFFICIAL_5E_FONTS: &[ThemeFont] = &[
    ThemeFont {
        file: "Bookinsanity.otf",
        bytes: include_bytes!("../../themes/official-5e/fonts/Bookinsanity.otf"),
    },
    ThemeFont {
        file: "BookinsanityBold.otf",
        bytes: include_bytes!("../../themes/official-5e/fonts/BookinsanityBold.otf"),
    },
    ThemeFont {
        file: "BookinsanityItalic.otf",
        bytes: include_bytes!("../../themes/official-5e/fonts/BookinsanityItalic.otf"),
    },
    ThemeFont {
        file: "BookinsanityBoldItalic.otf",
        bytes: include_bytes!("../../themes/official-5e/fonts/BookinsanityBoldItalic.otf"),
    },
    ThemeFont {
        file: "MrEavesSmallCaps.otf",
        bytes: include_bytes!("../../themes/official-5e/fonts/MrEavesSmallCaps.otf"),
    },
    ThemeFont {
        file: "NodestoCapsCondensed.otf",
        bytes: include_bytes!("../../themes/official-5e/fonts/NodestoCapsCondensed.otf"),
    },
    ThemeFont {
        file: "NodestoCapsCondensedBold.otf",
        bytes: include_bytes!("../../themes/official-5e/fonts/NodestoCapsCondensedBold.otf"),
    },
    ThemeFont {
        file: "ScalySans.otf",
        bytes: include_bytes!("../../themes/official-5e/fonts/ScalySans.otf"),
    },
    ThemeFont {
        file: "ScalySansBold.otf",
        bytes: include_bytes!("../../themes/official-5e/fonts/ScalySansBold.otf"),
    },
    ThemeFont {
        file: "ScalySansItalic.otf",
        bytes: include_bytes!("../../themes/official-5e/fonts/ScalySansItalic.otf"),
    },
    ThemeFont {
        file: "ScalySansBoldItalic.otf",
        bytes: include_bytes!("../../themes/official-5e/fonts/ScalySansBoldItalic.otf"),
    },
    ThemeFont {
        file: "ScalySansCaps.otf",
        bytes: include_bytes!("../../themes/official-5e/fonts/ScalySansCaps.otf"),
    },
];

/// CJK fallback fonts needed by every theme when the host has no Chinese font.
/// They are staged into the same `fonts/` directory, so both style files can
/// reference static Regular/Bold instances without relying on variable-font
/// collection indexes that older xdvipdfmx builds reject.
const SHARED_FONTS: &[ThemeFont] = &[
    ThemeFont {
        file: "NotoSansSC.ttf",
        bytes: include_bytes!("../../themes/fonts/NotoSansSC.ttf"),
    },
    ThemeFont {
        file: "NotoSerifSC-Regular.ttf",
        bytes: include_bytes!("../../themes/fonts/NotoSerifSC-Regular.ttf"),
    },
    ThemeFont {
        file: "NotoSerifSC-Bold.ttf",
        bytes: include_bytes!("../../themes/fonts/NotoSerifSC-Bold.ttf"),
    },
    ThemeFont {
        file: "NotoSansSC-Regular.ttf",
        bytes: include_bytes!("../../themes/fonts/NotoSansSC-Regular.ttf"),
    },
    ThemeFont {
        file: "NotoSansSC-Bold.ttf",
        bytes: include_bytes!("../../themes/fonts/NotoSansSC-Bold.ttf"),
    },
];

/**
 * Resolve the style source and bundled fonts for a theme id.
 *
 * @param theme Theme id sent by the editor.
 * @returns The embedded style source and the font files to stage beside it.
 * @throws When the id is not a theme this build knows about.
 */
fn theme_assets(theme: &str) -> Result<(&'static str, &'static [ThemeFont]), String> {
    match theme {
        "storm-isle" => Ok((STORM_ISLE_THEME, &[])),
        "official-5e" => Ok((OFFICIAL_5E_THEME, OFFICIAL_5E_FONTS)),
        other => Err(format!("未知主题：{other}")),
    }
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ToolDiagnostic {
    executable: String,
    available: bool,
    path: Option<String>,
    version: Option<String>,
    exit_code: Option<i32>,
    status: String,
    message: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct LatexDiagnostic {
    runtime_id: String,
    xelatex: ToolDiagnostic,
    latexmk: ToolDiagnostic,
    ready: bool,
    install_hint: String,
}

#[command]
fn detect_latex(runtime_id: Option<String>) -> serde_json::Value {
    serde_json::to_value(latex_environment_for_runtime(runtime_id.as_deref())).unwrap_or_else(
        |_| {
            serde_json::json!({
                "runtimeId": runtime_id.unwrap_or_else(|| "system-tex".to_string()),
                "xelatex": { "executable": "xelatex", "available": false, "status": "failed" },
                "latexmk": { "executable": "latexmk", "available": false, "status": "failed" },
                "ready": false,
                "installHint": "无法读取 LaTeX 环境状态。"
            })
        },
    )
}

fn latex_environment() -> LatexDiagnostic {
    let xelatex = probe_tool("xelatex", &["--version"]);
    let latexmk = probe_tool("latexmk", &["-v"]);
    latex_diagnostic("system-tex", xelatex, latexmk)
}

fn latex_environment_for_runtime(runtime_id: Option<&str>) -> LatexDiagnostic {
    match runtime_id.unwrap_or("system-tex") {
        "system-tex" => latex_environment(),
        "bundled-minimal-texlive-2025" | "bundled-extended-texlive-2025" => {
            match resolve_verified_runtime(runtime_id.unwrap_or_default()) {
                Ok(runtime) => {
                    latex_diagnostic(runtime.runtime_id, runtime.xelatex, runtime.latexmk)
                }
                Err(error) => unverified_runtime_diagnostic(runtime_id.unwrap_or_default(), error),
            }
        }
        other => unverified_runtime_diagnostic(other, format!("不支持的 LaTeX 运行时：{other}")),
    }
}

fn latex_diagnostic(
    runtime_id: impl Into<String>,
    xelatex: ToolDiagnostic,
    latexmk: ToolDiagnostic,
) -> LatexDiagnostic {
    let ready = xelatex.available && latexmk.available;
    let install_hint = if ready {
        String::new()
    } else {
        let missing = [&xelatex, &latexmk]
            .into_iter()
            .filter(|tool| !tool.available)
            .map(|tool| tool.executable.as_str())
            .collect::<Vec<_>>();
        format!(
            "LaTeX 环境未就绪（缺少或无法运行：{}）。请安装 TeX Live 或 MiKTeX（含 XeLaTeX 和 latexmk），将其 bin 目录加入 PATH 后重启编辑器。",
            missing.join("、")
        )
    };
    LatexDiagnostic {
        runtime_id: runtime_id.into(),
        xelatex,
        latexmk,
        ready,
        install_hint,
    }
}

fn unverified_runtime_diagnostic(runtime_id: &str, reason: String) -> LatexDiagnostic {
    LatexDiagnostic {
        runtime_id: runtime_id.to_string(),
        xelatex: unavailable_tool("xelatex", "unverified", reason.clone()),
        latexmk: unavailable_tool("latexmk", "unverified", reason.clone()),
        ready: false,
        install_hint: reason,
    }
}

fn unavailable_tool(executable: &str, status: &str, message: String) -> ToolDiagnostic {
    ToolDiagnostic {
        executable: executable.to_string(),
        available: false,
        path: None,
        version: None,
        exit_code: None,
        status: status.to_string(),
        message,
    }
}

#[derive(Debug)]
struct ResolvedRuntime {
    runtime_id: String,
    root: PathBuf,
    xelatex: ToolDiagnostic,
    latexmk: ToolDiagnostic,
    latexmk_script: Option<PathBuf>,
    perl_launcher: Option<PathBuf>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeManifest {
    schema_version: u32,
    runtime_id: String,
    verification_state: String,
    evidence_id: Option<String>,
    xelatex: String,
    latexmk: String,
    #[serde(default)]
    perl: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeInstallRequest {
    runtime_id: String,
    artifact_url: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeInstallResult {
    runtime_id: String,
    availability: String,
    verification_state: String,
    evidence_id: String,
    root: String,
    downloaded_bytes: u64,
    cleanup_warnings: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeSelection {
    schema_version: u32,
    runtime_id: String,
}

fn validate_runtime_id(runtime_id: &str) -> Result<(), String> {
    if matches!(
        runtime_id,
        "system-tex" | "bundled-minimal-texlive-2025" | "bundled-extended-texlive-2025"
    ) {
        Ok(())
    } else {
        Err(format!("不支持的 LaTeX 运行时：{runtime_id}"))
    }
}

fn runtime_selection_path() -> Result<PathBuf, String> {
    app_private_runtime_root("system-tex")?
        .parent()
        .map(|parent| parent.join("selection.json"))
        .ok_or_else(|| "无法确定运行时选择配置目录".to_string())
}

fn read_runtime_selection_at(path: &Path) -> String {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<RuntimeSelection>(&text).ok())
        .filter(|selection| {
            selection.schema_version == 1 && validate_runtime_id(&selection.runtime_id).is_ok()
        })
        .map(|selection| selection.runtime_id)
        .unwrap_or_else(|| "system-tex".to_string())
}

fn write_runtime_selection_at(path: &Path, runtime_id: &str) -> Result<(), String> {
    validate_runtime_id(runtime_id)?;
    let parent = path
        .parent()
        .ok_or_else(|| "无法确定运行时选择配置目录".to_string())?;
    fs::create_dir_all(parent).map_err(|error| format!("无法创建运行时选择配置目录：{error}"))?;
    let payload = serde_json::to_vec(&RuntimeSelection {
        schema_version: 1,
        runtime_id: runtime_id.to_string(),
    })
    .map_err(|error| format!("无法序列化运行时选择：{error}"))?;
    fs::write(path, payload).map_err(|error| format!("无法保存运行时选择：{error}"))
}

#[command]
fn get_runtime_selection() -> Result<String, String> {
    Ok(read_runtime_selection_at(&runtime_selection_path()?))
}

#[command]
fn set_runtime_selection(runtime_id: String) -> Result<(), String> {
    write_runtime_selection_at(&runtime_selection_path()?, &runtime_id)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
struct ExtendedJobStatus {
    stage: String,
    detail: String,
}

fn extended_job_status_path() -> Result<PathBuf, String> {
    let root = app_private_runtime_root("bundled-extended-texlive-2025")?;
    root.parent()
        .map(|parent| parent.join(EXTENDED_JOB_STATE_FILE))
        .ok_or_else(|| "无法确定增强版运行时状态目录".to_string())
}

fn extended_job_lock_path() -> Result<PathBuf, String> {
    let root = app_private_runtime_root("bundled-extended-texlive-2025")?;
    root.parent()
        .map(|parent| parent.join(EXTENDED_JOB_LOCK_FILE))
        .ok_or_else(|| "无法确定增强版运行时锁目录".to_string())
}

fn extended_job_token_path() -> Result<PathBuf, String> {
    Ok(extended_job_status_path()?.with_file_name(EXTENDED_JOB_TOKEN_FILE))
}

fn normalized_extended_job_status(stage: &str, detail: impl Into<String>) -> ExtendedJobStatus {
    let stage = match stage {
        "idle" | "starting" | "downloading" | "installing" | "testing" | "ready" | "failed" => {
            stage
        }
        _ => "failed",
    };
    ExtendedJobStatus {
        stage: stage.to_string(),
        detail: detail.into(),
    }
}

fn read_extended_job_status_at(path: &Path) -> Option<ExtendedJobStatus> {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<ExtendedJobStatus>(&text).ok())
        .map(|status| normalized_extended_job_status(&status.stage, status.detail))
}

fn write_extended_job_status_at(path: &Path, status: &ExtendedJobStatus) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "无法确定增强版运行时状态目录".to_string())?;
    fs::create_dir_all(parent).map_err(|error| format!("无法创建增强版运行时状态目录：{error}"))?;
    let payload =
        serde_json::to_vec(status).map_err(|error| format!("无法序列化增强版任务状态：{error}"))?;
    let temporary = path.with_extension(format!("json.tmp-{}", std::process::id()));
    let mut file = File::create(&temporary)
        .map_err(|error| format!("无法创建增强版任务状态临时文件：{error}"))?;
    file.write_all(&payload)
        .map_err(|error| format!("无法写入增强版任务状态：{error}"))?;
    file.sync_all()
        .map_err(|error| format!("无法持久化增强版任务状态：{error}"))?;
    drop(file);
    fs::rename(&temporary, path).map_err(|error| format!("无法原子提交增强版任务状态：{error}"))
}

fn extended_job_is_active(stage: &str) -> bool {
    matches!(stage, "starting" | "downloading" | "installing" | "testing")
}

fn extended_job_lock_is_busy(error: &io::Error) -> bool {
    error.kind() == io::ErrorKind::WouldBlock || matches!(error.raw_os_error(), Some(32 | 33))
}

fn acquire_extended_job_lock() -> Result<File, String> {
    let path = extended_job_lock_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(path)
        .map_err(|error| format!("无法打开增强版任务锁：{error}"))?;
    file.try_lock_exclusive().map_err(|error| {
        if extended_job_lock_is_busy(&error) {
            "增强版 TeX Live 安装任务正在运行".to_string()
        } else {
            format!("无法取得增强版任务锁：{error}")
        }
    })?;
    Ok(file)
}

fn wait_for_extended_job_lock() -> Result<File, String> {
    let path = extended_job_lock_path()?;
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(path)
        .map_err(|error| format!("无法打开增强版任务锁：{error}"))?;
    file.lock_exclusive()
        .map_err(|error| format!("无法取得增强版任务锁：{error}"))?;
    Ok(file)
}

fn extended_job_start_is_recent(path: &Path, status: &ExtendedJobStatus) -> bool {
    status.stage == "starting"
        && fs::metadata(path)
            .ok()
            .and_then(|meta| meta.modified().ok())
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|elapsed| elapsed < Duration::from_secs(10))
}

fn existing_extended_runtime_ready() -> bool {
    resolve_verified_runtime("bundled-extended-texlive-2025").is_ok()
}

fn recover_interrupted_extended_runtime(parent: &Path) -> Result<(), String> {
    const ID: &str = "bundled-extended-texlive-2025";
    let target = parent.join(ID);
    if resolve_verified_runtime_at(ID, &target).is_ok() {
        return Ok(());
    }
    let prefix = format!(".{ID}.backup-");
    let backups = fs::read_dir(parent)
        .map_err(|error| format!("无法检查旧运行时备份：{error}"))?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with(&prefix))
        })
        .collect::<Vec<_>>();
    if backups.is_empty() {
        return Ok(());
    }
    if backups.len() != 1 {
        return Err("发现多个旧运行时备份，无法自动判断恢复对象".to_string());
    }
    let backup = &backups[0];
    resolve_verified_runtime_at(ID, backup)
        .map_err(|error| format!("旧运行时备份验证失败：{error}"))?;
    if target.exists() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|error| error.to_string())?
            .as_nanos();
        rename_with_retry(&target, &parent.join(format!(".{ID}.interrupted-{stamp}")))
            .map_err(|error| format!("无法暂存中断后的运行时：{error}"))?;
    }
    rename_with_retry(backup, &target).map_err(|error| format!("无法恢复旧运行时备份：{error}"))?;
    Ok(())
}

#[command]
fn extended_job_status() -> Result<ExtendedJobStatus, String> {
    let path = extended_job_status_path()?;
    let status = read_extended_job_status_at(&path)
        .unwrap_or_else(|| normalized_extended_job_status("idle", "尚未启动增强版 TeX Live 安装"));
    let lock = match acquire_extended_job_lock() {
        Ok(lock) => lock,
        Err(error) if error.contains("正在运行") && extended_job_is_active(&status.stage) => {
            return Ok(status)
        }
        Err(error) if error.contains("正在运行") => {
            return Ok(normalized_extended_job_status(
                "installing",
                "增强版安装任务正在运行",
            ))
        }
        Err(error) => return Err(error),
    };
    if existing_extended_runtime_ready() {
        return Ok(normalized_extended_job_status(
            "ready",
            "增强版 TeX Live 已安装并通过验证",
        ));
    }
    if extended_job_is_active(&status.stage) {
        if extended_job_start_is_recent(&path, &status) {
            return Ok(status);
        }
        let interrupted =
            normalized_extended_job_status("failed", "增强版安装任务中断，可重新启动");
        write_extended_job_status_at(&path, &interrupted)?;
        return Ok(interrupted);
    }
    if status.stage == "ready" {
        return Ok(normalized_extended_job_status(
            "failed",
            "增强版运行时已丢失或验证失败，可重新安装",
        ));
    }
    let _ = lock.unlock();
    Ok(status)
}

fn start_extended_job_process() -> Result<(), String> {
    let path = extended_job_status_path()?;
    let lock = match acquire_extended_job_lock() {
        Ok(lock) => lock,
        Err(error) if error.contains("正在运行") => return Ok(()),
        Err(error) => return Err(error),
    };
    if existing_extended_runtime_ready() {
        return Ok(());
    }
    if let Some(status) = read_extended_job_status_at(&path) {
        if extended_job_start_is_recent(&path, &status) {
            return Ok(());
        }
    }
    let token = format!(
        "{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|error| error.to_string())?
            .as_nanos()
    );
    fs::write(extended_job_token_path()?, &token)
        .map_err(|error| format!("无法保存增强版任务启动令牌：{error}"))?;
    write_extended_job_status_at(
        &path,
        &normalized_extended_job_status("starting", "正在启动增强版 TeX Live 安装"),
    )?;
    let current_exe =
        std::env::current_exe().map_err(|error| format!("无法定位编辑器进程：{error}"))?;
    let spawned = background_command(current_exe)
        .arg("--extended-job-worker")
        .arg(&token)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|error| format!("无法启动后台增强版 TeX Live 任务：{error}"));
    let _ = lock.unlock();
    if let Err(error) = spawned {
        write_extended_job_status_at(&path, &normalized_extended_job_status("failed", &error))?;
        return Err(error);
    }
    Ok(())
}

#[command]
fn start_extended_job() -> Result<(), String> {
    start_extended_job_process()
}

pub fn start_extended_job_from_cli() -> i32 {
    match start_extended_job_process() {
        Ok(()) => 0,
        Err(error) => {
            installer_diagnostic("extended-job failed", &error);
            1
        }
    }
}

pub fn extended_job_status_from_cli() -> i32 {
    match extended_job_status() {
        Ok(status) => match serde_json::to_string(&status) {
            Ok(json) => {
                println!("{json}");
                0
            }
            Err(error) => {
                eprintln!("extended-job status serialization failed: {error}");
                1
            }
        },
        Err(error) => {
            eprintln!("extended-job status failed: {error}");
            1
        }
    }
}

pub fn extended_job_worker_from_cli(args: &[String]) -> i32 {
    let token = match args {
        [token] => token,
        _ => return 2,
    };
    let lock = match wait_for_extended_job_lock() {
        Ok(lock) => lock,
        Err(_) => return 1,
    };
    let token_path = match extended_job_token_path() {
        Ok(path) => path,
        Err(_) => return 1,
    };
    if fs::read_to_string(token_path).ok().as_deref() != Some(token.as_str()) {
        return 0;
    }
    let path = match extended_job_status_path() {
        Ok(path) => path,
        Err(_) => return 1,
    };
    let set_status = |stage: &str, detail: &str| {
        let _ = write_extended_job_status_at(&path, &normalized_extended_job_status(stage, detail));
    };
    set_status("starting", "正在准备增强版 TeX Live 安装");
    let root = match app_private_runtime_root("bundled-extended-texlive-2025") {
        Ok(root) => root,
        Err(error) => {
            set_status("failed", &error);
            return 1;
        }
    };
    let parent = match root.parent() {
        Some(parent) => parent.to_path_buf(),
        None => {
            set_status("failed", "无法确定增强版运行时目录");
            return 1;
        }
    };
    if let Err(error) = recover_interrupted_extended_runtime(&parent) {
        set_status("failed", &error);
        return 1;
    }
    if existing_extended_runtime_ready() {
        set_status("ready", "增强版 TeX Live 已安装并通过验证");
        return 0;
    }
    let result = install_runtime_from_source_with_progress(
        "bundled-extended-texlive-2025",
        &ArtifactSource::Https(
            Url::parse(OFFICIAL_TEXLIVE_2025_INSTALLER_URL).expect("fixed official URL"),
        ),
        &parent,
        |stage, bytes| {
            let mapped = match stage {
                "downloading" => "downloading",
                "extracting" | "switching" | "official-installer-running" => "installing",
                "smoke-compiling" => "testing",
                "ready" => "ready",
                _ => "installing",
            };
            let detail = match stage {
                "downloading" => format!("正在下载官方安装器：{} MiB", bytes / (1024 * 1024)),
                "official-installer-running" => format!("官方安装器正在运行：{} 分钟", bytes / 60),
                "smoke-compiling" => "正在验证增强版 TeX Live 编译能力".to_string(),
                _ => "增强版 TeX Live 后台安装进行中".to_string(),
            };
            let previous = read_extended_job_status_at(&path);
            if previous
                .as_ref()
                .is_none_or(|old| old.stage != mapped || old.detail != detail)
            {
                set_status(mapped, &detail);
            }
        },
    );
    match result {
        Ok(_) => {
            set_status("ready", "增强版 TeX Live 已安装并通过验证");
            let _ = lock.unlock();
            0
        }
        Err(error) => {
            set_status("failed", &error);
            let _ = lock.unlock();
            1
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeInstallProgress {
    runtime_id: String,
    stage: String,
    downloaded_bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeReleaseOption {
    runtime_id: String,
    method: String,
    artifact_url: Option<String>,
    available: bool,
    reason: Option<String>,
}

#[command]
fn runtime_install_catalog() -> Vec<RuntimeReleaseOption> {
    [
        (
            "bundled-minimal-texlive-2025",
            option_env!("DND_RUNTIME_MINIMAL_URL"),
            None::<&str>,
        ),
        (
            "bundled-extended-texlive-2025",
            option_env!("DND_RUNTIME_EXTENDED_URL").or(Some(OFFICIAL_TEXLIVE_2025_INSTALLER_URL)),
            None,
        ),
    ]
    .into_iter()
    .map(|(runtime_id, url, _)| {
        let valid = if runtime_id == "bundled-extended-texlive-2025" {
            url.ok_or_else(|| "官方 TeX Live 2025 下载地址缺失".to_string())
                .and_then(|url| resolve_artifact_source(url).map(|_| ()))
        } else {
            url.ok_or_else(|| "此运行时尚未发布固定下载制品".to_string())
                .and_then(|url| resolve_artifact_source(url).map(|_| ()))
        };
        RuntimeReleaseOption {
            runtime_id: runtime_id.to_string(),
            method: if runtime_id == "bundled-extended-texlive-2025" {
                "official-texlive".to_string()
            } else {
                "verified-archive".to_string()
            },
            artifact_url: valid.as_ref().ok().and(url.map(str::to_string)),
            available: valid.is_ok(),
            reason: valid.err(),
        }
    })
    .collect()
}

static INSTALLING_RUNTIME_IDS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

struct RuntimeInstallGuard(String);

impl RuntimeInstallGuard {
    fn acquire(runtime_id: &str) -> Result<Self, String> {
        let mut active = INSTALLING_RUNTIME_IDS
            .get_or_init(|| Mutex::new(HashSet::new()))
            .lock()
            .map_err(|_| "运行时安装锁已损坏".to_string())?;
        if !active.insert(runtime_id.to_string()) {
            return Err(format!("运行时 {runtime_id} 正在安装，请等待完成"));
        }
        Ok(Self(runtime_id.to_string()))
    }
}

impl Drop for RuntimeInstallGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = INSTALLING_RUNTIME_IDS
            .get_or_init(|| Mutex::new(HashSet::new()))
            .lock()
        {
            active.remove(&self.0);
        }
    }
}

#[command]
async fn install_verified_runtime(
    app: tauri::AppHandle,
    request: RuntimeInstallRequest,
) -> Result<RuntimeInstallResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = RuntimeInstallGuard::acquire(&request.runtime_id)?;
        let artifact_url = request
            .artifact_url
            .as_deref()
            .or_else(|| {
                (request.runtime_id == "bundled-extended-texlive-2025")
                    .then_some(OFFICIAL_TEXLIVE_2025_INSTALLER_URL)
            })
            .ok_or_else(|| "该运行时缺少下载地址".to_string())?;
        let artifact = resolve_artifact_source(artifact_url)?;
        let root = app_private_runtime_root(&request.runtime_id)?;
        let parent = root
            .parent()
            .ok_or_else(|| "无法确定应用私有运行时父目录".to_string())?
            .to_path_buf();
        let result = install_runtime_from_source_with_progress(
            &request.runtime_id,
            &artifact,
            &parent,
            |stage, downloaded_bytes| {
                let _ = app.emit(
                    "runtime-install-progress",
                    RuntimeInstallProgress {
                        runtime_id: request.runtime_id.clone(),
                        stage: stage.to_string(),
                        downloaded_bytes,
                    },
                );
            },
        )?;
        write_runtime_selection_at(&runtime_selection_path()?, &request.runtime_id)?;
        Ok(result)
    })
    .await
    .map_err(|error| format!("运行时安装任务异常终止：{error}"))?
}

enum ArtifactSource {
    File(PathBuf),
    Https(Url),
}

fn resolve_artifact_source(value: &str) -> Result<ArtifactSource, String> {
    let url = Url::parse(value).map_err(|error| format!("制品 URL 无效：{error}"))?;
    match url.scheme() {
        "file" => url
            .to_file_path()
            .map(ArtifactSource::File)
            .map_err(|_| "file:// 制品 URL 必须指向绝对本地路径".to_string()),
        "https" => {
            let base =
                option_env!("DND_RUNTIME_HTTPS_BASE_URL").unwrap_or(OFFICIAL_TEXLIVE_2025_BASE_URL);
            validate_https_artifact_url(&url, base).map(ArtifactSource::Https)
        }
        "http" => Err("拒绝不安全的 http:// runtime 制品地址；必须使用 HTTPS".to_string()),
        other => Err(format!(
            "不支持的 runtime 制品协议：{other}；仅允许 file:// 或 HTTPS"
        )),
    }
}

fn validate_https_artifact_url(url: &Url, configured_base: &str) -> Result<Url, String> {
    let base = Url::parse(configured_base)
        .map_err(|error| format!("固定 HTTPS runtime 制品地址无效：{error}"))?;
    if base.scheme() != "https"
        || base.host_str().is_none()
        || base.port().is_some()
        || base.username() != ""
        || base.password().is_some()
        || base.query().is_some()
        || base.fragment().is_some()
        || !base.path().ends_with('/')
    {
        return Err(
            "固定 HTTPS runtime 制品地址必须是无认证、无端口、无查询的 HTTPS 目录 URL".to_string(),
        );
    }
    if url.scheme() != "https"
        || url.host_str().is_none()
        || url.port().is_some()
        || url.username() != ""
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("runtime 制品 HTTPS URL 必须是无认证、无端口、无查询的 HTTPS 地址".to_string());
    }
    if !url
        .host_str()
        .zip(base.host_str())
        .map(|(actual, expected)| actual.eq_ignore_ascii_case(expected))
        .unwrap_or(false)
        || !url.path().starts_with(base.path())
    {
        return Err("runtime 制品 HTTPS URL 不在固定发布目录内".to_string());
    }
    if url
        .path_segments()
        .map(|mut segments| segments.any(|segment| segment == "." || segment == ".."))
        .unwrap_or(true)
    {
        return Err("runtime 制品 HTTPS URL 包含不安全路径段".to_string());
    }
    let path = url.path().to_ascii_lowercase();
    if !path.ends_with(".zip") && !path.ends_with(".exe") {
        return Err("runtime 制品 HTTPS URL 必须指向 .zip 或官方安装器 .exe 文件".to_string());
    }
    Ok(url.clone())
}

#[cfg(test)]
fn install_runtime_from_archive(
    runtime_id: &str,
    artifact: &Path,
    parent: &Path,
) -> Result<RuntimeInstallResult, String> {
    install_runtime_from_source(
        runtime_id,
        &ArtifactSource::File(artifact.to_path_buf()),
        parent,
    )
}

#[cfg(test)]
fn install_runtime_from_source(
    runtime_id: &str,
    source: &ArtifactSource,
    parent: &Path,
) -> Result<RuntimeInstallResult, String> {
    install_runtime_from_source_with_progress(runtime_id, source, parent, |_, _| {})
}

fn install_runtime_from_source_with_progress(
    runtime_id: &str,
    source: &ArtifactSource,
    parent: &Path,
    mut progress: impl FnMut(&str, u64),
) -> Result<RuntimeInstallResult, String> {
    if !matches!(
        runtime_id,
        "bundled-minimal-texlive-2025" | "bundled-extended-texlive-2025"
    ) {
        return Err(format!("不支持安装的内置 LaTeX 运行时：{runtime_id}"));
    }
    if let ArtifactSource::File(artifact) = source {
        if !artifact.is_file() {
            return Err("制品文件不存在".to_string());
        }
    }
    if !parent.is_absolute() {
        return Err("应用私有运行时父目录必须是绝对路径".to_string());
    }
    fs::create_dir_all(parent).map_err(|error| format!("无法创建运行时目录：{error}"))?;
    let required_download_space = match source {
        ArtifactSource::File(path) => fs::metadata(path)
            .map(|meta| meta.len())
            .map_err(|error| format!("无法读取制品大小：{error}"))?,
        ArtifactSource::Https(_) => 0,
    };
    let available =
        available_space(parent).map_err(|error| format!("无法检查运行时磁盘空间：{error}"))?;
    if available < required_download_space.saturating_add(MIN_FREE_RESERVE_BYTES) {
        return Err(format!(
            "运行时磁盘空间不足：下载前至少需要 {} 字节可用空间",
            required_download_space.saturating_add(MIN_FREE_RESERVE_BYTES)
        ));
    }
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_nanos();
    let transaction = parent.join(format!(".runtime-install-{stamp}-{}", std::process::id()));
    let result: Result<RuntimeInstallResult, String> = (|| {
        fs::create_dir_all(&transaction)
            .map_err(|error| format!("无法创建安装临时目录：{error}"))?;
        let staged_archive = transaction.join("artifact.zip");
        progress("downloading", 0);
        download_artifact(source, &staged_archive, &mut progress)?;
        let downloaded_bytes = fs::metadata(&staged_archive)
            .map_err(|e| e.to_string())?
            .len();
        let extracted = transaction.join("runtime");
        fs::create_dir_all(&extracted)
            .map_err(|error| format!("无法创建运行时解压目录：{error}"))?;
        progress("extracting", downloaded_bytes);
        if runtime_id == "bundled-extended-texlive-2025" {
            install_official_texlive_archive(&staged_archive, &extracted, parent, &mut progress)?;
        } else {
            extract_runtime_archive(&staged_archive, &extracted, parent)?;
        }
        let verified = resolve_verified_runtime_at(runtime_id, &extracted)?;
        progress("smoke-compiling", downloaded_bytes);
        runtime_smoke_compile(&verified)?;
        let manifest_path = extracted.join("runtime-manifest.json");
        let manifest: RuntimeManifest = serde_json::from_str(
            &fs::read_to_string(&manifest_path)
                .map_err(|error| format!("无法读取解压后的运行时 manifest：{error}"))?,
        )
        .map_err(|error| format!("解压后的运行时 manifest 无效：{error}"))?;
        let evidence_id = manifest
            .evidence_id
            .clone()
            .ok_or_else(|| "运行时 manifest 缺少 evidenceId".to_string())?;
        let target = parent.join(runtime_id);
        let backup = parent.join(format!(".{runtime_id}.backup-{stamp}"));
        let had_current = target.exists();
        if had_current {
            rename_with_retry(&target, &backup)
                .map_err(|error| format!("无法暂存当前运行时以便原子切换：{error}"))?;
        }
        if let Err(error) = rename_with_retry(&extracted, &target) {
            return Err(
                match rollback_runtime_switch(&target, &backup, had_current, false) {
                    Ok(()) => format!("无法原子切换运行时，旧运行时已恢复：{error}"),
                    Err(rollback) => {
                        format!("无法原子切换运行时：{error}；恢复旧运行时失败：{rollback}")
                    }
                },
            );
        }
        progress("switching", downloaded_bytes);
        if let Err(error) = resolve_verified_runtime_at(runtime_id, &target)
            .and_then(|runtime| runtime_smoke_compile(&runtime))
        {
            return Err(
                match rollback_runtime_switch(&target, &backup, had_current, true) {
                    Ok(()) => format!("切换后运行时验收失败，旧运行时已恢复：{error}"),
                    Err(rollback) => format!("切换后运行时验收失败：{error}；回滚失败：{rollback}"),
                },
            );
        }
        let mut cleanup_warnings = Vec::new();
        if had_current {
            if let Err(error) = fs::remove_dir_all(&backup) {
                cleanup_warnings.push(format!(
                    "已切换到新运行时，但无法清理旧运行时备份 {}：{error}",
                    backup.display()
                ));
            }
        }
        let _ = verified;
        Ok(RuntimeInstallResult {
            runtime_id: runtime_id.to_string(),
            availability: "ready".to_string(),
            verification_state: manifest.verification_state,
            evidence_id,
            root: target.to_string_lossy().into_owned(),
            downloaded_bytes,
            cleanup_warnings,
        })
    })();
    match result {
        Ok(mut installed) => {
            if let Err(error) = fs::remove_dir_all(&transaction) {
                installed.cleanup_warnings.push(format!(
                    "运行时已安装，但无法清理临时目录 {}：{error}",
                    transaction.display()
                ));
            }
            progress("ready", installed.downloaded_bytes);
            Ok(installed)
        }
        Err(error) => match fs::remove_dir_all(&transaction) {
            Ok(()) => Err(error),
            Err(cleanup) if cleanup.kind() == io::ErrorKind::NotFound => Err(error),
            Err(cleanup) => Err(format!(
                "{error}；无法清理安装临时目录 {}：{cleanup}",
                transaction.display()
            )),
        },
    }
}

fn installer_diagnostic(status: &str, message: &str) {
    if let Some(path) = std::env::var_os("DND_INSTALLER_DIAGNOSTIC") {
        let result = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .and_then(|mut file| writeln!(file, "{status}: {message}"));
        eprintln!(
            "{status} diagnostic-log={}",
            if result.is_ok() {
                "written"
            } else {
                "unavailable"
            }
        );
    } else {
        eprintln!("{status}: {message}");
    }
}

/// Installer-only entry point. It runs before Tauri or WebView2 starts and
/// shares the same manifest, archive, smoke and rollback gates as the UI.
pub fn install_runtime_from_cli(args: &[String]) -> i32 {
    if args.len() != 2 {
        eprintln!("usage: --install-runtime <runtime-id> <artifact-url>");
        return 2;
    }
    let result: Result<RuntimeInstallResult, String> = (|| {
        let runtime_id = &args[0];
        let _guard = RuntimeInstallGuard::acquire(runtime_id)?;
        let source = resolve_artifact_source(&args[1])?;
        let root = app_private_runtime_root(runtime_id)?;
        let parent = root
            .parent()
            .ok_or_else(|| "无法确定应用私有运行时父目录".to_string())?;
        let installed = install_runtime_from_source_with_progress(
            runtime_id,
            &source,
            parent,
            |stage, bytes| println!("runtime-install {stage} {bytes}"),
        )?;
        write_runtime_selection_at(&runtime_selection_path()?, runtime_id)?;
        Ok(installed)
    })();
    match result {
        Ok(installed) => {
            for warning in installed.cleanup_warnings {
                installer_diagnostic("runtime-install warning", &warning);
            }
            0
        }
        Err(error) => {
            installer_diagnostic("runtime-install failed", &error);
            1
        }
    }
}

pub fn select_runtime_from_cli(args: &[String]) -> i32 {
    if args.len() != 1 {
        eprintln!("usage: --select-runtime <runtime-id>");
        return 2;
    }
    match set_runtime_selection(args[0].clone()) {
        Ok(()) => 0,
        Err(error) => {
            installer_diagnostic("runtime-selection failed", &error);
            1
        }
    }
}

pub fn get_runtime_selection_from_cli() -> i32 {
    match get_runtime_selection() {
        Ok(runtime_id) => {
            println!("{runtime_id}");
            0
        }
        Err(error) => {
            eprintln!("runtime-selection failed: {error}");
            1
        }
    }
}

fn rollback_runtime_switch(
    target: &Path,
    backup: &Path,
    had_current: bool,
    discard_target: bool,
) -> Result<(), String> {
    if discard_target && target.exists() {
        fs::remove_dir_all(target).map_err(|error| {
            format!("无法删除未通过验收的新运行时 {}：{error}", target.display())
        })?;
    }
    if had_current {
        rename_with_retry(backup, target)
            .map_err(|error| format!("无法从备份 {} 恢复旧运行时：{error}", backup.display()))?;
    }
    Ok(())
}

/// Windows antivirus/indexer processes can briefly hold a directory handle
/// immediately after extraction. Retry the two atomic rename operations for a
/// short bounded interval so a transient sharing violation does not fail an
/// otherwise verified runtime installation.
fn rename_with_retry(from: &Path, to: &Path) -> io::Result<()> {
    let mut last_error = None;
    for attempt in 0..8 {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(error) => {
                last_error = Some(error);
                if attempt < 7 {
                    std::thread::sleep(Duration::from_millis(250));
                }
            }
        }
    }
    Err(last_error.expect("rename retry must record an error"))
}

fn download_artifact(
    source: &ArtifactSource,
    destination: &Path,
    progress: &mut impl FnMut(&str, u64),
) -> Result<(), String> {
    match source {
        ArtifactSource::File(path) => {
            fs::copy(path, destination)
                .map_err(|error| format!("无法读取 file:// 测试制品：{error}"))?;
            progress(
                "downloaded",
                fs::metadata(destination)
                    .map(|meta| meta.len())
                    .unwrap_or(0),
            );
            Ok(())
        }
        ArtifactSource::Https(url) => download_https_artifact(url, destination, progress),
    }
}

fn download_https_artifact(
    url: &Url,
    destination: &Path,
    progress: &mut impl FnMut(&str, u64),
) -> Result<(), String> {
    let agent: Agent = ureq::Agent::config_builder()
        .https_only(true)
        .max_redirects(0)
        .timeout_connect(Some(Duration::from_secs(30)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .timeout_per_read(Some(Duration::from_secs(60)))
        .build()
        .into();
    let mut response = agent
        .get(url.as_str())
        .call()
        .map_err(|error| format!("HTTPS runtime 制品下载失败：{error}"))?;
    if response.status() != 200 {
        return Err(format!(
            "HTTPS runtime 制品返回非成功状态：{}",
            response.status()
        ));
    }
    let mut output = File::create(destination)
        .map_err(|error| format!("无法创建 HTTPS runtime 临时文件：{error}"))?;
    let mut reader = response.body_mut().as_reader();
    copy_with_limit(&mut reader, &mut output, MAX_ARCHIVE_BYTES, progress)?;
    output
        .flush()
        .map_err(|error| format!("无法刷新 HTTPS runtime 临时文件：{error}"))?;
    Ok(())
}

fn copy_with_limit(
    reader: &mut impl Read,
    writer: &mut impl Write,
    limit: u64,
    progress: &mut impl FnMut(&str, u64),
) -> Result<u64, String> {
    let mut copied = 0_u64;
    let mut buffer = vec![0_u8; 1024 * 1024];
    loop {
        let count = reader
            .read(&mut buffer)
            .map_err(|error| format!("读取 HTTPS runtime 制品失败：{error}"))?;
        if count == 0 {
            return Ok(copied);
        }
        copied = copied
            .checked_add(count as u64)
            .ok_or_else(|| "HTTPS runtime 制品大小溢出".to_string())?;
        if copied > limit {
            return Err(format!("HTTPS runtime 制品超过大小上限（{} 字节）", limit));
        }
        writer
            .write_all(&buffer[..count])
            .map_err(|error| format!("写入 HTTPS runtime 临时文件失败：{error}"))?;
        progress("downloading", copied);
    }
}

fn extract_runtime_archive(
    archive_path: &Path,
    destination: &Path,
    capacity_root: &Path,
) -> Result<(), String> {
    let file =
        File::open(archive_path).map_err(|error| format!("无法打开运行时压缩包：{error}"))?;
    let mut archive =
        ZipArchive::new(file).map_err(|error| format!("运行时压缩包无效：{error}"))?;
    if archive.len() > MAX_ZIP_ENTRIES {
        return Err(format!("运行时压缩包条目数超过上限（{}）", MAX_ZIP_ENTRIES));
    }
    let mut expanded_bytes = 0_u64;
    for index in 0..archive.len() {
        let entry = archive
            .by_index(index)
            .map_err(|error| format!("读取运行时压缩包条目失败：{error}"))?;
        expanded_bytes = expanded_bytes
            .checked_add(entry.size())
            .ok_or_else(|| "运行时展开大小溢出".to_string())?;
        if expanded_bytes > MAX_EXPANDED_BYTES {
            return Err(format!(
                "运行时展开大小超过上限（{} 字节）",
                MAX_EXPANDED_BYTES
            ));
        }
    }
    let available = available_space(capacity_root)
        .map_err(|error| format!("无法检查运行时磁盘空间：{error}"))?;
    if available < expanded_bytes.saturating_add(MIN_FREE_RESERVE_BYTES) {
        return Err(format!(
            "运行时磁盘空间不足：需要至少 {} 字节可用空间",
            expanded_bytes.saturating_add(MIN_FREE_RESERVE_BYTES)
        ));
    }
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|error| format!("读取运行时压缩包条目失败：{error}"))?;
        let relative = entry
            .enclosed_name()
            .ok_or_else(|| format!("运行时压缩包包含不安全路径：{}", entry.name()))?
            .to_path_buf();
        let output = destination.join(relative);
        if entry.is_dir() {
            fs::create_dir_all(&output).map_err(|error| format!("无法解压运行时目录：{error}"))?;
            continue;
        }
        if let Some(parent) = output.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("无法创建运行时解压目录：{error}"))?;
        }
        let mut target = File::create(&output)
            .map_err(|error| format!("无法创建解压后的运行时文件：{error}"))?;
        io::copy(&mut entry, &mut target)
            .map_err(|error| format!("无法写入解压后的运行时文件：{error}"))?;
        target
            .flush()
            .map_err(|error| format!("无法刷新解压后的运行时文件：{error}"))?;
    }
    Ok(())
}

/// Install the fixed TeX Live 2025 `install-tl` archive into the transaction
/// directory. The installer receives an explicit profile and never touches
/// the host PATH or the user's TeX installation.
fn install_official_texlive_archive(
    archive_path: &Path,
    destination: &Path,
    capacity_root: &Path,
    progress: &mut impl FnMut(&str, u64),
) -> Result<(), String> {
    let source = destination
        .parent()
        .ok_or_else(|| "无法确定官方 TeX Live 安装器临时目录".to_string())?
        .join("install-tl-source");
    fs::create_dir_all(&source).map_err(|error| format!("无法创建官方安装器目录：{error}"))?;
    extract_runtime_archive(archive_path, &source, capacity_root)?;
    let installer = find_named_file(&source, "install-tl")?
        .ok_or_else(|| "官方安装器压缩包缺少 install-tl".to_string())?;
    let installer_root = installer.parent().ok_or("缺少官方安装器目录")?;
    let perl_bin = installer_root.join("tlpkg/tlperl/bin");
    let profile = destination
        .parent()
        .ok_or_else(|| "无法确定官方 TeX Live profile 路径".to_string())?
        .join("texlive.profile");
    let target = destination.to_path_buf();
    let target_text = target.to_string_lossy().replace('\\', "/");
    let profile_text = format!(
        "selected_scheme scheme-full\nTEXDIR {}\nTEXMFLOCAL {}/texmf-local\nTEXMFSYSVAR {}/texmf-var\nTEXMFSYSCONFIG {}/texmf-config\nTEXMFVAR {}/texmf-var\nTEXMFCONFIG {}/texmf-config\ninstopt_portable 1\nbinary_win32 1\noption_doc 0\noption_src 0\noption_path 0\noption_desktop_integration 0\noption_file_assocs 0\ntlpdbopt_autobackup 0\ntlpdbopt_create_formats 1\n",
        target_text,
        target_text,
        target_text,
        target_text,
        target_text,
        target_text
    );
    fs::write(&profile, profile_text)
        .map_err(|error| format!("无法写入 TeX Live profile：{error}"))?;
    if target.exists() {
        fs::remove_dir_all(&target)
            .map_err(|error| format!("无法清理 TeX Live 目标目录：{error}"))?;
    }
    fs::create_dir_all(&target).map_err(|error| format!("无法创建 TeX Live 目标目录：{error}"))?;
    let log_path = capacity_root.join("extended-install.log");
    let log_file = File::create(&log_path).map_err(|e| e.to_string())?;
    // NSIS logs are consumed with the Windows system code page. Keep the
    // live channel ASCII-only and keep localized/raw installer output in UTF-8.
    println!("runtime-install official-installer-started");
    let mut command = background_command(perl_bin.join("perl.exe"));
    command
        .arg(&installer)
        .args(["--no-gui", "--no-interaction", "--profile"])
        .arg(&profile)
        .args(["--repository", OFFICIAL_TEXLIVE_2025_BASE_URL])
        .current_dir(destination)
        .env_clear()
        .env("PERL5LIB", installer_root.join("tlpkg/tlperl/lib"))
        .stdin(std::process::Stdio::null())
        .stdout(log_file.try_clone().map_err(|e| e.to_string())?)
        .stderr(log_file);
    for key in [
        "SystemRoot",
        "WINDIR",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "COMSPEC",
        "PATHEXT",
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "NO_PROXY",
    ] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    command.env(
        "PATH",
        format!(
            "{};{};{}",
            perl_bin.display(),
            std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".to_string()),
            "C:\\Windows\\System32"
        ),
    );
    let mut child = command
        .spawn()
        .map_err(|error| format!("无法启动官方 TeX Live 安装器：{error}"))?;
    let started = std::time::Instant::now();
    let mut next_update = 0;
    let status = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status;
        }
        let elapsed = started.elapsed().as_secs();
        if elapsed >= next_update {
            println!("runtime-install official-installer-running elapsed-seconds={elapsed}");
            progress("official-installer-running", elapsed);
            next_update = elapsed + 10;
        }
        std::thread::sleep(Duration::from_millis(500));
    };
    if !status.success() {
        return Err(format!(
            "官方安装器失败（{status}），详细日志：{}",
            log_path.display()
        ));
    }
    let xelatex = target.join("bin/windows/xelatex.exe");
    let latexmk = target.join("texmf-dist/scripts/latexmk/latexmk.pl");
    let perl = target.join("tlpkg/tlperl/bin/perl.exe");
    if !xelatex.is_file() || !latexmk.is_file() || !perl.is_file() {
        return Err("官方 TeX Live 安装完成但缺少 xelatex、latexmk 或 Perl launcher".to_string());
    }
    let manifest = serde_json::json!({
        "schemaVersion": 1,
        "runtimeId": "bundled-extended-texlive-2025",
        "verificationState": "verified",
        "evidenceId": "official-texlive-2025-install-tl-profile-v1",
        "xelatex": "bin/windows/xelatex.exe",
        "latexmk": "texmf-dist/scripts/latexmk/latexmk.pl",
        "perl": "tlpkg/tlperl/bin/perl.exe"
    });
    fs::write(
        target.join("runtime-manifest.json"),
        serde_json::to_vec_pretty(&manifest).map_err(|error| error.to_string())?,
    )
    .map_err(|error| format!("无法写入官方运行时 manifest：{error}"))?;
    Ok(())
}

fn find_named_file(root: &Path, name: &str) -> Result<Option<PathBuf>, String> {
    let mut pending = vec![root.to_path_buf()];
    while let Some(path) = pending.pop() {
        for entry in fs::read_dir(&path).map_err(|error| error.to_string())? {
            let candidate = entry.map_err(|error| error.to_string())?.path();
            if candidate.file_name().and_then(|value| value.to_str()) == Some(name) {
                return Ok(Some(candidate));
            }
            if candidate.is_dir() {
                pending.push(candidate);
            }
        }
    }
    Ok(None)
}

/// Resolve an app-private TeX runtime without trusting a frontend-supplied
/// executable. The runtime root is derived from the app data directory (or a
/// test/packaging override) and the manifest must explicitly be verified.
fn resolve_verified_runtime(runtime_id: &str) -> Result<ResolvedRuntime, String> {
    let root = app_private_runtime_root(runtime_id)?;
    resolve_verified_runtime_at(runtime_id, &root)
}

fn app_private_runtime_root(runtime_id: &str) -> Result<PathBuf, String> {
    let base = std::env::var_os("DND_APP_PRIVATE_RUNTIME_ROOT")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("LOCALAPPDATA").map(PathBuf::from))
        .or_else(|| std::env::var_os("APPDATA").map(PathBuf::from))
        .ok_or_else(|| "未找到应用私有运行时目录".to_string())?;
    let root = if std::env::var_os("DND_APP_PRIVATE_RUNTIME_ROOT").is_some() {
        base.join(runtime_id)
    } else {
        base.join("studio.dndmodule.editor")
            .join("runtimes")
            .join(runtime_id)
    };
    if !root.is_absolute() {
        return Err("应用私有运行时目录必须是绝对路径".to_string());
    }
    Ok(root)
}

fn resolve_verified_runtime_at(runtime_id: &str, root: &Path) -> Result<ResolvedRuntime, String> {
    if !root.is_absolute() {
        return Err("应用私有运行时目录必须是绝对路径".to_string());
    }
    if !matches!(
        runtime_id,
        "bundled-minimal-texlive-2025" | "bundled-extended-texlive-2025"
    ) {
        return Err(format!("不支持的内置 LaTeX 运行时：{runtime_id}"));
    }
    let canonical_root = root
        .canonicalize()
        .map_err(|error| match (error.kind(), runtime_id) {
            (io::ErrorKind::NotFound, "bundled-extended-texlive-2025") => {
                "增强版尚未安装。可点击“安装/更新”，或选择精简版继续编译。".to_string()
            }
            (io::ErrorKind::NotFound, _) => "精简版尚未安装，可通过安装向导配置。".to_string(),
            _ => format!("无法读取应用私有运行时目录：{error}"),
        })?;
    let manifest_path = canonical_root.join("runtime-manifest.json");
    let manifest_text = fs::read_to_string(&manifest_path)
        .map_err(|error| format!("无法读取运行时 manifest：{error}"))?;
    let manifest: RuntimeManifest = serde_json::from_str(&manifest_text)
        .map_err(|error| format!("运行时 manifest 无效：{error}"))?;
    if manifest.schema_version != 1 {
        return Err("运行时 manifest schemaVersion 不受支持".to_string());
    }
    if manifest.runtime_id != runtime_id {
        return Err("运行时 manifest 的 runtimeId 与选择不一致".to_string());
    }
    if manifest.verification_state != "verified"
        || manifest
            .evidence_id
            .as_deref()
            .map(str::is_empty)
            .unwrap_or(true)
    {
        return Err("运行时尚未通过验证，禁止执行".to_string());
    }
    let xelatex_path = verified_tool_path(&canonical_root, &manifest.xelatex, "xelatex")?;
    let latexmk_path = verified_tool_path(&canonical_root, &manifest.latexmk, "latexmk.pl")?;
    let runtime_env = runtime_environment(&canonical_root);
    let xelatex =
        probe_tool_at_path_with_env("xelatex", &xelatex_path, &["--version"], &runtime_env);
    let perl_launcher = manifest
        .perl
        .as_deref()
        .ok_or_else(|| "bundled runtime manifest 缺少 Perl launcher，禁止执行".to_string())
        .and_then(|path| verified_tool_path(&canonical_root, path, "Perl launcher"))?;
    let latexmk = probe_tool_at_launcher(
        "latexmk",
        &latexmk_path,
        &perl_launcher,
        &["-v"],
        &runtime_env,
    );
    if !xelatex.available || !latexmk.available {
        return Err(format!(
            "已验证运行时的工具无法启动（xelatex: {}; latexmk: {}）",
            xelatex.message, latexmk.message
        ));
    }
    Ok(ResolvedRuntime {
        runtime_id: runtime_id.to_string(),
        root: canonical_root,
        xelatex,
        latexmk,
        latexmk_script: Some(latexmk_path),
        perl_launcher: Some(perl_launcher),
    })
}

fn verified_tool_path(root: &Path, relative: &str, label: &str) -> Result<PathBuf, String> {
    let candidate = Path::new(relative);
    if candidate.is_absolute()
        || candidate
            .components()
            .any(|component| matches!(component, std::path::Component::ParentDir))
    {
        return Err(format!(
            "运行时 manifest 的 {label} 路径必须是目录内相对路径"
        ));
    }
    let path = root
        .join(candidate)
        .canonicalize()
        .map_err(|error| format!("无法读取运行时 {label}：{error}"))?;
    if !path.starts_with(root) || !path.is_file() {
        return Err(format!("运行时 {label} 不在应用私有目录内"));
    }
    Ok(path)
}

fn runtime_environment(root: &Path) -> Vec<(String, String)> {
    let root_text = root.to_string_lossy().into_owned();
    let root_display = root_text
        .strip_prefix(r"\\?\")
        .unwrap_or(&root_text)
        .to_string();
    let portable_root = Path::new(&root_display);
    let bin = portable_root.join("bin").join("windows");
    let perl_bin = portable_root.join("tlpkg").join("tlperl").join("bin");
    let windows_root = std::env::var_os("SystemRoot")
        .or_else(|| std::env::var_os("WINDIR"))
        .map(PathBuf::from);
    let mut paths = vec![bin, perl_bin];
    if let Some(root) = windows_root.as_ref() {
        paths.push(root.join("System32"));
        paths.push(root.to_path_buf());
    }
    let path = std::env::join_paths(paths)
        .expect("bundled runtime paths must be representable in PATH")
        .to_string_lossy()
        .into_owned();
    let mut environment = vec![
        ("PATH".to_string(), path),
        (
            "TEXMF".to_string(),
            format!(
                "{};{}",
                portable_root.join("texmf-var").display(),
                portable_root.join("texmf-dist").display()
            ),
        ),
        (
            "TEXMFVAR".to_string(),
            portable_root.join("texmf-var").display().to_string(),
        ),
        (
            "TEXMFCNF".to_string(),
            format!(
                "{};{}",
                portable_root.join("texmf-dist").join("web2c").display(),
                root_display
            ),
        ),
        (
            "TEXFORMATS".to_string(),
            portable_root
                .join("texmf-var")
                .join("web2c")
                .join("xetex")
                .display()
                .to_string(),
        ),
        (
            "FONTCONFIG_FILE".to_string(),
            portable_root
                .join("texmf-var")
                .join("fonts")
                .join("conf")
                .join("fonts.conf")
                .display()
                .to_string(),
        ),
        (
            "FONTCONFIG_PATH".to_string(),
            portable_root
                .join("texmf-var")
                .join("fonts")
                .join("conf")
                .display()
                .to_string(),
        ),
    ];
    for name in [
        "SystemRoot",
        "WINDIR",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "APPDATA",
    ] {
        if let Some(value) = std::env::var_os(name) {
            environment.push((name.to_string(), value.to_string_lossy().into_owned()));
        }
    }
    environment
}

const TEX_ENV_VARS: &[&str] = &[
    "TEXMF",
    "TEXMFVAR",
    "TEXMFCNF",
    "TEXMFCONFIG",
    "TEXMFHOME",
    "TEXMFCACHE",
    "TEXFORMATS",
    "TEXFONTMAPS",
    "OSFONTDIR",
    "FONTCONFIG_FILE",
    "FONTCONFIG_PATH",
    "BIBINPUTS",
    "BSTINPUTS",
    "LUAINPUTS",
    "PERLINCLUDE",
];

fn clear_host_tex_environment(command: &mut Command) {
    for key in TEX_ENV_VARS {
        command.env_remove(key);
    }
}

fn runtime_smoke_compile(runtime: &ResolvedRuntime) -> Result<(), String> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_nanos();
    let workdir = std::env::temp_dir().join(format!("dnd-runtime-smoke-{stamp}"));
    fs::create_dir_all(&workdir).map_err(|error| format!("无法创建运行时 smoke 目录：{error}"))?;
    let source = r#"\documentclass[10pt,a4paper,fontset=none]{ctexart}
\usepackage[a4paper,left=54pt,right=54pt,top=54pt,bottom=54pt]{geometry}
\usepackage{fontspec}
\usepackage{xeCJK}
\setmainfont{NotoSansSC}[Path=fonts/,Extension=.ttf,AutoFakeBold=2]
\setCJKmainfont{NotoSansSC}[Path=fonts/,Extension=.ttf,AutoFakeBold=2,AutoFakeSlant=0.2]
\begin{document}
\section*{运行时安装验收}
中文与 English runtime smoke PDF。
\end{document}
"#;
    let result = (|| {
        fs::write(workdir.join("main.tex"), source)
            .map_err(|error| format!("无法写入运行时 smoke 源码：{error}"))?;
        let fonts_dir = workdir.join("fonts");
        fs::create_dir_all(&fonts_dir)
            .map_err(|error| format!("无法创建运行时 smoke 字体目录：{error}"))?;
        for font in SHARED_FONTS {
            fs::write(fonts_dir.join(font.file), font.bytes)
                .map_err(|error| format!("无法写入运行时 smoke 字体 {}：{error}", font.file))?;
        }
        let launcher = runtime
            .perl_launcher
            .as_ref()
            .ok_or_else(|| "运行时 smoke 缺少 Perl launcher".to_string())?;
        let script = runtime
            .latexmk_script
            .as_ref()
            .ok_or_else(|| "运行时 smoke 缺少 latexmk.pl".to_string())?;
        let mut command = background_command(launcher);
        clear_host_tex_environment(&mut command);
        let output = command
            .arg(script)
            .args([
                "-xelatex",
                "-interaction=nonstopmode",
                "-halt-on-error",
                "main.tex",
            ])
            .current_dir(&workdir)
            .env_clear()
            .envs(runtime_environment(&runtime.root))
            .output()
            .map_err(|error| format!("无法启动运行时 smoke 编译：{error}"))?;
        if !output.status.success() {
            return Err(format!(
                "运行时 smoke 编译失败：{}",
                String::from_utf8_lossy(&output.stderr)
            ));
        }
        let pdf = fs::read(workdir.join("main.pdf"))
            .map_err(|error| format!("运行时 smoke 未生成 PDF：{error}"))?;
        if !pdf.starts_with(b"%PDF-") || pdf.len() < 512 {
            return Err("运行时 smoke PDF 无效".to_string());
        }
        Ok(())
    })();
    let _ = fs::remove_dir_all(&workdir);
    result
}

fn probe_tool(executable: &str, version_args: &[&str]) -> ToolDiagnostic {
    let path = locate_executable(executable);
    let command = path.clone().unwrap_or_else(|| executable.to_string());
    probe_tool_command(executable, path, command, version_args, &[])
}

fn probe_tool_at_path_with_env(
    executable: &str,
    path: &Path,
    version_args: &[&str],
    environment: &[(String, String)],
) -> ToolDiagnostic {
    probe_tool_command(
        executable,
        Some(path.to_string_lossy().into_owned()),
        path,
        version_args,
        environment,
    )
}

fn probe_tool_at_launcher(
    executable: &str,
    script: &Path,
    launcher: &Path,
    version_args: &[&str],
    environment: &[(String, String)],
) -> ToolDiagnostic {
    let mut args = vec![script.as_os_str().to_owned()];
    args.extend(version_args.iter().map(|arg| std::ffi::OsString::from(arg)));
    match background_command(launcher)
        .args(args)
        .env_clear()
        .envs(environment.iter().cloned())
        .output()
    {
        Ok(output) => {
            let version = version_line(executable, &output.stdout, &output.stderr);
            let exit_code = output.status.code();
            let available = output.status.success();
            ToolDiagnostic {
                executable: executable.to_string(),
                available,
                path: Some(script.to_string_lossy().into_owned()),
                version,
                exit_code,
                status: if available { "ready" } else { "failed" }.to_string(),
                message: if available {
                    String::new()
                } else {
                    format!("版本探测命令退出码 {:?}", exit_code)
                },
            }
        }
        Err(error) => ToolDiagnostic {
            executable: executable.to_string(),
            available: false,
            path: Some(script.to_string_lossy().into_owned()),
            version: None,
            exit_code: None,
            status: if error.kind() == std::io::ErrorKind::NotFound {
                "missing"
            } else {
                "failed"
            }
            .to_string(),
            message: error.to_string(),
        },
    }
}

fn probe_tool_command(
    executable: &str,
    path: Option<String>,
    command: impl AsRef<Path>,
    version_args: &[&str],
    environment: &[(String, String)],
) -> ToolDiagnostic {
    let mut process = background_command(command.as_ref());
    process.args(version_args);
    if !environment.is_empty() {
        process.env_clear().envs(environment.iter().cloned());
    }
    match process.output() {
        Ok(output) => {
            let version = version_line(executable, &output.stdout, &output.stderr);
            let exit_code = output.status.code();
            let available = output.status.success();
            let status = if available { "ready" } else { "failed" };
            let message = if available {
                String::new()
            } else {
                format!("版本探测命令退出码 {:?}", exit_code)
            };
            ToolDiagnostic {
                executable: executable.to_string(),
                available,
                path,
                version,
                exit_code,
                status: status.to_string(),
                message,
            }
        }
        Err(error) => ToolDiagnostic {
            executable: executable.to_string(),
            available: false,
            path,
            version: None,
            exit_code: None,
            status: if error.kind() == std::io::ErrorKind::NotFound {
                "missing"
            } else {
                "failed"
            }
            .to_string(),
            message: error.to_string(),
        },
    }
}

fn locate_executable(executable: &str) -> Option<String> {
    let locator = if cfg!(windows) { "where" } else { "which" };
    let output = background_command(locator).arg(executable).output().ok()?;
    if !output.status.success() {
        return None;
    }
    first_non_empty_line(&output.stdout, &output.stderr).map(|line| line.trim().to_string())
}

fn first_non_empty_line(stdout: &[u8], stderr: &[u8]) -> Option<String> {
    for bytes in [stdout, stderr] {
        if let Some(line) = String::from_utf8_lossy(bytes)
            .lines()
            .map(str::trim)
            .find(|line| !line.is_empty())
        {
            return Some(line.to_string());
        }
    }
    None
}

fn version_line(executable: &str, stdout: &[u8], stderr: &[u8]) -> Option<String> {
    let mut lines = Vec::new();
    for bytes in [stdout, stderr] {
        lines.extend(
            String::from_utf8_lossy(bytes)
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .map(str::to_string),
        );
    }
    let needle = executable.to_ascii_lowercase();
    lines
        .iter()
        .find(|line| line.to_ascii_lowercase().contains(&needle))
        .cloned()
        .or_else(|| lines.into_iter().next())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompileAsset {
    id: String,
    mime_type: String,
    #[serde(default)]
    name: String,
    data_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CompileResult {
    pdf_data_url: String,
    log: String,
    overflow: Option<OverflowCounts>,
}

#[derive(Serialize)]
struct OverflowCounts {
    horizontal: usize,
    vertical: usize,
}

fn overflow_counts(log: &str) -> OverflowCounts {
    OverflowCounts {
        horizontal: log
            .lines()
            .filter(|line| line.starts_with("Overfull \\hbox ("))
            .count(),
        vertical: log
            .lines()
            .filter(|line| line.starts_with("Overfull \\vbox ("))
            .count(),
    }
}

#[derive(Deserialize)]
struct CompileRequest {
    source: String,
    assets: Vec<CompileAsset>,
    theme: Option<String>,
}

/// Headless support entry point using the persisted runtime and the desktop compiler.
pub fn compile_latex_from_cli(args: &[String]) -> i32 {
    let [request, output] = args else {
        eprintln!("usage: --compile-latex <request.json> <output-directory>");
        return 2;
    };
    let output = Path::new(output);
    if let Err(error) = fs::create_dir(output) {
        eprintln!("unable to create a fresh output directory: {error}");
        return 2;
    }
    let runtime_id = get_runtime_selection();
    let result: Result<String, String> = (|| {
        let request = fs::read(request).map_err(|error| error.to_string())?;
        let request: CompileRequest =
            serde_json::from_slice(&request).map_err(|error| error.to_string())?;
        let result = compile_latex(
            request.source,
            request.assets,
            request.theme,
            Some(runtime_id.clone()?),
        )?;
        let encoded = result
            .pdf_data_url
            .strip_prefix("data:application/pdf;base64,")
            .ok_or("编译器未返回 PDF 数据")?;
        let pdf = BASE64.decode(encoded).map_err(|error| error.to_string())?;
        fs::write(output.join("compiled.pdf"), pdf).map_err(|error| error.to_string())?;
        Ok(result.log)
    })();
    let (log, code) = match result {
        Ok(log) => (log, 0),
        Err(error) => (error, 1),
    };
    let summary = serde_json::json!({ "ok": code == 0, "runtimeId": runtime_id.ok() });
    if let Err(error) = fs::write(output.join("compile.log"), log)
        .and_then(|()| fs::write(output.join("compile.json"), summary.to_string()))
    {
        eprintln!("unable to write compile diagnostics: {error}");
        return 2;
    }
    code
}

#[command]
fn compile_latex(
    source: String,
    assets: Vec<CompileAsset>,
    theme: Option<String>,
    runtime_id: Option<String>,
) -> Result<CompileResult, String> {
    compile_latex_in(source, assets, theme, runtime_id, &std::env::temp_dir())
}

fn compile_latex_in(
    source: String,
    assets: Vec<CompileAsset>,
    theme: Option<String>,
    runtime_id: Option<String>,
    temp_root: &Path,
) -> Result<CompileResult, String> {
    let environment = latex_environment_for_runtime(runtime_id.as_deref());
    if !environment.ready {
        return Err(environment.install_hint);
    }
    let (style_source, theme_fonts) = theme_assets(theme.as_deref().unwrap_or("storm-isle"))?;
    let bundled = match runtime_id.as_deref() {
        Some("bundled-minimal-texlive-2025") | Some("bundled-extended-texlive-2025") => Some(
            resolve_verified_runtime(runtime_id.as_deref().unwrap())
                .map_err(|error| format!("无法解析已验证 LaTeX 运行时：{error}"))?,
        ),
        _ => None,
    };
    let workdir = tempfile::Builder::new()
        .prefix("dnd-module-studio-")
        .tempdir_in(temp_root)
        .map_err(|error| error.to_string())?;
    let result = (|| -> Result<CompileResult, String> {
        let workdir = workdir.path();
        let assets_dir = workdir.join("assets");
        fs::create_dir_all(&assets_dir).map_err(|error| error.to_string())?;
        let tex_path = workdir.join("main.tex");
        fs::write(&tex_path, source).map_err(|error| error.to_string())?;
        fs::write(workdir.join("dnd-module.sty"), style_source)
            .map_err(|error| error.to_string())?;
        if !theme_fonts.is_empty() || !SHARED_FONTS.is_empty() {
            let fonts_dir = workdir.join("fonts");
            fs::create_dir_all(&fonts_dir).map_err(|error| error.to_string())?;
            for font in theme_fonts.iter().chain(SHARED_FONTS.iter()) {
                fs::write(fonts_dir.join(font.file), font.bytes)
                    .map_err(|error| format!("无法暂存主题字体 {}：{error}", font.file))?;
            }
        }
        let mut asset_ids = HashSet::new();
        for (index, asset) in assets.into_iter().enumerate() {
            if !asset_ids.insert(asset.id.clone()) {
                return Err(format!("项目包含重复图片资源 ID：{}", asset.id));
            }
            let bytes = decode_data_url(&asset.data_url)
                .map_err(|error| format!("无法读取图片资源 {}：{error}", asset.id))?;
            let path = assets_dir.join(asset_file_name(&asset, index));
            fs::write(path, bytes)
                .map_err(|error| format!("无法暂存图片资源 {}：{error}", asset.id))?;
        }
        let mut compiler = if let Some(runtime) = bundled.as_ref() {
            let launcher = runtime
                .perl_launcher
                .as_ref()
                .expect("verified bundled runtime must have a Perl launcher");
            let script = runtime
                .latexmk_script
                .as_ref()
                .expect("verified bundled runtime must have a latexmk.pl script");
            let mut command = background_command(launcher);
            clear_host_tex_environment(&mut command);
            command
            .arg(script)
            .args([
                "-xelatex",
                "-interaction=nonstopmode",
                "-halt-on-error",
                "main.tex",
            ])
            .current_dir(&workdir)
            .env_clear()
            .envs(runtime_environment(&runtime.root))
            .env("FONTCONFIG_FILE", {
                let base = runtime.root.join("texmf-var/fonts/conf/fonts.conf");
                let path = base.to_string_lossy().trim_start_matches(r"\\?\").replace('\\', "/").replace('&', "&amp;").replace('<', "&lt;");
                let config = workdir.join("desktop-fonts.conf");
                fs::write(&config, format!(r#"<fontconfig><include>{path}</include><dir>WINDOWSFONTDIR</dir></fontconfig>"#))
                    .map_err(|error| format!("无法加载系统字体目录：{error}"))?;
                config
            });
            command
        } else {
            let mut command =
                background_command(environment.latexmk.path.as_deref().unwrap_or("latexmk"));
            command
                .args([
                    "-xelatex",
                    "-interaction=nonstopmode",
                    "-halt-on-error",
                    "main.tex",
                ])
                .current_dir(&workdir);
            command
        };
        let output = compiler.output().map_err(|error| {
            format!("无法启动 latexmk（{}）：{error}", environment.install_hint)
        })?;
        let mut log = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        if !output.status.success() {
            return Err(log);
        }
        let mut pdf_path = workdir.join("main.pdf");
        let mut pdf =
            fs::read(&pdf_path).map_err(|error| format!("无法读取生成的 PDF：{error}"))?;
        let baseline = fs::read(workdir.join("main.log")).unwrap_or_default();
        let diagnostic = String::from_utf8_lossy(&baseline);
        let regions = tight_flow_regions(&diagnostic);
        if !regions.is_empty() {
            let attempt = (|| -> Result<_, String> {
                let config: String = regions
                    .iter()
                    .map(|i| {
                        format!("\\expandafter\\def\\csname dndtightregion{i}\\endcsname{{}}\n")
                    })
                    .collect();
                fs::write(workdir.join("dnd-flow-regions.cfg"), config)
                    .map_err(|e| e.to_string())?;
                let candidate_dir = workdir.join("flow-candidate");
                fs::create_dir(&candidate_dir).map_err(|e| e.to_string())?;
                compiler.arg("-outdir=flow-candidate");
                let output = compiler.output().map_err(|e| e.to_string())?;
                if !output.status.success() {
                    return Err("候选编译失败".into());
                }
                let candidate_log =
                    fs::read(candidate_dir.join("main.log")).map_err(|e| e.to_string())?;
                let candidate_log = String::from_utf8_lossy(&candidate_log);
                let pages = logged_page_count(&diagnostic);
                if pages.is_none()
                    || pages != logged_page_count(&candidate_log)
                    || !tight_flow_regions(&candidate_log).is_empty()
                {
                    return Err("候选页数或栏高检查未通过".into());
                }
                let path = candidate_dir.join("main.pdf");
                let bytes = fs::read(&path).map_err(|e| e.to_string())?;
                if !bytes.starts_with(b"%PDF-") {
                    return Err("候选 PDF 无效".into());
                }
                Ok((path, bytes))
            })();
            match attempt {
                Ok((path, bytes)) => {
                    pdf_path = path;
                    pdf = bytes;
                    log.push_str("\n局部收紧：已采用候选 PDF。\n");
                }
                Err(reason) => log.push_str(&format!("\n局部收紧：{reason}，已保留基线 PDF。\n")),
            }
        }
        let overflow = fs::read(pdf_path.with_extension("log"))
            .ok()
            .map(|bytes| overflow_counts(&String::from_utf8_lossy(&bytes)));
        if let Some(counts) = &overflow {
            log.push_str(&format!(
                "\n成品 PDF 溢出：横向 {} 处，纵向 {} 处。\n",
                counts.horizontal, counts.vertical
            ));
        }
        Ok(CompileResult {
            overflow,
            pdf_data_url: format!("data:application/pdf;base64,{}", BASE64.encode(pdf)),
            log,
        })
    })();
    let cleanup = workdir.close();
    match (result, cleanup) {
        (Ok(result), Ok(())) => Ok(result),
        (Err(error), Ok(())) => Err(error),
        (Ok(_), Err(error)) => Err(format!("编译结果已生成，但无法清理临时工程：{error}")),
        (Err(error), Err(cleanup)) => Err(format!("{error}\n无法清理临时工程：{cleanup}")),
    }
}

fn tight_flow_regions(log: &str) -> std::collections::BTreeSet<u32> {
    let mut current: Option<u32> = None;
    let mut regions = std::collections::BTreeSet::new();
    for line in log.lines() {
        if let Some(value) = line.strip_prefix("DND-FLOW-BEGIN ") {
            current = value.trim().parse().ok();
        } else if line == "DND-FLOW-END" {
            current = None;
        } else if line.starts_with("Overfull \\vbox") {
            regions.extend(current);
        }
    }
    regions
}

fn logged_page_count(log: &str) -> Option<u32> {
    log.lines()
        .rev()
        .find(|line| line.starts_with("Output written on "))?
        .rsplit_once('(')?
        .1
        .split_whitespace()
        .next()?
        .parse()
        .ok()
}

/// Read a measurement cache stored next to a `.dndproj` package.
///
/// The sidecar is written by the desktop measurement CLI. Only the exact
/// adjacent `<project>.measurement-cache.json` path is read, never arbitrary
/// files.
#[command]
fn read_measurement_cache(project_path: String) -> Result<Option<String>, String> {
    let path = std::path::PathBuf::from(project_path);
    let sidecar =
        std::path::PathBuf::from(format!("{}.measurement-cache.json", path.to_string_lossy()));
    if !sidecar.is_file() {
        return Ok(None);
    }
    fs::read_to_string(&sidecar)
        .map(Some)
        .map_err(|error| format!("无法读取测量缓存 {}：{error}", sidecar.display()))
}

fn decode_data_url(data_url: &str) -> Result<Vec<u8>, String> {
    let (header, payload) = data_url
        .split_once(',')
        .ok_or_else(|| "数据不是有效的 Data URL".to_string())?;
    if !header.to_ascii_lowercase().contains(";base64") {
        return Err("仅支持 Base64 编码的资源".to_string());
    }
    BASE64
        .decode(payload)
        .map_err(|error| format!("Base64 解码失败：{error}"))
}

/// Write a project package to disk.
///
/// With `target_path` the bytes go straight to that file (a plain "save" over a
/// document the user already chose). Without it the native save dialog asks for
/// a destination first, which is what "save as" needs.
///
/// This lives in Rust rather than in the frontend because the `fs` plugin's
/// default permission set only grants read access to app-specific directories,
/// so a frontend write to a user-chosen path is denied. Returns the written
/// path, or `None` when the user cancelled the dialog.
#[command]
fn save_project_package(
    app: tauri::AppHandle,
    default_name: String,
    data_base64: String,
    target_path: Option<String>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;

    let is_pdf = default_name.to_ascii_lowercase().ends_with(".pdf");
    let bytes = BASE64.decode(data_base64.as_bytes()).map_err(|error| {
        if is_pdf {
            format!("PDF 数据无效：{error}")
        } else {
            format!("项目包数据无效：{error}")
        }
    })?;
    let path = match target_path.filter(|value| !value.trim().is_empty()) {
        Some(existing) => std::path::PathBuf::from(existing),
        None => {
            let dialog = app.dialog().file().set_file_name(&default_name);
            let dialog = if is_pdf {
                dialog
                    .set_title("导出 PDF")
                    .add_filter("PDF 文档", &["pdf"])
            } else {
                dialog
                    .set_title("另存为项目包")
                    .add_filter("D&D 项目包", &["dndproj"])
            };
            let picked = dialog.blocking_save_file();
            let Some(target) = picked else {
                return Ok(None);
            };
            target
                .into_path()
                .map_err(|error| format!("无法解析导出路径：{error}"))?
        }
    };
    replace_saved_file(&path, |file| file.write_all(&bytes)).map_err(|error| {
        if is_pdf {
            format!("无法写入 PDF：{error}")
        } else {
            format!("无法写入项目包：{error}")
        }
    })?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

fn replace_saved_file(
    path: &Path,
    write: impl FnOnce(&mut File) -> io::Result<()>,
) -> io::Result<()> {
    let directory = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut staged = tempfile::NamedTempFile::new_in(directory)?;
    write(staged.as_file_mut())?;
    staged.as_file().sync_all()?;
    staged.persist(path)?;
    Ok(())
}

fn autosave_paths(app: &tauri::AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let directory = app
        .path()
        .app_data_dir()
        .map_err(|error| format!("无法定位应用数据目录：{error}"))?;
    fs::create_dir_all(&directory).map_err(|error| format!("无法创建应用数据目录：{error}"))?;
    Ok((
        directory.join("autosave.json"),
        directory.join("autosave.backup.json"),
    ))
}

#[command]
fn autosave_project(
    app: tauri::AppHandle,
    action: String,
    data: Option<String>,
    backup: Option<bool>,
) -> Result<Option<String>, String> {
    let (primary, recovery) = autosave_paths(&app)?;
    match action.as_str() {
        "read" => read_autosave(&primary),
        "read_backup" => read_autosave(&recovery),
        "clear_backup" => {
            if recovery.exists() {
                fs::remove_file(&recovery).map_err(|error| format!("无法删除恢复备份：{error}"))?;
            }
            Ok(None)
        }
        "write" => {
            let snapshot = data.ok_or_else(|| "自动保存缺少项目数据".to_string())?;
            serde_json::from_str::<serde_json::Value>(&snapshot)
                .map_err(|error| format!("项目快照格式无效：{error}"))?;
            if backup.unwrap_or(true) && primary.exists() {
                let previous =
                    fs::read(&primary).map_err(|error| format!("无法读取上次快照：{error}"))?;
                if previous != snapshot.as_bytes() {
                    replace_saved_file(&recovery, |file| file.write_all(&previous))
                        .map_err(|error| format!("无法写入恢复备份：{error}"))?;
                }
            }
            replace_saved_file(&primary, |file| file.write_all(snapshot.as_bytes()))
                .map_err(|error| format!("无法写入自动保存：{error}"))?;
            Ok(None)
        }
        _ => Err("不支持的自动保存操作".to_string()),
    }
}

fn read_autosave(path: &Path) -> Result<Option<String>, String> {
    if !path.exists() {
        return Ok(None);
    }
    fs::read_to_string(path)
        .map(Some)
        .map_err(|error| format!("无法读取自动保存快照：{error}"))
}

#[cfg(test)]
#[test]
fn interrupted_project_save_preserves_previous_package() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("长篇模组.dndproj");
    let data = vec![17; 25 * 1024 * 1024];
    replace_saved_file(&path, |f| f.write_all(&data)).unwrap();
    let result = replace_saved_file(&path, |f| {
        f.write_all(b"partial")?;
        Err(io::Error::other("injected write failure"))
    });
    assert!(result.is_err());
    assert_eq!(fs::read(&path).unwrap(), data);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    replace_saved_file(&path, |f| f.write_all(b"new revision")).unwrap();
    assert_eq!(fs::read(&path).unwrap(), b"new revision");
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenPackage {
    path: String,
    name: String,
    data_base64: String,
}

/// Ask the user for a project package and return its bytes as base64.
///
/// Returns `None` when the dialog was cancelled.
#[command]
fn open_project_package(app: tauri::AppHandle) -> Result<Option<OpenPackage>, String> {
    use tauri_plugin_dialog::DialogExt;

    let picked = app
        .dialog()
        .file()
        .set_title("打开项目包")
        .add_filter("D&D 项目包", &["dndproj", "zip", "json"])
        .blocking_pick_file();
    let Some(target) = picked else {
        return Ok(None);
    };
    let path = target
        .into_path()
        .map_err(|error| format!("无法解析项目包路径：{error}"))?;
    let bytes = fs::read(&path).map_err(|error| format!("无法读取项目包：{error}"))?;
    let name = path
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| "project.dndproj".to_string());
    Ok(Some(OpenPackage {
        path: path.to_string_lossy().into_owned(),
        name,
        data_base64: BASE64.encode(bytes),
    }))
}

fn asset_file_name(asset: &CompileAsset, index: usize) -> String {
    let mime = asset.mime_type.to_ascii_lowercase();
    let extension = match mime.as_str() {
        "image/jpeg" => "jpg",
        "image/png" => "png",
        "image/webp" => "webp",
        "image/svg+xml" => "svg",
        "application/pdf" => "pdf",
        _ => asset.name.rsplit('.').next().unwrap_or("bin"),
    };
    let extension: String = extension
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .collect();
    let extension = if extension.is_empty() {
        "bin"
    } else {
        &extension
    };
    format!("asset-{index}.{}", extension.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::{
        asset_file_name, compile_latex, compile_latex_in, first_non_empty_line,
        install_runtime_from_archive, latex_environment, normalized_extended_job_status,
        probe_tool, read_extended_job_status_at, read_runtime_selection_at,
        resolve_artifact_source, resolve_verified_runtime_at, runtime_environment, theme_assets,
        validate_https_artifact_url, version_line, write_extended_job_status_at,
        write_runtime_selection_at, ArtifactSource, CompileAsset, ExtendedJobStatus, BASE64,
        OFFICIAL_TEXLIVE_2025_INSTALLER_URL,
    };
    use base64::Engine as _;
    use std::{fs, fs::File, io::Write, path::Path, process::Command};
    use url::Url;
    use zip::{write::SimpleFileOptions, ZipWriter};

    fn asset(id: &str) -> CompileAsset {
        CompileAsset {
            id: id.to_string(),
            mime_type: "image/png".to_string(),
            name: "image.png".to_string(),
            data_url: "data:image/png;base64,AQ==".to_string(),
        }
    }

    #[test]
    fn extended_job_state_is_atomic_and_selection_is_unchanged() {
        let root =
            std::env::temp_dir().join(format!("dnd-extended-job-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let status_path = root.join("state.json");
        let selection_path = root.join("selection.json");
        write_runtime_selection_at(&selection_path, "system-tex").unwrap();
        let before = fs::read(&selection_path).unwrap();
        let status = ExtendedJobStatus {
            stage: "testing".into(),
            detail: "smoke".into(),
        };
        write_extended_job_status_at(&status_path, &status).unwrap();
        assert_eq!(read_extended_job_status_at(&status_path), Some(status));
        assert_eq!(read_runtime_selection_at(&selection_path), "system-tex");
        assert_eq!(fs::read(&selection_path).unwrap(), before);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn extended_job_status_normalizes_unknown_stage() {
        let status = normalized_extended_job_status("unexpected", "bad state");
        assert_eq!(status.stage, "failed");
        assert_eq!(status.detail, "bad state");
    }

    #[test]
    fn asset_names_use_project_index_independent_of_id_and_name() {
        assert_eq!(asset_file_name(&asset("grid..sample/v1"), 0), "asset-0.png");
        assert_eq!(asset_file_name(&asset("图片"), 1), "asset-1.png");
        assert_eq!(asset_file_name(&asset("图片"), 2), "asset-2.png");
    }

    #[test]
    fn reads_the_first_non_empty_version_line_from_stdout_or_stderr() {
        assert_eq!(
            first_non_empty_line(b"\nXeTeX 3.1415\n", b""),
            Some("XeTeX 3.1415".to_string())
        );
        assert_eq!(
            first_non_empty_line(b"", b"\nLatexmk, John Collins\n"),
            Some("Latexmk, John Collins".to_string())
        );
        assert_eq!(first_non_empty_line(b"", b""), None);
        assert_eq!(
            version_line(
                "latexmk",
                b"perl: warning: locale failed\n",
                b"Latexmk, John Collins, Version 4.88\n"
            ),
            Some("Latexmk, John Collins, Version 4.88".to_string())
        );
    }

    #[test]
    fn accepts_the_fixed_official_texlive_2025_installer_url() {
        let source = resolve_artifact_source(OFFICIAL_TEXLIVE_2025_INSTALLER_URL)
            .expect("official TeX Live installer URL should be accepted");
        assert!(matches!(source, ArtifactSource::Https(_)));
    }

    #[test]
    fn missing_tool_is_reported_without_panicking() {
        let diagnostic = probe_tool("dnd-module-studio-tool-that-does-not-exist", &["--version"]);
        assert!(!diagnostic.available);
        assert_eq!(diagnostic.status, "missing");
        assert!(diagnostic.path.is_none());
        assert!(diagnostic.version.is_none());
        assert!(diagnostic.exit_code.is_none());
        assert!(!diagnostic.message.is_empty());
    }

    #[test]
    fn environment_diagnostic_exposes_tool_path_and_version_when_ready() {
        let diagnostic = latex_environment();
        if diagnostic.ready {
            assert!(diagnostic.xelatex.available);
            assert!(diagnostic.latexmk.available);
            assert!(diagnostic.xelatex.version.is_some());
            assert!(diagnostic.latexmk.version.is_some());
            assert!(diagnostic.xelatex.path.is_some());
            assert!(diagnostic.latexmk.path.is_some());
            assert!(diagnostic.install_hint.is_empty());
        } else {
            assert!(!diagnostic.install_hint.is_empty());
        }
    }

    #[test]
    fn native_compile_command_generates_a_pdf_when_latex_is_available() {
        if Command::new("xelatex").arg("--version").output().is_err()
            || Command::new("latexmk").arg("-v").output().is_err()
        {
            return;
        }
        let source = r#"\documentclass[10pt,a4paper,fontset=none]{ctexart}
\usepackage[a4paper,left=54pt,right=54pt,top=54pt,bottom=54pt]{geometry}
\usepackage{dnd-module}
\begin{document}
\fontsize{8.5pt}{18pt}\selectfont
\DNDChapter{原生编译验收}{Native compile check}
\DNDHeading{1}{测试标题}{}
这是桌面编译后端的最小 PDF 验收内容。
\end{document}
"#;
        let temp_root = tempfile::tempdir().unwrap();
        let result = compile_latex_in(source.to_string(), Vec::new(), None, None, temp_root.path())
            .expect("native PDF compile failed");
        assert!(result
            .pdf_data_url
            .starts_with("data:application/pdf;base64,"));
        assert!(BASE64
            .decode(result.pdf_data_url.split_once(',').unwrap().1)
            .unwrap()
            .starts_with(b"%PDF-"));
        assert_eq!(fs::read_dir(temp_root.path()).unwrap().count(), 0);
        let failure = compile_latex_in(
            source.replace(
                "\\end{document}",
                "\\DndS1IntentionalFailure\\end{document}",
            ),
            Vec::new(),
            None,
            None,
            temp_root.path(),
        )
        .err()
        .expect("invalid LaTeX should fail");
        assert!(
            !failure.is_empty(),
            "failed compile must retain diagnostics"
        );
        assert_eq!(fs::read_dir(temp_root.path()).unwrap().count(), 0);
        let retried =
            compile_latex_in(source.to_string(), Vec::new(), None, None, temp_root.path())
                .expect("compile after a failed attempt should succeed");
        assert!(retried
            .pdf_data_url
            .starts_with("data:application/pdf;base64,"));
        assert_eq!(fs::read_dir(temp_root.path()).unwrap().count(), 0);
    }

    #[test]
    fn native_compile_resolves_special_character_image_ids() {
        if Command::new("xelatex").arg("--version").output().is_err()
            || Command::new("latexmk").arg("-v").output().is_err()
        {
            return;
        }
        let bytes = include_bytes!("../../scripts/fixtures/image-grid.png");
        let image = CompileAsset {
            id: "grid..sample/v1".to_string(),
            mime_type: "image/png".to_string(),
            name: "grid.png".to_string(),
            data_url: format!("data:image/png;base64,{}", BASE64.encode(bytes)),
        };
        let source = r#"\documentclass[10pt,a4paper,fontset=none]{ctexart}
\usepackage[a4paper,left=54pt,right=54pt,top=54pt,bottom=54pt]{geometry}
\usepackage{dnd-module}
\usepackage{graphicx}
\begin{document}
\includegraphics[width=40mm]{assets/asset-0.png}
\end{document}
"#;
        let result = compile_latex(source.to_string(), vec![image], None, None)
            .expect("native image PDF compile failed");
        assert!(BASE64
            .decode(result.pdf_data_url.split_once(',').unwrap().1)
            .unwrap()
            .starts_with(b"%PDF-"));
    }

    #[test]
    fn resolves_theme_sources_and_rejects_unknown_themes() {
        let (storm, storm_fonts) = theme_assets("storm-isle").expect("storm theme");
        assert!(storm.contains("dnd-module"));
        assert!(storm_fonts.is_empty());
        let (official, official_fonts) = theme_assets("official-5e").expect("official theme");
        assert!(official.contains("dndfontdir"));
        assert!(official_fonts
            .iter()
            .any(|font| font.file == "Bookinsanity.otf"));
        assert!(theme_assets("official-6e").is_err());
    }

    #[test]
    fn native_compile_supports_the_official_theme() {
        if Command::new("xelatex").arg("--version").output().is_err()
            || Command::new("latexmk").arg("-v").output().is_err()
        {
            return;
        }
        let source = r#"\documentclass[10pt,a4paper,fontset=none]{ctexart}
\usepackage[a4paper,left=54pt,right=54pt,top=54pt,bottom=54pt]{geometry}
\usepackage{dnd-module}
\begin{document}
\fontsize{8.5pt}{18pt}\selectfont
\DNDChapter{官方主题验收}{Official theme check}
\DNDHeading{1}{测试标题}{Test heading}
这是官方 5e 主题的最小 PDF 验收内容。
\end{document}
"#;
        let result = compile_latex(
            source.to_string(),
            Vec::new(),
            Some("official-5e".to_string()),
            None,
        )
        .expect("official theme PDF compile failed");
        assert!(BASE64
            .decode(result.pdf_data_url.split_once(',').unwrap().1)
            .unwrap()
            .starts_with(b"%PDF-"));
    }

    #[test]
    fn rejects_unverified_runtime_manifests_before_probe() {
        let root = tempfile_runtime_dir("unverified");
        fs::write(
            root.join("runtime-manifest.json"),
            r#"{"schemaVersion":1,"runtimeId":"bundled-minimal-texlive-2025","verificationState":"unverified","evidenceId":null,"xelatex":"bin/xelatex","latexmk":"bin/latexmk"}"#,
        )
        .expect("manifest should be writable");
        let error = resolve_verified_runtime_at("bundled-minimal-texlive-2025", &root)
            .expect_err("unverified runtime must never resolve");
        assert!(error.contains("尚未通过验证"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn rejects_runtime_tool_paths_outside_the_app_directory() {
        let root = tempfile_runtime_dir("escape");
        fs::write(
            root.join("runtime-manifest.json"),
            r#"{"schemaVersion":1,"runtimeId":"bundled-minimal-texlive-2025","verificationState":"verified","evidenceId":"fixture","xelatex":"../xelatex","latexmk":"bin/latexmk"}"#,
        )
        .expect("manifest should be writable");
        let error = resolve_verified_runtime_at("bundled-minimal-texlive-2025", &root)
            .expect_err("path traversal must be rejected");
        assert!(error.contains("目录内相对路径"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn bundled_runtime_environment_does_not_inherit_host_path() {
        let root = Path::new(r"\\?\C:\runtime-fixture");
        let environment = runtime_environment(root);
        let path = environment
            .iter()
            .find(|(name, _)| name == "PATH")
            .map(|(_, value)| value.as_str())
            .expect("bundled runtime should define an isolated PATH");
        assert!(path.contains(r"C:\runtime-fixture\bin\windows"));
        assert!(!path.contains(r"\\?\"));
        assert!(!path.contains("dnd-module-studio-host-path-fixture"));
        let values = environment
            .iter()
            .cloned()
            .collect::<std::collections::HashMap<_, _>>();
        assert!(values
            .get("TEXMFCNF")
            .is_some_and(|value| value.contains("texmf-dist\\web2c")));
        assert!(values
            .get("TEXFORMATS")
            .is_some_and(|value| value.ends_with("texmf-var\\web2c\\xetex")));
        assert!(environment
            .iter()
            .all(|(_, value)| !value.contains(r"\\?\")));
    }

    #[test]
    fn archive_entry_limit_covers_the_full_snapshot_but_remains_bounded() {
        assert!(super::MAX_ZIP_ENTRIES >= 241_081);
        assert!(super::MAX_ZIP_ENTRIES <= 300_000);
        assert!(super::MAX_ARCHIVE_BYTES >= 6_184_361_771);
        assert!(super::MAX_EXPANDED_BYTES >= 9_249_176_356);
    }

    #[test]
    fn parses_file_urls_and_rejects_remote_install_sources() {
        let path = std::env::temp_dir().join("dnd-runtime-fixture.zip");
        let url = Url::from_file_path(&path).expect("temporary path should become a file URL");
        assert!(
            matches!(resolve_artifact_source(url.as_str()), Ok(ArtifactSource::File(value)) if value == path)
        );
        assert!(resolve_artifact_source("https://example.invalid/runtime.zip").is_err());
    }

    #[test]
    fn validates_fixed_https_artifact_urls_and_rejects_http_or_escape() {
        let base = "https://downloads.example.invalid/texlive-2025/";
        let valid = Url::parse("https://downloads.example.invalid/texlive-2025/minimal.zip")
            .expect("valid HTTPS URL");
        assert!(validate_https_artifact_url(&valid, base).is_ok());
        let http = Url::parse("http://downloads.example.invalid/texlive-2025/minimal.zip")
            .expect("valid HTTP URL");
        assert!(validate_https_artifact_url(&http, base).is_err());
        let outside = Url::parse("https://downloads.example.invalid/other/minimal.zip")
            .expect("valid HTTPS URL");
        assert!(validate_https_artifact_url(&outside, base).is_err());
        let query =
            Url::parse("https://downloads.example.invalid/texlive-2025/minimal.zip?token=x")
                .expect("valid HTTPS URL");
        assert!(validate_https_artifact_url(&query, base).is_err());
    }

    #[test]
    fn failed_artifact_verification_preserves_the_current_runtime() {
        let parent = tempfile_runtime_parent("hash");
        let target = parent.join("bundled-minimal-texlive-2025");
        fs::create_dir_all(&target).expect("current runtime should be created");
        fs::write(target.join("keep.txt"), b"old runtime").expect("marker should be written");
        let artifact = parent.join("fixture.zip");
        fs::write(&artifact, b"not a runtime archive").expect("fixture should be written");
        let result =
            install_runtime_from_archive("bundled-minimal-texlive-2025", &artifact, &parent);
        assert!(result.is_err());
        assert_eq!(
            fs::read_to_string(target.join("keep.txt")).unwrap(),
            "old runtime"
        );
        let _ = fs::remove_dir_all(parent);
    }

    #[test]
    fn unverified_archive_is_extracted_to_staging_but_never_switched() {
        let parent = tempfile_runtime_parent("unverified-archive");
        let target = parent.join("bundled-minimal-texlive-2025");
        fs::create_dir_all(&target).expect("current runtime should be created");
        fs::write(target.join("keep.txt"), b"old runtime").expect("marker should be written");
        let artifact = parent.join("fixture.zip");
        write_zip(&artifact, &[("runtime-manifest.json", br#"{"schemaVersion":1,"runtimeId":"bundled-minimal-texlive-2025","verificationState":"unverified","evidenceId":null,"xelatex":"bin/xelatex","latexmk":"bin/latexmk.pl","perl":"bin/perl.exe"}"#)]);
        let result =
            install_runtime_from_archive("bundled-minimal-texlive-2025", &artifact, &parent);
        assert!(result.unwrap_err().contains("尚未通过验证"));
        assert_eq!(
            fs::read_to_string(target.join("keep.txt")).unwrap(),
            "old runtime"
        );
        let _ = fs::remove_dir_all(parent);
    }

    fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let file = File::create(path).expect("zip fixture should be created");
        let mut writer = ZipWriter::new(file);
        for (name, bytes) in entries {
            writer
                .start_file(*name, SimpleFileOptions::default())
                .expect("zip entry should start");
            writer
                .write_all(bytes)
                .expect("zip entry should be written");
        }
        writer.finish().expect("zip fixture should finish");
    }

    fn tempfile_runtime_parent(label: &str) -> std::path::PathBuf {
        let path =
            std::env::temp_dir().join(format!("dnd-runtime-parent-{label}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("runtime parent should be created");
        path
    }

    fn tempfile_runtime_dir(label: &str) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("dnd-runtime-{label}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("runtime fixture directory should be created");
        path
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            detect_latex,
            compile_latex,
            runtime_install_catalog,
            install_verified_runtime,
            start_extended_job,
            extended_job_status,
            get_runtime_selection,
            set_runtime_selection,
            read_measurement_cache,
            autosave_project,
            save_project_package,
            open_project_package
        ])
        .run(tauri::generate_context!())
        .expect("error while running D&D Module Studio");
}
