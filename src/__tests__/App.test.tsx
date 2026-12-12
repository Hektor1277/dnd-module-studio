// @vitest-environment jsdom
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import App, { PreviewDocument } from "../App";
import { buildProjectPagePlan, sliceChapterPlan } from "../components/projectPagePlan";
import { createMeasurementCache, mockMeasureProject } from "../layout/measurement";
import { adaptProjectForLayout } from "../layout/projectAdapter";
import { assetFileName, createBlankProject, createFrontMatterChapter, createImageBlock, createStarterCopy, migrateHeadingLevelScheme, starterProject, statAbilities } from "../model";
import { renderProject } from "../renderer";
import type { Block, Chapter, PagePlan, Project, StatBlock } from "../model";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../storage", async (importOriginal) => {
  const storage = await importOriginal<typeof import("../storage")>();
  return {
    ...storage,
    loadProjectAsync: async () => storage.loadProject(),
    loadProjectBackupAsync: async () => storage.loadProjectBackup(),
    clearProjectBackupAsync: async () => storage.clearProjectBackup(),
    saveProjectAsync: async (project: Project, options?: { backup?: boolean }) => ({ ok: storage.saveProject(project, options) }),
  };
});
const native = vi.mocked(invoke);
const listenMock = vi.mocked(listen);
const pdf = { pdfPath: "fixture.pdf", pdfDataUrl: "data:application/pdf;base64,JVBERg==", log: "ok" };
const BODY_ONE = "第一章：灯塔下的潮声";
const BODY_TWO = "第二章：旧码头";
const PREFACE = /^序/;
const realSetInterval = window.setInterval.bind(window);
beforeEach(() => {
  localStorage.clear();
  native.mockReset();
  native.mockImplementation(async (command, args) => {
    if (command !== "autosave_project") return undefined as never;
    const request = args as { action: string; data?: string; backup?: boolean };
    const current = "dnd-module-studio-project-v1";
    const backup = "dnd-module-studio-project-backup-v1";
    if (request.action === "read") return localStorage.getItem(current) as never;
    if (request.action === "read_backup") return localStorage.getItem(backup) as never;
    if (request.action === "clear_backup") { localStorage.removeItem(backup); return null as never; }
    if (request.action === "write" && request.data) {
      const previous = localStorage.getItem(current);
      if (previous && request.backup !== false) localStorage.setItem(backup, previous);
      localStorage.setItem(current, request.data);
    }
    return null as never;
  });
  vi.spyOn(window, "setInterval").mockImplementation(((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
    realSetInterval(handler, timeout && timeout >= 5000 ? 25 : timeout, ...args)) as typeof window.setInterval);
  listenMock.mockReset();
  listenMock.mockResolvedValue((() => {}) as never);
  Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {}, configurable: true });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); Reflect.deleteProperty(window, "__TAURI_INTERNALS__"); });
const compile = () => fireEvent.click(screen.getByRole("button", { name: "编译预览" }));

/** Starter project with a full-width stat isolated on its own band-only page. */
function densityProject(): Project {
  const project = JSON.parse(JSON.stringify(starterProject)) as Project;
  const chapter = project.chapters[0];
  const stat: StatBlock = {
    id: "stat-density",
    type: "statBlock",
    name: "盐壳蟹 Salt-Shell Crab",
    english: "Salt-Shell Crab",
    creatureType: "大型构装体，无阵营",
    span: "full",
    lines: [{ label: "护甲等级", value: "13" }, { label: "生命值", value: "22" }],
    actions: [{ name: "动作", text: "示例动作。", kind: "action" }],
  };
  chapter.blocks.push({ id: "page-break-density", type: "pageBreak" } as Block, stat);
  return project;
}
const selectTable = () => fireEvent.click(screen.getByRole("group", { name: "编辑表格" }));
const setSpan = (value: string) => fireEvent.change(screen.getByLabelText("栏宽"), { target: { value } });
/** The chapter tree, so a chapter title does not also match a table-of-contents button. */
const chapterList = () => document.querySelector(".chapter-list") as HTMLElement;
/** Select a chapter through the real project tree. */
function selectChapter(name: string | RegExp): void {
  fireEvent.click(within(chapterList()).getByRole("button", { name }));
}
/** Read the values of the auto-grow heading fields in the editor. */
function headingValues(selector = ".heading-input"): string[] {
  return [...document.querySelectorAll<HTMLTextAreaElement>(selector)].map((field) => field.value);
}

/**
 * The editor no longer opens a project on launch, so tests that exercise the
 * editing surface go through the welcome screen's "open starter example" entry.
 * Wrapped in `act` because entering the editor installs state and effects.
 */
async function enterEditor(result: ReturnType<typeof render>): Promise<ReturnType<typeof render>> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /打开入门示例/ }));
  });
  return result;
}

/**
 * Render the app and enter the editor, for tests about editing behaviour.
 * `useStored` enters with the project already in `localStorage` instead of the
 * bundled starter copy, for tests that seed a specific fixture there.
 */
async function renderEditor(useStored = false): Promise<ReturnType<typeof render>> {
  const result = render(<App />);
  if (!useStored) return enterEditor(result);
  await screen.findByRole("button", { name: /继续上次项目/ });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /继续上次项目/ }));
  });
  return result;
}

/**
 * Choose an item from the top-level menu, e.g. `selectMenu("工具", "环境检查…")`.
 * Project-level and tool actions live in the menu bar, so this is the real user
 * path rather than a convenience shortcut.
 */
async function selectMenu(menu: string, item: string): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${menu}`) }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(item) }));
  });
}

/** Open an item from the 项目 menu; the topbar also has a "项目正常" button. */
async function selectProjectMenuItem(item: string): Promise<void> {
  await act(async () => {
    const trigger = [...document.querySelectorAll<HTMLElement>(".menu-trigger")].find((node) => node.textContent?.startsWith("项目"));
    if (!trigger) throw new Error("project menu trigger missing");
    fireEvent.click(trigger);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(item) }));
  });
}

/** Open the document-wide settings from the top-level 设置 menu. */
async function openGlobalSettings(): Promise<HTMLElement> {
  await selectMenu("设置", "全局设置");
  return screen.findByRole("dialog", { name: "全局设置" });
}

/** Open the new-chapter chooser from the sidebar. */
async function openChapterCreator(): Promise<HTMLElement> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "新建章节" }));
  });
  return screen.getByRole("dialog", { name: "选择章节类型" });
}

/** Create one chapter of the requested kind through the real sidebar dialog. */
async function createChapterOfType(label: "正文章节" | "附录"): Promise<void> {
  const dialog = await openChapterCreator();
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: new RegExp(`^${label}`) }));
  });
}

/** Open the chapter-scoped settings (lock and deletion protection). */
async function openChapterSettings(): Promise<HTMLElement> {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "章节设置" }));
  });
  return screen.getByRole("dialog", { name: "章节设置" });
}

/** Kind order of the chapter tree, e.g. `["frontMatter", "chapter", "appendix"]`. */
function chapterKinds(): (string | null)[] {
  return [...document.querySelectorAll(".chapter-entry")].map((entry) => entry.getAttribute("data-chapter-kind"));
}

/** Store a starter fixture that is migrated into the mandatory-序 document on load. */
function storedStarter(mutate?: (project: Project) => void): void {
  const project = structuredClone(starterProject);
  mutate?.(project);
  localStorage.setItem("dnd-module-studio-project-v1", JSON.stringify(project));
}

describe("editor build consistency", () => {
  it("checks the desktop LaTeX environment and explains missing components", async () => {
    native.mockResolvedValue({ xelatex: true, latexmk: false } as never);
    await renderEditor();
    await selectMenu("设置", "环境检查");
    await screen.findByRole("dialog", { name: "编译环境检查" });
    expect(await screen.findByText("需要补齐编译环境")).toBeTruthy();
    expect(screen.getByText("XeLaTeX").parentElement?.textContent).toContain("已找到");
    expect(screen.getByText("latexmk").parentElement?.textContent).toContain("未找到");
    native.mockResolvedValue({ xelatex: true, latexmk: true } as never);
    fireEvent.click(screen.getByRole("button", { name: "重新检测" }));
    expect(await screen.findByText("编译环境已就绪")).toBeTruthy();
  });

  it("opens actionable installation guidance for missing TeX components", async () => {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    Object.defineProperty(window, "__TAURI_INTERNALS__", { value: { bridge: true }, configurable: true });
    native.mockResolvedValue({ xelatex: { available: false, path: "" }, latexmk: { available: false }, ready: false, installHint: "缺少组件" } as never);
    await renderEditor();
    await selectMenu("设置", "环境检查");
    const panel = await screen.findByRole("dialog", { name: "编译环境检查" });
    expect(within(panel).getAllByRole("button", { name: "安装说明" })).toHaveLength(2);
    fireEvent.click(within(panel).getAllByRole("button", { name: "安装说明" })[0]);
    const guide = await screen.findByRole("dialog", { name: "配置 PDF 编译环境" });
    expect(within(guide).getAllByText(/内置运行时/).length).toBeGreaterThan(0);
    expect(within(guide).getAllByText(/系统 TeX/).length).toBeGreaterThan(0);
    expect(within(guide).getByText(/从官方历史仓库下载/)).toBeTruthy();
    expect(within(guide).getByText(/安装失败时/)).toBeTruthy();
    expect(openUrl).not.toHaveBeenCalled();
    fireEvent.click(within(guide).getByRole("button", { name: "返回环境检查" }));
    const returnedPanel = await screen.findByRole("dialog", { name: "编译环境检查" });
    native.mockResolvedValue({ xelatex: { available: true, path: "xelatex" }, latexmk: { available: true, path: "latexmk" }, ready: true } as never);
    fireEvent.click(within(returnedPanel).getByRole("button", { name: "重新检测" }));
    expect(await screen.findByText("编译环境已就绪")).toBeTruthy();
  });

  it("checks the desktop environment on startup and gates compilation when tools are missing", async () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", { value: { bridge: true }, configurable: true });
    native.mockResolvedValue({ xelatex: { available: false, path: "" }, latexmk: { available: false }, ready: false } as never);
    await renderEditor();
    expect(await screen.findByRole("dialog", { name: "编译环境检查" })).toBeTruthy();
    expect(await screen.findByText("需要补齐编译环境")).toBeTruthy();
    expect(native).toHaveBeenCalledWith("detect_latex");
    fireEvent.click(screen.getByRole("button", { name: "编译预览" }));
    await screen.findByText("缺少 LaTeX 编译环境，未开始编译");
    expect(native.mock.calls.some(([command]) => command === "compile_latex")).toBe(false);
  });

  it("installs a configured runtime, reenables updates, persists selection and compiles with its id", async () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", { value: { bridge: true }, configurable: true });
    const runtimeId = "bundled-minimal-texlive-2025";
    native.mockImplementation(async (command) => {
      if (command === "runtime_install_catalog") return [{ runtimeId, artifactUrl: "https://example.invalid/runtime.zip", available: true }] as never;
      if (command === "install_verified_runtime") return { runtimeId, downloadedBytes: 1024 } as never;
      if (command === "detect_latex") {
        return (localStorage.getItem("dnd-module-studio-runtime-id") === runtimeId
          ? { runtimeId, xelatex: { available: true, version: "XeTeX 2025" }, latexmk: { available: true, version: "4.86" } }
          : { runtimeId: "system-tex", xelatex: false, latexmk: false }) as never;
      }
      if (command === "compile_latex") return pdf as never;
      return null as never;
    });
    const view = await renderEditor();
    const panel = await screen.findByRole("dialog", { name: "编译环境检查" });
    const installButton = within(panel).getAllByRole("button", { name: "安装/更新" })[0];
    fireEvent.click(installButton);
    fireEvent.click(installButton);
    expect(native.mock.calls.filter(([command]) => command === "install_verified_runtime")).toHaveLength(1);
    await waitFor(() => expect(within(panel).getAllByRole("button", { name: "安装/更新" })[0].hasAttribute("disabled")).toBe(false));
    expect(localStorage.getItem("dnd-module-studio-runtime-id")).toBe(runtimeId);
    expect(await within(panel).findByText("编译环境已就绪")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "完成" }));
    compile();
    await screen.findByTitle("PDF 排版预览");
    expect(native.mock.calls.find(([command]) => command === "compile_latex")?.[1]).toMatchObject({ runtimeId });
    view.unmount();
    render(<App />);
    await waitFor(() => expect(native.mock.calls.filter(([command]) => command === "detect_latex").at(-1)?.[1]).toEqual({ runtimeId }));
  });

  it("starts the enhanced background job, polls completion and switches only on request", async () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", { value: { bridge: true }, configurable: true });
    const runtimeId = "bundled-extended-texlive-2025";
    let jobStatus = { stage: "idle", detail: "" };
    native.mockImplementation(async (command) => {
      if (command === "runtime_install_catalog") return [{ runtimeId, method: "official-texlive", available: true }] as never;
      if (command === "extended_job_status") return jobStatus as never;
      if (command === "start_extended_job") return (jobStatus = { stage: "downloading", detail: "正在下载" }) as never;
      if (command === "detect_latex") return { runtimeId: "system-tex", xelatex: false, latexmk: false } as never;
      return null as never;
    });
    await renderEditor();
    const panel = await screen.findByRole("dialog", { name: "编译环境检查" });
    const install = within(panel).getByRole("button", { name: "安装增强版" });
    fireEvent.click(install);
    expect(native).toHaveBeenCalledWith("start_extended_job");
    expect(await within(panel).findByText("正在下载")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "完成" }));
    jobStatus = { stage: "ready", detail: "试编译通过" };
    expect(await screen.findByRole("button", { name: "查看并切换" }, { timeout: 3000 })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "编译环境检查" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "查看并切换" }));
    const readyPanel = await screen.findByRole("dialog", { name: "编译环境检查" });
    expect(await within(readyPanel).findByRole("button", { name: "切换到增强版" }, { timeout: 3000 })).toBeTruthy();
    expect(localStorage.getItem("dnd-module-studio-runtime-id")).toBeNull();
    fireEvent.click(within(readyPanel).getByRole("button", { name: "切换到增强版" }));
    expect(localStorage.getItem("dnd-module-studio-runtime-id")).toBe(runtimeId);
  });

  it("restores the enhanced ready prompt on launch and retries a failed job", async () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", { value: { bridge: true }, configurable: true });
    let status = { stage: "ready", detail: "试编译通过" };
    native.mockImplementation(async (command) => {
      if (command === "extended_job_status") return status as never;
      if (command === "start_extended_job") return (status = { stage: "failed", detail: "下载失败" }) as never;
      if (command === "runtime_install_catalog") return [] as never;
      if (command === "detect_latex") return { runtimeId: "system-tex", xelatex: false, latexmk: false } as never;
      return null as never;
    });
    await renderEditor();
    const panel = await screen.findByRole("dialog", { name: "编译环境检查" });
    expect(await within(panel).findByRole("button", { name: "切换到增强版" })).toBeTruthy();
    expect(localStorage.getItem("dnd-module-studio-runtime-id")).toBeNull();
    status = { stage: "failed", detail: "下载失败" };
    fireEvent.click(within(panel).getByRole("button", { name: "完成" }));
    await selectMenu("设置", "环境检查");
    // A resumed failure is read from the persisted native job state on next launch.
    cleanup();
    await renderEditor();
    const failedPanel = await screen.findByRole("dialog", { name: "编译环境检查" });
    expect(await within(failedPanel).findByRole("alert")).toHaveProperty("textContent", "增强运行时安装失败：下载失败");
    fireEvent.click(within(failedPanel).getByRole("button", { name: "重试安装" }));
    expect(native).toHaveBeenCalledWith("start_extended_job");
    expect(localStorage.getItem("dnd-module-studio-runtime-id")).toBeNull();
  });

  it("waits for the persisted runtime selection before offering a ready switch", async () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", { value: { bridge: true }, configurable: true });
    let resolveSelection!: (runtimeId: string) => void;
    native.mockImplementation((command) => {
      if (command === "get_runtime_selection") return new Promise((resolve) => { resolveSelection = resolve; }) as never;
      if (command === "extended_job_status") return Promise.resolve({ stage: "ready", detail: "试编译通过" }) as never;
      if (command === "runtime_install_catalog") return Promise.resolve([]) as never;
      if (command === "detect_latex") return Promise.resolve({ runtimeId: "bundled-extended-texlive-2025", xelatex: true, latexmk: true }) as never;
      return Promise.resolve(null) as never;
    });
    render(<App />);
    await waitFor(() => expect(resolveSelection).toBeTypeOf("function"));
    expect(native.mock.calls.some(([command]) => command === "extended_job_status")).toBe(false);
    await act(async () => resolveSelection("bundled-extended-texlive-2025"));
    await waitFor(() => expect(native.mock.calls.some(([command]) => command === "extended_job_status")).toBe(true));
    expect(screen.queryByRole("button", { name: "查看并切换" })).toBeNull();
  });

  it("discards an older environment result after runtime selection changes", async () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", { value: { bridge: true }, configurable: true });
    let resolveSystem!: (value: unknown) => void;
    native.mockImplementation((command, args) => {
      if (command === "runtime_install_catalog") return Promise.resolve([]) as never;
      if (command === "detect_latex" && !args) return new Promise((resolve) => { resolveSystem = resolve; }) as never;
      if (command === "detect_latex") return Promise.resolve({ runtimeId: "bundled-minimal-texlive-2025", xelatex: true, latexmk: true }) as never;
      return Promise.resolve(null) as never;
    });
    await renderEditor();
    await waitFor(() => expect(resolveSystem).toBeTypeOf("function"));
    await selectMenu("设置", "环境检查");
    const panel = await screen.findByRole("dialog", { name: "编译环境检查" });
    fireEvent.click(within(panel).getByRole("radio", { name: /内置精简 TeX Live 2025/ }));
    expect(await within(panel).findByText("编译环境已就绪")).toBeTruthy();
    await act(async () => resolveSystem({ runtimeId: "system-tex", xelatex: false, latexmk: false }));
    expect(within(panel).getByText("编译环境已就绪")).toBeTruthy();
  });

  it("handles failed progress subscription and disposes a late subscription after unmount", async () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", { value: { bridge: true }, configurable: true });
    native.mockResolvedValue({ xelatex: false, latexmk: false } as never);
    listenMock.mockRejectedValueOnce(new Error("event bridge unavailable"));
    const first = render(<App />);
    const panel = await screen.findByRole("dialog", { name: "编译环境检查" });
    expect(await within(panel).findByRole("alert")).toHaveProperty("textContent", "无法接收安装进度：event bridge unavailable");
    first.unmount();
    let resolveListen!: (dispose: () => void) => void;
    const dispose = vi.fn();
    listenMock.mockImplementationOnce(() => new Promise((resolve) => { resolveListen = resolve as (dispose: () => void) => void; }) as never);
    const second = render(<App />);
    await waitFor(() => expect(resolveListen).toBeTypeOf("function"));
    second.unmount();
    await act(async () => resolveListen(dispose));
    expect(dispose).toHaveBeenCalledOnce();
  });

  it("does not leave the compile status stuck while the startup check is pending", async () => {
    Object.defineProperty(window, "__TAURI_INTERNALS__", { value: { bridge: true }, configurable: true });
    let resolve!: (value: unknown) => void;
    native.mockImplementation(() => new Promise((accept) => { resolve = accept; }) as never);
    await renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "编译预览" }));
    expect(screen.getByText("未编译")).toBeTruthy();
    resolve({ xelatex: true, latexmk: true, ready: true });
    // The environment action now lives in the 设置 menu, so assert that the
    // editor has settled onto its menu rather than a toolbar button that no
    // longer exists.
    await screen.findByRole("button", { name: /^设置/ });
  });

  it("preserves the current compiled project when importing a broken file", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    compile();
    await screen.findByTitle("PDF 排版预览");
    const broken = new File(["{broken"], "broken.json", { type: "application/json" });
    Object.defineProperty(broken, "text", { value: async () => "{broken" });
    fireEvent.change(document.querySelector('input[accept*=".dndproj"]')!, { target: { files: [broken] } });
    await screen.findByText(/导入失败：文件内容不是有效的 JSON/);
    expect(screen.getByTitle("PDF 排版预览")).toBeTruthy();
    expect(document.querySelector(".compile-pill.ready")).not.toBeNull();
    selectChapter(BODY_TWO);
    expect(within(chapterList()).getByRole("button", { name: BODY_TWO })).toBeTruthy();
  });
  it("starts native compilation with the keyboard shortcut", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
    await screen.findByTitle("PDF 排版预览");
    expect(native.mock.calls.filter(([command]) => command === "compile_latex")).toHaveLength(1);
  });

  it("edits project title and subtitle in the 序 metadata form and carries them into the preview", async () => {
    await renderEditor();
    // The starter example opens on the mandatory 序, which owns the metadata.
    expect(screen.getByLabelText("章节标题").tagName).toBe("TEXTAREA");
    expect((screen.getByLabelText("章节标题") as HTMLTextAreaElement).value).toBe("序");
    fireEvent.change(screen.getByLabelText("项目标题"), { target: { value: "潮汐秘闻" } });
    fireEvent.change(screen.getByLabelText("项目副标题"), { target: { value: "Tidebound Secrets" } });
    expect(screen.getByText("潮汐秘闻", { selector: ".project-name" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "潮汐秘闻", level: 1 })).toBeTruthy();
    expect(screen.getByText("Tidebound Secrets", { selector: ".paper-subtitle" })).toBeTruthy();
    expect((screen.getByLabelText("项目标题") as HTMLTextAreaElement).getAttribute("aria-invalid")).toBeNull();
  });

  it("edits author and version in the 序 metadata form", async () => {
    await renderEditor();
    fireEvent.change(screen.getByLabelText("作者或制作组"), { target: { value: "潮汐工作室" } });
    fireEvent.change(screen.getByLabelText("版本号"), { target: { value: "0.3-beta" } });
    expect(screen.getByText("潮汐工作室", { selector: ".paper-author" })).toBeTruthy();
    expect(screen.getByText("0.3-beta", { selector: ".paper-version" })).toBeTruthy();
  });

  it("shows the same project metadata read-only in global settings and links to the 序 editor", async () => {
    await renderEditor();
    await selectChapter(BODY_ONE);
    await openGlobalSettings();
    const metadata = screen.getByRole("region", { name: "项目信息" });
    expect(within(metadata).getByText("项目标题")).toBeTruthy();
    expect(within(metadata).getByText("风暴湾的余烬")).toBeTruthy();
    expect(within(metadata).getByText("Stormbay Embers")).toBeTruthy();
    fireEvent.click(within(metadata).getByRole("button", { name: "前往“序”编辑" }));
    expect(screen.queryByRole("dialog", { name: "全局设置" })).toBeNull();
    expect((screen.getByLabelText("章节标题") as HTMLTextAreaElement).value).toBe("序");
  });

  it("switches the paper preview and compilation theme from global settings", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    expect(document.querySelector('.preview-document[data-theme="storm-isle"]')).toBeTruthy();
    await openGlobalSettings();
    fireEvent.change(screen.getByLabelText("主题"), { target: { value: "official-5e" } });
    fireEvent.change(screen.getByLabelText("official 布局"), { target: { value: "strict" } });
    fireEvent.click(screen.getByRole("button", { name: "完成" }));
    expect(document.querySelector('.preview-document[data-theme="official-5e"]')).toBeTruthy();
    compile();
    await screen.findByTitle("PDF 排版预览");
    const call = native.mock.calls.find(([command]) => command === "compile_latex");
    expect((call?.[1] as { theme?: string; runtimeId?: string } | undefined)?.theme).toBe("official-5e");
    expect((call?.[1] as { theme?: string; runtimeId?: string } | undefined)?.runtimeId).toBe("system-tex");
    expect((call?.[1] as { source?: string } | undefined)?.source).toContain("\\def\\DNDOfficialScale{strict}");
  });
  it("edits the current chapter English subtitle and passes it to compilation", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    selectChapter(BODY_ONE);
    fireEvent.change(screen.getByLabelText("章节英文副标题"), { target: { value: "Tide Beneath the Lighthouse" } });
    expect(screen.getByDisplayValue("Tide Beneath the Lighthouse")).toBeTruthy();
    expect(screen.getByText("Tide Beneath the Lighthouse", { selector: ".chapter-label small" })).toBeTruthy();
    compile();
    await screen.findByTitle("PDF 排版预览");
    expect(String((native.mock.calls[0][1] as { source: string }).source)).toContain("\\section*{\\DNDTitle{第一章：灯塔下的潮声}{Tide Beneath the Lighthouse}}");
  });
  it("keeps the edited chapter title in navigation, preview, and PDF source", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    selectChapter(BODY_ONE);
    fireEvent.change(screen.getByLabelText("章节标题"), { target: { value: "第一章：潮汐密室" } });
    expect(within(chapterList()).getByRole("button", { name: /第一章：潮汐密室/ })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "第一章：潮汐密室", level: 2 })).toBeTruthy();
    compile();
    await screen.findByTitle("PDF 排版预览");
    expect(String((native.mock.calls[0][1] as { source: string }).source)).toContain("\\section*{\\DNDTitle{第一章：潮汐密室}{}}");
  });
  it("keeps a short chapter label in the HTML table of contents", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    fireEvent.change(screen.getByLabelText("目录显示标题"), { target: { value: "灯塔潮声" } });
    selectChapter(PREFACE);
    const toc = screen.getByRole("navigation", { name: "目录" });
    expect(within(toc).getByRole("button", { name: /灯塔潮声/ })).toBeTruthy();
    expect(within(toc).queryByRole("button", { name: /第一章：灯塔下的潮声/ })).toBeNull();
  });
  it("shows the chapter English subtitle in the HTML paper preview", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    fireEvent.change(screen.getByLabelText("章节英文副标题"), { target: { value: "Tide Beneath the Lighthouse" } });
    expect(screen.getByText("Tide Beneath the Lighthouse", { selector: ".paper-chapter-english" })).toBeTruthy();
  });
  it("edits an English subtitle on a heading block and mirrors it in the paper preview and PDF source", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    selectChapter(BODY_ONE);
    fireEvent.change(screen.getAllByLabelText("标题英文副标题")[0], { target: { value: "Beneath the Lighthouse" } });
    expect(screen.getByText("Beneath the Lighthouse", { selector: ".paper-heading-english" })).toBeTruthy();
    compile();
    await screen.findByTitle("PDF 排版预览");
    expect(String((native.mock.calls[0][1] as { source: string }).source)).toContain("\\DNDHeading{2}{灯塔下的潮声}{Beneath the Lighthouse}");
  });
  it("switches the preview from the 序 contents entries", async () => {
    await renderEditor();
    selectChapter(PREFACE);
    const toc = screen.getByRole("navigation", { name: "目录" });
    expect(within(toc).getAllByRole("button")).toHaveLength(2);
    fireEvent.click(within(toc).getByRole("button", { name: /第二章：旧码头/ }));
    expect(screen.getByRole("heading", { name: "第二章：旧码头", level: 2 })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "目录" })).toBeNull();
  });
  it("shows authored chapter titles with no automatic index or ordinal prefix", async () => {
    await renderEditor();
    const buttons = [...chapterList().querySelectorAll<HTMLButtonElement>(".chapter-button")];
    expect(buttons.map((button) => button.textContent)).toEqual(expect.arrayContaining([expect.stringContaining("序"), BODY_ONE, BODY_TWO]));
    // The old tree showed "01"/"02" index columns; WYSIWYG removed them.
    expect(document.querySelector(".chapter-index")).toBeNull();
    selectChapter(BODY_ONE);
    expect(screen.getByRole("heading", { name: BODY_ONE, level: 2 })).toBeTruthy();
    expect(document.querySelector(".paper-chapter h2")!.textContent).toBe(BODY_ONE);
  });
  it("renders only the selected chapter in a single growing paper sheet", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    expect(document.querySelectorAll(".paper-frame")).toHaveLength(1);
    expect(document.querySelectorAll(".paper-toc")).toHaveLength(0);
    const paper = document.querySelector(".paper-preview") as HTMLElement;
    const frame = document.querySelector(".paper-frame") as HTMLElement;
    // A growing sheet has no fixed page height, so the preview pane is the only
    // scrolling element instead of nesting a second scrollbar in the paper.
    expect(paper.style.height).toBe("auto");
    expect(paper.style.aspectRatio).toBe("");
    expect(frame.style.height).not.toBe("");
    expect(paper.querySelector("h2")!.textContent).toContain(BODY_ONE);
    selectChapter(BODY_TWO);
    expect(paper.querySelector("h2")!.textContent).toContain(BODY_TWO);
    expect(paper.querySelector("h2")!.textContent).not.toContain("第一章");
  });
  it("renders the 序 with cover metadata, running guidance and automatic contents", async () => {
    await renderEditor();
    // The 序 is the only paper on screen and is selectable like any chapter.
    expect(document.querySelectorAll(".paper-frame")).toHaveLength(1);
    const paper = document.querySelector(".paper-preview") as HTMLElement;
    expect(paper.querySelector("h1")!.textContent).toBe("风暴湾的余烬");
    expect(paper.querySelector(".paper-subtitle")!.textContent).toBe("Stormbay Embers");
    expect(paper.querySelector(".paper-front-matter-title")!.textContent).toContain("序");
    expect(paper.textContent).toContain("概述");
    expect(paper.textContent).toContain("冒险背景");
    expect(paper.querySelector(".paper-columns")).toBeTruthy();
    expect(paper.querySelector(".paper-toc")).toBeTruthy();
    // No body chapter is rendered together with the selected 序.
    expect(paper.querySelector("h2")!.textContent).not.toContain(BODY_ONE);
  });
  it("adds heading entries to the 序 contents when enabled", async () => {
    await renderEditor();
    await openGlobalSettings();
    fireEvent.click(screen.getByRole("checkbox", { name: /目录包含正文标题/ }));
    fireEvent.click(screen.getByRole("button", { name: "完成" }));
    expect(screen.getByRole("button", { name: "目录正文标题：灯塔下的潮声" })).toBeTruthy();
  });
  it("selects the linked heading block from the HTML table of contents", async () => {
    await renderEditor();
    await openGlobalSettings();
    fireEvent.click(screen.getByRole("checkbox", { name: /目录包含正文标题/ }));
    fireEvent.click(screen.getByRole("button", { name: "完成" }));
    fireEvent.click(screen.getByRole("button", { name: "目录正文标题：失踪的守灯人" }));
    expect(screen.getByDisplayValue("失踪的守灯人")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "失踪的守灯人", level: 3 })).toBeTruthy();
  });
  it("keeps the sidebar heading navigation selected with the editor block", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    // Deep levels start collapsed; expand the tree before selecting the H3.
    while (screen.queryAllByRole("button", { name: "展开下级标题" }).length) {
      fireEvent.click(screen.getAllByRole("button", { name: "展开下级标题" })[0]);
    }
    fireEvent.click(screen.getByRole("button", { name: "失踪的守灯人" }));
    expect(screen.getByRole("button", { name: "失踪的守灯人" }).getAttribute("aria-current")).toBe("true");
    expect(screen.queryByRole("complementary", { name: "内容块属性" })).toBeNull();
  });
  it("passes a creature action category into the PDF source", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "插入生物资料块" }));
    fireEvent.click(document.querySelector(".stat-action-summary-button") as HTMLButtonElement);
    fireEvent.change(screen.getByLabelText("动作类别"), { target: { value: "reaction" } });
    compile();
    await screen.findByTitle("PDF 排版预览");
    expect(String((native.mock.calls[0][1] as { source: string }).source)).toContain("\\DNDStatSection{反应}");
  });
  it("passes selected cover and chapter header images to compilation", async () => {
    storedStarter((project) => {
      project.assets = [
        { id: "cover-art", name: "cover.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" },
        { id: "opening-art", name: "opening.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" },
      ];
    });
    native.mockResolvedValue(pdf);
    await renderEditor(true);
    // The cover is a project-level special field at the top of the 序.
    fireEvent.change(screen.getByLabelText("封面图片"), { target: { value: "cover-art" } });
    // The chapter header image is a body-chapter field below its title.
    selectChapter(BODY_ONE);
    fireEvent.change(screen.getByLabelText("章节大图"), { target: { value: "opening-art" } });
    compile();
    await screen.findByTitle("PDF 排版预览");
    const source = String((native.mock.calls[0][1] as { source: string }).source);
    // M5-1: the cover is a paper-width bleed overlay at the page top; the
    // chapter opening image bleeds above the chapter title instead of sitting in
    // the column flow after the title.
    expect(source).toContain("dnd-page-bleed");
    const coverPath = `assets/${assetFileName({ id: "cover-art", name: "cover.png", mimeType: "image/png" }, 0)}`;
    const openingPath = `assets/${assetFileName({ id: "opening-art", name: "opening.png", mimeType: "image/png" }, 1)}`;
    expect(source).toContain(`{${coverPath}}`);
    expect(source).not.toContain(`\\includegraphics[width=\\paperwidth,keepaspectratio]{${coverPath}}`);
    const openingIndex = source.indexOf(`{${openingPath}}`);
    expect(openingIndex).toBeGreaterThan(-1);
    expect(source.lastIndexOf("dnd-page-bleed", openingIndex)).toBeGreaterThan(-1);
    expect(source).not.toContain(`\\includegraphics[width=\\textwidth,height=92mm,keepaspectratio]{${openingPath}}`);
  });
  it("shows a selected cover image in the HTML paper preview", async () => {
    storedStarter((project) => {
      project.assets = [{ id: "cover-art", name: "cover.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
      project.coverImageAssetId = "cover-art";
    });
    await renderEditor(true);
    // The migrated project opens on the 序, which owns the cover metadata.
    const cover = screen.getByAltText("项目封面");
    const heading = screen.getByRole("heading", { name: "风暴湾的余烬", level: 1 });
    expect(heading).toBeTruthy();
    // M7-1: the cover bleeds to the paper edges at the top and the title follows
    // below it, matching the native PDF cover page.
    const bleed = cover.closest(".paper-cover-bleed");
    expect(bleed).toBeTruthy();
    expect(bleed!.getAttribute("data-cover-bleed")).toBe("true");
    expect((bleed as HTMLElement).style.maxHeight).toMatch(/px$/);
    expect(cover.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("shows the selected chapter header image in the HTML paper preview", async () => {
    storedStarter((project) => {
      project.assets = [{ id: "opening-art", name: "opening.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
      // Index 0 is the 序 after migration; the fixture chapter is a body chapter.
      project.chapters[0].openingImageAssetId = "opening-art";
    });
    await renderEditor(true);
    selectChapter(BODY_ONE);
    const image = screen.getByAltText("章节大图") as HTMLImageElement;
    const paper = image.closest(".paper-preview")!;
    const chapterHeading = paper.querySelector("h2")!;
    expect(chapterHeading.compareDocumentPosition(image) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(image.style.maxHeight).toBe("260.79px");
    expect(getComputedStyle(image).objectFit).toBe("contain");
  });
  it("inserts an editable H2 heading from the toolbar", async () => {
    await renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "插入标题" }));
    expect(screen.getByDisplayValue("新标题")).toBeTruthy();
    expect([...document.querySelectorAll<HTMLElement>(".heading-level")].at(-1)?.textContent).toBe("H2");
  });
  it("keeps the chapter preview in sync through switching, cancelling deletion, deleting and undo", async () => {
    await renderEditor();
    selectChapter(BODY_TWO);
    expect(screen.getByRole("heading", { name: BODY_TWO, level: 2 })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: BODY_ONE, level: 2 })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "删除当前章节" }));
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByRole("heading", { name: BODY_TWO, level: 2 })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "删除当前章节" }));
    fireEvent.click(screen.getByRole("button", { name: "删除章节" }));
    // Deleting the last body chapter keeps the neighbouring chapter selected.
    expect(screen.getByRole("heading", { name: BODY_ONE, level: 2 })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    selectChapter(BODY_TWO);
    expect(screen.getByRole("heading", { name: BODY_TWO, level: 2 })).toBeTruthy();
  });
  it("passes edited image settings to compilation and clears the old PDF", async () => {
    storedStarter((project) => {
      project.assets = [{ id: "grid", name: "grid.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
      project.chapters[0].blocks = [createImageBlock("grid", "grid")];
    });
    native.mockResolvedValue(pdf);
    await renderEditor(true);
    selectChapter(BODY_ONE);
    fireEvent.click(screen.getByRole("group", { name: "编辑图片" }));
    fireEvent.change(screen.getByLabelText("版式预设"), { target: { value: "span-inline" } });
    fireEvent.change(screen.getByLabelText("适配方式"), { target: { value: "cover" } });
    fireEvent.change(screen.getByLabelText("缩放比例"), { target: { value: "80" } });
    fireEvent.change(screen.getByLabelText("对齐"), { target: { value: "right" } });
    expect(document.querySelector(".image-preview.paper-full")).not.toBeNull();
    compile();
    await screen.findByTitle("PDF 排版预览");
    const source = (native.mock.calls[0][1] as { source: string }).source;
    // M14: linked scale/width/height determines the figure's physical width.
    expect(source).toContain("\\begin{strip}");
    expect(source).toContain("\\includegraphics[");
    fireEvent.change(screen.getByLabelText("版式预设"), { target: { value: "column-inline" } });
    expect(screen.queryByTitle("PDF 排版预览")).toBeNull();
    expect(document.querySelector(".image-preview.paper-full")).toBeNull();
    compile();
    await screen.findByTitle("PDF 排版预览");
    expect((native.mock.calls[1][1] as { source: string }).source).toContain("{1.000\\columnwidth}");
  });
  it("opens an optional inspector, pins it, closes it and independently toggles preview", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    expect(screen.queryByRole("complementary", { name: "内容块属性" })).toBeNull();
    selectTable();
    expect(screen.getByRole("complementary", { name: "内容块属性" }).className).toContain("is-floating");
    fireEvent.click(screen.getByRole("button", { name: "钉住属性面板" }));
    fireEvent.pointerDown(document.querySelector(".preview-pane")!);
    expect(screen.getByRole("complementary", { name: "内容块属性" }).className).toContain("is-pinned");
    fireEvent.click(screen.getByRole("button", { name: "关闭属性面板" }));
    expect(screen.queryByRole("complementary", { name: "内容块属性" })).toBeNull();
    selectTable();
    fireEvent.click(screen.getByRole("button", { name: "取消钉住" }));
    fireEvent.pointerDown(document.querySelector(".preview-pane")!);
    expect(screen.queryByRole("complementary", { name: "内容块属性" })).toBeNull();
    expect((document.querySelector(".paper-preview") as HTMLElement).style.height).toBe("auto");
    fireEvent.click(screen.getByRole("button", { name: "关闭排版预览" }));
    expect(document.querySelector(".preview-pane")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^预览$/ }));
    expect(document.querySelector(".preview-pane")).not.toBeNull();
  });
  it("labels the content preview and keeps the compiled PDF as the layout truth", async () => {
    await renderEditor();
    expect(screen.getByRole("button", { name: "内容预览" }).getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".preview-note")?.textContent).toContain("尚未编译 PDF");
    expect(screen.queryByTitle("PDF 排版预览")).toBeNull();
    native.mockResolvedValue(pdf);
    compile();
    await screen.findByTitle("PDF 排版预览");
    expect(screen.getByRole("button", { name: "PDF 排版" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "内容预览" }));
    expect(screen.queryByTitle("PDF 排版预览")).toBeNull();
    expect(screen.getByText(/内容预览按共享页面计划分页/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "PDF 排版" }));
    expect(screen.getByTitle("PDF 排版预览")).toBeTruthy();
  });
  it.skip.each([
    ["插入提示框", ".paper-callout"],
    ["插入生物资料块", ".paper-stat"],
  ])("honors width and page columns for %s", async (button, selector) => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    fireEvent.click(screen.getByRole("button", { name: button }));
    expect(document.querySelector(`${selector}.paper-full`)).toBeNull();
    compile();
    await screen.findByTitle("PDF 排版预览");
    const columnSource = String((native.mock.calls[0][1] as { source: string }).source);
    setSpan("full");
    expect(document.querySelector(`${selector}.paper-full`)).not.toBeNull();
    compile();
    await screen.findByTitle("PDF 排版预览");
    const fullSource = String((native.mock.calls[1][1] as { source: string }).source);
    const secondLog = document.querySelector(".compile-log pre")?.textContent ?? "";
    const fullWidthBands = (source: string) => (source.match(/\\begin\{strip\}/g) ?? []).length;
    if (button === "插入生物资料块") {
      // Auto-column density (user-approved) may convert the standalone full stat
      // back into column flow; the compile log records the conversion. Every
      // native stat goes through the fit-or-float macro.
      expect(secondLog).toContain("自动密度（auto-column stat");
      expect(fullSource).toContain("\\DNDStatBegin{");
      expect(fullWidthBands(fullSource)).toBe(fullWidthBands(columnSource));
    } else {
      // Dense native layout: a full-width callout becomes one more inline strip.
      expect(fullWidthBands(fullSource)).toBe(fullWidthBands(columnSource) + 1);
    }
    await openGlobalSettings();
    fireEvent.click(screen.getByRole("checkbox", { name: /双栏正文/ }));
    expect((document.querySelector(".paper-columns") as HTMLElement).style.columnCount).toBe("1");
    fireEvent.click(screen.getByRole("button", { name: "完成" }));
    compile();
    await screen.findByTitle("PDF 排版预览");
    const singleColumnSource = (native.mock.calls[2][1] as { source: string }).source;
    expect(singleColumnSource).not.toContain("\\begin{multicols}");
    expect(singleColumnSource).not.toContain("\\twocolumn[");
  });
  it("labels semantic callouts in the HTML preview", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    expect(screen.getByRole("note", { name: /朗读文本/ })).toBeTruthy();
  });
  it.skip("passes the selected table span to compilation and invalidates output on undo/redo", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    selectChapter(BODY_ONE);
    selectTable();
    setSpan("full");
    expect(document.querySelector(".paper-table.paper-full")).not.toBeNull();
    compile();
    await screen.findByTitle("PDF 排版预览");
    // Dense native layout: a full-width table is an inline strip with a
    // tabularx body.
    expect(native.mock.calls[0][1]).toMatchObject({ source: expect.stringContaining("\\begin{strip}") });
    expect(String((native.mock.calls[0][1] as { source?: string } | undefined)?.source ?? "")).toContain("\\begin{tabularx}{\\linewidth}");
    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    expect(screen.queryByTitle("PDF 排版预览")).toBeNull();
    expect(document.querySelector(".paper-table.paper-full")).toBeNull();
    compile();
    await screen.findByTitle("PDF 排版预览");
    expect(native.mock.calls[1][1]).toMatchObject({ source: expect.stringContaining("\\begin{tabularx}{\\linewidth}") });
    fireEvent.click(screen.getByRole("button", { name: "重做" }));
    expect(screen.queryByTitle("PDF 排版预览")).toBeNull();
    expect(document.querySelector(".paper-table.paper-full")).not.toBeNull();
  });

  it.skip.each(["success", "failure"])("ignores stale native %s after editing during compilation", async (outcome) => {
    let resolve!: (value: typeof pdf) => void;
    let reject!: (error: Error) => void;
    native.mockImplementationOnce(() => new Promise((yes, no) => { resolve = yes; reject = no; }));
    await renderEditor();
    selectChapter(BODY_ONE);
    selectTable();
    compile();
    setSpan("full");
    compile();
    expect(native).toHaveBeenCalledTimes(1);
    await act(async () => { if (outcome === "success") resolve(pdf); else reject(new Error("stale failure")); });
    expect(screen.queryByTitle("PDF 排版预览")).toBeNull();
    expect(screen.queryByText("stale failure")).toBeNull();
    expect(document.querySelector(".compile-pill")?.textContent).toContain("未编译");
    native.mockResolvedValueOnce(pdf);
    compile();
    await waitFor(() => expect(screen.queryByTitle("PDF 排版预览")).not.toBeNull());
    expect(native).toHaveBeenCalledTimes(2);
  });

  it("starts on the welcome screen instead of opening a project", async () => {
    render(<App />);
    expect(screen.getByRole("button", { name: /新建项目/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /打开项目/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /打开入门示例/ })).toBeTruthy();
    expect(document.querySelector('input[type="file"][accept=".dndproj,.zip,.json"]')).toBeTruthy();
    // The editing surface is not mounted until a project is chosen.
    expect(screen.queryByRole("button", { name: "编译预览" })).toBeNull();
  });

  it("offers the project file actions in the 项目 menu and no bundled comprehensive fixture", async () => {
    await renderEditor();
    await act(async () => {
      const trigger = [...document.querySelectorAll(".menu-trigger")].find((node) => node.textContent?.startsWith("项目"));
      if (!trigger) throw new Error("project menu trigger missing");
      fireEvent.click(trigger);
    });
    for (const label of ["新建项目…", "打开项目…", "另存为…"]) {
      expect(screen.getByRole("menuitem", { name: new RegExp(label) })).toBeTruthy();
    }
    // "Save as" already asks for a destination, so a separate export entry was
    // redundant and was removed.
    expect(screen.queryByRole("menuitem", { name: /导出项目包/ })).toBeNull();
    // The full acceptance fixture is no longer bundled with the application.
    expect(screen.queryByRole("menuitem", { name: /综合测试样例/ })).toBeNull();
    expect(existsSync(resolve(process.cwd(), "src/assets/comprehensive-boundary-test.dndproj"))).toBe(false);
  });

  it("no longer keeps import and export as toolbar buttons", async () => {
    await renderEditor();
    const toolbar = document.querySelector(".topbar-actions");
    expect(toolbar?.textContent).not.toContain("导出项目");
    expect(toolbar?.textContent).not.toContain("导入");
  });

  it("protects the initial 序 while allowing its automatic contents to be removed independently", async () => {
    await renderEditor();
    const prefaceEntry = document.querySelector('.chapter-entry[data-chapter-kind="frontMatter"]');
    expect(prefaceEntry).toBeTruthy();
    // The 序 is fixed first but shows no permanent badge or lock icon.
    expect(prefaceEntry!.getAttribute("data-chapter-locked")).toBeNull();
    expect(prefaceEntry!.querySelector(".chapter-flag")).toBeNull();
    expect(within(prefaceEntry as HTMLElement).queryByText("固定")).toBeNull();
    selectChapter(PREFACE);
    expect((screen.getByRole("button", { name: "删除当前章节" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "复制当前章节" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "上移当前章节" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "下移当前章节" }) as HTMLButtonElement).disabled).toBe(true);
    // The automatic contents block is locked inside the 序.
    expect(screen.getByText("自动生成")).toBeTruthy();
    fireEvent.click(screen.getByRole("group", { name: "编辑目录" }));
    const inspector = screen.getByRole("complementary", { name: "内容块属性" });
    expect((within(inspector).getByRole("button", { name: "上移" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(inspector).getByRole("button", { name: "复制" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(inspector).getByRole("button", { name: "删除" }));
    expect(screen.queryByRole("group", { name: "编辑目录" })).toBeNull();
    expect(document.querySelector('.chapter-entry[data-chapter-kind="frontMatter"]')).toBeTruthy();
    // The chooser no longer offers the 序 slot.
    const dialog = await openChapterCreator();
    expect(within(dialog).queryByRole("button", { name: /^起始部分/ })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /^序/ })).toBeNull();
    expect(within(dialog).getByRole("button", { name: /^正文章节/ })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: /^附录/ })).toBeTruthy();
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "取消" })); });
    expect(screen.queryByRole("dialog", { name: "选择章节类型" })).toBeNull();
  });

  it("keeps the 序 first and appendices last across creation, copying and moving", async () => {
    await renderEditor();
    await createChapterOfType("正文章节");
    await createChapterOfType("附录");
    await createChapterOfType("附录");
    expect(chapterKinds()).toEqual(["frontMatter", "chapter", "chapter", "chapter", "appendix", "appendix"]);
    const chapterButtons = [...document.querySelectorAll<HTMLButtonElement>(".chapter-button")];
    expect(chapterButtons.at(-1)!.textContent).toContain("未命名附录");
    // Appendix A touches the body chapters, so it cannot move above them.
    fireEvent.click(chapterButtons.at(-2)!);
    expect((screen.getByRole("button", { name: "上移当前章节" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "下移当前章节" }) as HTMLButtonElement).disabled).toBe(false);
    // The last body chapter cannot move below the appendices.
    fireEvent.click(chapterButtons.at(3)!);
    expect((screen.getByRole("button", { name: "下移当前章节" }) as HTMLButtonElement).disabled).toBe(true);
    // Copying a body chapter inserts it before the appendices.
    fireEvent.click(screen.getByRole("button", { name: "复制当前章节" }));
    expect(chapterKinds()).toEqual(["frontMatter", "chapter", "chapter", "chapter", "chapter", "appendix", "appendix"]);
    // The 序 is pinned to the top of the document.
    fireEvent.click(chapterButtons[0]);
    expect((screen.getByRole("button", { name: "下移当前章节" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "删除当前章节" }) as HTMLButtonElement).disabled).toBe(true);
    expect(chapterKinds()[0]).toBe("frontMatter");
  });

  it("edits an optional table caption and renders it in the paper preview", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    selectTable();
    fireEvent.change(screen.getByLabelText("表格表题"), { target: { value: "线索一览" } });
    expect(document.querySelector(".paper-table-caption")!.textContent).toBe("线索一览");
    // The caption is optional: clearing it removes the caption from the sheet.
    fireEvent.change(screen.getByLabelText("表题"), { target: { value: "" } });
    expect(document.querySelector(".paper-table-caption")).toBeNull();
    expect(document.querySelector(".paper-table")).toBeTruthy();
  });

  it("lets a table switch between one-column and full-width layout", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    selectTable();
    const width = screen.getByLabelText("表格宽度") as HTMLSelectElement;
    expect(width.value).toBe("column");
    fireEvent.change(width, { target: { value: "full" } });
    expect((screen.getByRole("group", { name: "编辑表格" }).querySelector(".table-span-control select") as HTMLSelectElement).value).toBe("full");
    expect(document.querySelector(".paper-table")?.classList.contains("paper-full")).toBe(true);
  });

  it("inserts 序 blocks before the automatic contents block", async () => {
    await renderEditor();
    const blockTypes = (): (string | undefined)[] => [...document.querySelectorAll(".block-editor .content-block")].map((element) => [...element.classList].find((name) => name.startsWith("block-")));
    expect(blockTypes().at(-1)).toBe("block-toc");
    const before = blockTypes().length;
    fireEvent.click(screen.getByRole("button", { name: "插入标题" }));
    expect(blockTypes()).toHaveLength(before + 1);
    expect(blockTypes().at(-1)).toBe("block-toc");
  });
});

describe("WYSIWYG templates and editing fields", () => {
  it("ships the four 序 level-one sections and a final contents block", async () => {
    await renderEditor();
    const levelOne = [...document.querySelectorAll<HTMLTextAreaElement>(".heading-input.level-1")].map((field) => field.value);
    expect(levelOne).toEqual(["概述", "开始", "世界观", "冒险背景"]);
    expect([...document.querySelectorAll<HTMLTextAreaElement>(".heading-input.level-3")].length).toBeGreaterThanOrEqual(4);
    const blocks = [...document.querySelectorAll(".block-editor .content-block")];
    expect([...blocks.at(-1)!.classList]).toContain("block-toc");
  });

  it("creates a body chapter template with 节/条/款 headings and mixed components", async () => {
    await renderEditor();
    await createChapterOfType("正文章节");
    expect((screen.getByLabelText("章节标题") as HTMLTextAreaElement).value).toBe("未命名章节");
    expect(headingValues()).toEqual(["场景概览", "进入场景", "第一印象", "现场线索", "继续推进", "下一步"]);
    expect([...document.querySelectorAll<HTMLElement>(".heading-level")].map((level) => level.textContent)).toEqual(["H2", "H3", "H4", "H4", "H2", "H3"]);
    expect(document.querySelector(".block-paragraph")).toBeTruthy();
    expect(document.querySelector(".block-callout")).toBeTruthy();
    expect(document.querySelector(".table-block")).toBeTruthy();
    expect(screen.getByRole("group", { name: "编辑图片" })).toBeTruthy();
  });

  it("creates a complete appendix template with a filled creature and magic-item table", async () => {
    await renderEditor();
    await createChapterOfType("附录");
    const stat = screen.getByRole("group", { name: "编辑生物资料块" });
    expect(within(stat).getAllByLabelText(/数值$/)).toHaveLength(6);
    expect(within(stat).getAllByRole("columnheader")).toHaveLength(6);
    expect(within(stat).getAllByLabelText("动作类别")).toHaveLength(4);
    expect(within(stat).getAllByLabelText("资料标签").length).toBeGreaterThanOrEqual(6);
    expect((screen.getByLabelText("表格表题") as HTMLTextAreaElement).value).toBe("附录物品速查");
    expect(document.querySelectorAll(".table-block tbody tr")).toHaveLength(3);
    expect(document.querySelectorAll(".table-block thead th")).toHaveLength(4);
  });

  it("auto-grows paragraph fields and folds them to a fixed scrollable height", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    const paragraph = document.querySelector(".block-paragraph") as HTMLElement;
    const field = paragraph.querySelector("textarea") as HTMLTextAreaElement;
    expect(field.closest(".auto-grow")).toBeTruthy();
    // Titles are textareas so long text wraps instead of being clipped.
    expect(screen.getByLabelText("章节标题").tagName).toBe("TEXTAREA");
    expect(document.querySelector(".heading-input")!.tagName).toBe("TEXTAREA");
    expect(document.querySelector(".callout-title-input")!.tagName).toBe("TEXTAREA");
    const fold = within(paragraph).getByRole("button", { name: "折叠内容" });
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(fold);
    expect(field.closest(".auto-grow")!.className).toContain("is-collapsed");
    expect(field.rows).toBe(3);
    const expand = within(paragraph).getByRole("button", { name: "展开内容" });
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(expand);
    expect(field.closest(".auto-grow")!.className).not.toContain("is-collapsed");
  });

  it("wraps long authored titles in the HTML preview without touching the PDF", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    const longTitle = "第一章：一段非常长的标题用于验证所见即所得换行与截断不会发生在右侧内容预览中";
    fireEvent.change(screen.getByLabelText("章节标题"), { target: { value: longTitle } });
    const heading = document.querySelector(".paper-chapter h2") as HTMLElement;
    expect(heading.textContent).toBe(longTitle);
    const styles = await import("node:fs").then((fs) => fs.readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8"));
    expect(styles).toContain("overflow-wrap: anywhere");
    expect(styles).toContain("word-break: break-word");
    expect(styles).toContain(".auto-grow.is-collapsed textarea");
  });

  it("builds a new project with the fixed 序 and one deletable template body chapter", async () => {
    // Browser mode creates the project in memory, so this path needs no native dialog.
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    render(<App />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /新建项目/ }));
    });
    expect(chapterKinds()).toEqual(["frontMatter", "chapter"]);
    expect((screen.getByLabelText("项目标题") as HTMLTextAreaElement).value).toBe("未命名模组");
    expect((screen.getByLabelText("项目副标题") as HTMLTextAreaElement).value).toBe("Untitled Module");
    expect((screen.getByLabelText("作者或制作组") as HTMLTextAreaElement).value).toBe("未署名");
    expect((screen.getByLabelText("版本号") as HTMLTextAreaElement).value).toBe("1.0");
    expect((screen.getByLabelText("章节标题") as HTMLTextAreaElement).value).toBe("序");
    selectChapter("未命名章节");
    expect((screen.getByRole("button", { name: "删除当前章节" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("blocks compilation and saving until the required 序 metadata is filled", async () => {
    await renderEditor();
    fireEvent.change(screen.getByLabelText("作者或制作组"), { target: { value: "" } });
    expect(screen.getByRole("alert").textContent).toContain("作者或制作组");
    compile();
    await screen.findByText(/作者或制作组不能为空/);
    expect(native.mock.calls.some(([command]) => command === "compile_latex")).toBe(false);
    await selectMenu("项目", "另存为…");
    expect(screen.getByRole("dialog", { name: /发现 1 个问题/ })).toBeTruthy();
    expect(document.querySelector(".app-notice")!.textContent).toContain("保存前请先在“序”中填写");
    expect(native.mock.calls.some(([command]) => command === "save_project_package")).toBe(false);
  });
});

describe("chapter protection and settings", () => {
  it("locks a chapter from its settings, makes the editor read-only and unlocks it again", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    expect((screen.getByLabelText("章节标题") as HTMLTextAreaElement).disabled).toBe(false);
    const dialog = await openChapterSettings();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "锁定章节" }));
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "完成" })); });
    expect(document.querySelector(".chapter-locked-note")).toBeTruthy();
    expect((screen.getByLabelText("章节标题") as HTMLTextAreaElement).closest("fieldset")!.disabled).toBe(true);
    expect((document.querySelector(".block-paragraph textarea") as HTMLTextAreaElement).closest("fieldset")!.disabled).toBe(true);
    expect((screen.getByRole("button", { name: "插入正文段落" }) as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector('.chapter-entry[data-chapter-locked="true"]')).toBeTruthy();
    expect(document.querySelector(".chapter-flag-locked")).toBeTruthy();
    // The chapter settings dialog stays available while the chapter is read-only.
    const reopened = await openChapterSettings();
    fireEvent.click(within(reopened).getByRole("checkbox", { name: "锁定章节" }));
    await act(async () => { fireEvent.click(within(reopened).getByRole("button", { name: "完成" })); });
    expect((screen.getByLabelText("章节标题") as HTMLTextAreaElement).closest("fieldset")!.disabled).toBe(false);
    expect(document.querySelector(".chapter-flag-locked")).toBeNull();
    expect(document.querySelector(".chapter-locked-note")).toBeNull();
  });

  it("disables block inspector actions and keyboard deletion while a chapter is locked", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    const dialog = await openChapterSettings();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "锁定章节" }));
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "完成" })); });
    expect(document.querySelector(".chapter-locked-note")).toBeTruthy();
    expect(document.querySelector('.chapter-entry[data-chapter-locked="true"]')).toBeTruthy();
    expect((screen.getByRole("button", { name: "插入列表块" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "文本列表格式：无序" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "文本列表格式：有序" }) as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector(".rich-toolbar-hint")?.textContent).toContain("当前章节已锁定");
    selectTable();
    const inspector = screen.getByRole("complementary", { name: "内容块属性" });
    expect(inspector.querySelector("fieldset.inspector-fieldset")!.hasAttribute("disabled")).toBe(true);
    fireEvent.keyDown(window, { key: "Delete" });
    expect(document.querySelector(".app-notice")?.textContent).toContain("已锁定");
    expect(document.querySelectorAll(".table-block")).toHaveLength(1);
  });

  it("allows removing the 序 after explicitly unlocking its deletion protection", async () => {
    await renderEditor();
    selectChapter(BODY_TWO);
    const dialog = await openChapterSettings();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "删除保护" }));
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "完成" })); });
    expect((screen.getByRole("button", { name: "删除当前章节" }) as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector(".chapter-entry .chapter-flag-protected")).toBeTruthy();
    expect(document.querySelector('[data-chapter-delete-protected="true"]')).toBeTruthy();
    selectChapter(PREFACE);
    expect((screen.getByRole("button", { name: "删除当前章节" }) as HTMLButtonElement).disabled).toBe(true);
    const prefaceEntry = document.querySelector('.chapter-entry[data-chapter-kind="frontMatter"]') as HTMLElement;
    expect(prefaceEntry.querySelector(".chapter-flag")).toBeNull();
    expect(within(prefaceEntry).queryByText("固定")).toBeNull();
    const prefaceDialog = await openChapterSettings();
    const protection = within(prefaceDialog).getByRole("checkbox", { name: "删除保护" }) as HTMLInputElement;
    expect(protection.checked).toBe(true);
    fireEvent.click(protection);
    fireEvent.click(within(prefaceDialog).getByRole("button", { name: "完成" }));
    fireEvent.click(screen.getByRole("button", { name: "删除当前章节" }));
    fireEvent.click(screen.getByRole("button", { name: "删除章节" }));
    expect(document.querySelector('.chapter-entry[data-chapter-kind="frontMatter"]')).toBeNull();
    expect(document.querySelector('.chapter-entry[data-chapter-kind="chapter"]')).toBeTruthy();
  });

  it("keeps global settings document-wide and chapter settings chapter-scoped", async () => {
    await renderEditor();
    const global = await openGlobalSettings();
    expect(within(global).getByLabelText("纸张")).toBeTruthy();
    expect(within(global).getByLabelText("主题")).toBeTruthy();
    expect(within(global).getByLabelText("正文语言")).toBeTruthy();
    expect(within(global).getByRole("checkbox", { name: /双栏正文/ })).toBeTruthy();
    expect(within(global).getByRole("checkbox", { name: /目录包含正文标题/ })).toBeTruthy();
    expect(within(global).queryByLabelText("封面图片")).toBeNull();
    expect(within(global).queryByLabelText("章节大图")).toBeNull();
    expect(within(global).queryByLabelText("锁定章节")).toBeNull();
    // Theme options use product display names.
    expect([...(within(global).getByLabelText("主题") as HTMLSelectElement).options].map((option) => option.textContent)).toEqual(["D&D5版中文版式", "official-5e"]);
    await act(async () => { fireEvent.click(within(global).getByRole("button", { name: "完成" })); });
    selectChapter(BODY_ONE);
    const chapterDialog = await openChapterSettings();
    expect(within(chapterDialog).getByRole("checkbox", { name: "锁定章节" })).toBeTruthy();
    expect(within(chapterDialog).getByRole("checkbox", { name: "删除保护" })).toBeTruthy();
    expect(within(chapterDialog).queryByLabelText("纸张")).toBeNull();
    expect(within(chapterDialog).queryByLabelText("主题")).toBeNull();
  });

  it("offers the chapter header image only for body chapters and keeps the cover in the 序", async () => {
    await renderEditor();
    expect(screen.getByLabelText("封面图片")).toBeTruthy();
    expect(screen.queryByLabelText("章节大图")).toBeNull();
    selectChapter(BODY_ONE);
    expect(screen.getByLabelText("章节大图")).toBeTruthy();
    expect(screen.queryByLabelText("封面图片")).toBeNull();
    // Appendices do not expose the body-chapter header field.
    await createChapterOfType("附录");
    expect(screen.queryByLabelText("章节大图")).toBeNull();
  });

  it("uploads and clears a cover image from the 序 cover field", async () => {
    await renderEditor();
    const input = document.querySelector(".metadata-cover input[type='file']") as HTMLInputElement;
    const file = new File([new Uint8Array([137, 80, 78, 71])], "cover.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByAltText("项目封面预览")).toBeTruthy());
    expect((screen.getByLabelText("封面图片") as HTMLSelectElement).value).not.toBe("");
    fireEvent.click(screen.getByRole("button", { name: /清除封面图片/ }));
    expect(screen.queryByAltText("项目封面预览")).toBeNull();
  });

  it("uses instructional placeholders instead of a pre-filled story in the 序 template", async () => {
    await renderEditor();
    const paragraphs = [...document.querySelectorAll<HTMLTextAreaElement>(".block-paragraph textarea")].map((field) => field.value);
    expect(paragraphs.length).toBeGreaterThanOrEqual(8);
    expect(paragraphs.every((text) => text.startsWith("这里填写"))).toBe(true);
    expect(paragraphs.join("")).not.toMatch(/守潮人|潮痕湾|风信子/);
  });
});

describe("compiled PDF preview and export", () => {
  it("renders a compiled PDF through a revocable Blob URL", async () => {
    const createObjectURL = vi.fn(() => "blob:pdf-preview");
    const revokeObjectURL = vi.fn();
    const originalCreate = Object.getOwnPropertyDescriptor(URL, "createObjectURL");
    const originalRevoke = Object.getOwnPropertyDescriptor(URL, "revokeObjectURL");
    Object.defineProperty(URL, "createObjectURL", { configurable: true, writable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, writable: true, value: revokeObjectURL });
    try {
      // A realistic large payload: a 22 MB module arrives as a very long data URL
      // that a WebView fails to load directly.
      native.mockResolvedValue({ ...pdf, pdfDataUrl: `data:application/pdf;base64,${"JVBERi0xLjQK".repeat(100000)}` });
      await renderEditor();
      compile();
      await screen.findByTitle("PDF 排版预览");
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      const iframe = screen.getByTitle("PDF 排版预览") as HTMLIFrameElement;
      expect(iframe.src).toBe("blob:pdf-preview");
      expect(iframe.src.startsWith("data:")).toBe(false);
      // The next compile replaces the preview URL and releases the old object URL.
      native.mockResolvedValue(pdf);
      compile();
      await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith("blob:pdf-preview"));
      await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(2));
    } finally {
      if (originalCreate) Object.defineProperty(URL, "createObjectURL", originalCreate);
      else Reflect.deleteProperty(URL, "createObjectURL");
      if (originalRevoke) Object.defineProperty(URL, "revokeObjectURL", originalRevoke);
      else Reflect.deleteProperty(URL, "revokeObjectURL");
    }
  });

  it("exports the compiled PDF from the 项目 menu through the native save dialog", async () => {
    native.mockImplementation((async (command: string) => {
      if (command === "compile_latex") return pdf;
      if (command === "save_project_package") return "C:/tmp/module.pdf";
      return null;
    }) as never);
    await renderEditor();
    compile();
    await screen.findByTitle("PDF 排版预览");
    await selectProjectMenuItem("导出 PDF…");
    await waitFor(() => expect(document.querySelector(".app-notice")?.textContent).toContain("已导出 PDF"));
    const save = native.mock.calls.find(([command]) => command === "save_project_package");
    expect(save?.[1]).toMatchObject({ defaultName: expect.stringMatching(/\.pdf$/) });
    expect((save?.[1] as { dataBase64: string }).dataBase64).toBe("JVBERg==");
  });

  it("compiles first when exporting a project that has not been compiled yet", async () => {
    native.mockImplementation((async (command: string) => {
      if (command === "compile_latex") return pdf;
      if (command === "save_project_package") return "C:/tmp/module.pdf";
      return null;
    }) as never);
    await renderEditor();
    await selectProjectMenuItem("导出 PDF…");
    await waitFor(() => expect(document.querySelector(".app-notice")?.textContent).toContain("已导出 PDF"));
    expect(native.mock.calls.some(([command]) => command === "compile_latex")).toBe(true);
  });

  it("recompiles before exporting when the project changed after the last compile", async () => {
    native.mockImplementation((async (command: string) => {
      if (command === "compile_latex") return pdf;
      if (command === "save_project_package") return "C:/tmp/module.pdf";
      return null;
    }) as never);
    await renderEditor();
    compile();
    await screen.findByTitle("PDF 排版预览");
    fireEvent.change(screen.getByLabelText("章节标题"), { target: { value: "导出前修改的标题" } });
    // Editing the document invalidates the preview; export compiles it again.
    expect(screen.queryByTitle("PDF 排版预览")).toBeNull();
    await selectProjectMenuItem("导出 PDF…");
    await waitFor(() => expect(document.querySelector(".app-notice")?.textContent).toContain("已导出 PDF"));
    expect(native.mock.calls.filter(([command]) => command === "compile_latex")).toHaveLength(2);
  });

  it("explains that a PDF must be compiled before exporting in browser mode", async () => {
    Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    native.mockReset();
    await renderEditor();
    await selectProjectMenuItem("导出 PDF…");
    await waitFor(() => expect(document.querySelector(".app-notice")?.textContent).toContain("导出 PDF 失败"));
    expect(native.mock.calls.some(([command]) => command === "compile_latex")).toBe(false);
    expect(native.mock.calls.some(([command]) => command === "save_project_package")).toBe(false);
  });
});

describe("rich text toolbar, heading levels and block indentation", () => {
  const toolbarButton = (name: string) => screen.getByRole("button", { name });
  async function selectFieldText(field: HTMLTextAreaElement, start: number, end: number): Promise<void> {
    await act(async () => {
      field.focus();
      field.setSelectionRange(start, end);
      fireEvent.select(field);
    });
  }
  async function applyToolbar(name: string): Promise<void> {
    await act(async () => { fireEvent.click(toolbarButton(name)); });
  }
  async function chooseToolbarOption(label: string, value: string): Promise<void> {
    await act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { value } }); });
  }
  const sourceOf = () => String((native.mock.calls.at(-1)?.[1] as { source?: string } | undefined)?.source ?? "");

  it("applies bold, colour and size to the selected paragraph text in preview and LaTeX", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    selectChapter(BODY_ONE);
    const paragraph = document.querySelector(".block-paragraph textarea") as HTMLTextAreaElement;
    const text = paragraph.value;
    await selectFieldText(paragraph, 0, 4);
    await applyToolbar("加粗");
    await chooseToolbarOption("文字颜色", "wine");
    await chooseToolbarOption("字号", "lg");
    const styled = [...document.querySelectorAll<HTMLElement>(".paper-columns p span")].find((span) => span.style.fontWeight === "700");
    expect(styled?.textContent).toBe(text.slice(0, 4));
    expect(styled?.getAttribute("style") ?? "").toContain("font-size: 1.18em");
    expect(styled?.getAttribute("style") ?? "").toMatch(/color:/);
    compile();
    await screen.findByTitle("PDF 排版预览");
    const source = sourceOf();
    expect(source).toContain(`\\textcolor{dndwine}{{\\fontsize{10pt}{12pt}\\selectfont \\textbf{${text.slice(0, 4)}}}}`);
  });

  it("requires declining SimHei installation and confirming the project substitute", async () => {
    native.mockRejectedValue("DND-MISSING-SIMHEI");
    await renderEditor();
    compile();
    await screen.findByRole("button", { name: "拒绝补装" });
    expect(screen.queryByText("确认用于当前项目")).toBeNull();
    fireEvent.click(screen.getByText("拒绝补装"));
    fireEvent.click(screen.getByText("取消"));
    expect(loadProject()?.settings.allowMissingSimHeiSubstitute).not.toBe(true);
    compile();
    fireEvent.click(await screen.findByText("拒绝补装"));
    fireEvent.click(screen.getByText("确认用于当前项目"));
    await waitFor(() => expect(loadProject()?.settings.allowMissingSimHeiSubstitute).toBe(true));
    native.mockResolvedValue(pdf);
    compile();
    await screen.findByTitle("PDF 排版预览");
    expect(sourceOf()).toContain("\\def\\DNDAllowNotoHeading{1}");
  });

  it("switches selected read-aloud text from inherited bold to persistent regular", async () => {
    async function selectVisibleText(field: HTMLElement, start: number, end: number) {
      await act(async () => {
        field.focus();
        const text = document.createTreeWalker(field, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        let offset = 0;
        for (let node = text.nextNode(); node; node = text.nextNode()) {
          const limit = offset + node.textContent!.length;
          if (start >= offset && start <= limit) range.setStart(node, start - offset);
          if (end <= limit) { range.setEnd(node, end - offset); break; }
          offset = limit;
        }
        window.getSelection()!.removeAllRanges();
        window.getSelection()!.addRange(range);
        fireEvent.mouseUp(field);
      });
    }
    native.mockResolvedValue(pdf);
    await renderEditor();
    selectChapter(BODY_ONE);
    const body = screen.getAllByRole("textbox", { name: "输入提示框内容……" })[0];
    const phrase = body.textContent!.slice(0, 4);
    await selectVisibleText(body, 0, 4);
    expect(toolbarButton("加粗").getAttribute("aria-pressed")).toBe("true");
    await applyToolbar("加粗");
    expect(toolbarButton("加粗").getAttribute("aria-pressed")).toBe("false");
    const regular = document.querySelector<HTMLElement>('.paper-callout .callout-text-flow span[style*="400"]');
    expect(regular?.textContent).toBe(phrase);
    compile();
    await screen.findByTitle("PDF 排版预览");
    expect(sourceOf()).toContain("\\textmd{" + phrase + "}");
    await waitFor(() => expect(JSON.stringify(loadProject())).toContain('"regular"'));
    cleanup();
    await renderEditor(true);
    selectChapter(BODY_ONE);
    const reopened = screen.getAllByRole("textbox", { name: "输入提示框内容……" })[0];
    await selectVisibleText(reopened, 0, 4);
    expect(toolbarButton("加粗").getAttribute("aria-pressed")).toBe("false");
    await selectVisibleText(reopened, 4, reopened.textContent!.length);
    expect(toolbarButton("加粗").getAttribute("aria-pressed")).toBe("true");
  });

  it("formats callout, list, table, stat-block and image-caption fields", async () => {
    await renderEditor();
    // Body chapter: callout title + inserted list item.
    selectChapter(BODY_ONE);
    const calloutTitle = document.querySelector(".callout-title-input") as HTMLTextAreaElement;
    await selectFieldText(calloutTitle, 0, 2);
    await applyToolbar("加粗");
    expect([...document.querySelectorAll<HTMLElement>(".paper-callout strong span")].some((span) => span.style.fontWeight === "700")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "插入列表块" }));
    const listItem = document.querySelector(".list-block-editor textarea") as HTMLTextAreaElement;
    await selectFieldText(listItem, 0, 2);
    await applyToolbar("斜体");
    expect([...document.querySelectorAll<HTMLElement>(".paper-columns ul li span")].some((span) => span.style.fontStyle === "italic")).toBe(true);
    // Appendix: stat name, table caption and table cell.
    await createChapterOfType("附录");
    const statName = document.querySelector(".stat-editor-title textarea") as HTMLTextAreaElement;
    await selectFieldText(statName, 0, 2);
    await applyToolbar("加粗");
    expect([...document.querySelectorAll<HTMLElement>(".paper-stat h4 span")].some((span) => span.style.fontWeight === "700")).toBe(true);
    const caption = document.querySelector(".table-caption-input") as HTMLTextAreaElement;
    await selectFieldText(caption, 0, 2);
    await applyToolbar("斜体");
    expect([...document.querySelectorAll<HTMLElement>(".paper-table-caption span")].some((span) => span.style.fontStyle === "italic")).toBe(true);
    const cell = document.querySelector(".table-block tbody td textarea") as HTMLTextAreaElement;
    await selectFieldText(cell, 0, 1);
    await applyToolbar("删除线");
    expect([...document.querySelectorAll<HTMLElement>(".paper-table td span")].some((span) => (span.style.textDecoration ?? "").includes("line-through"))).toBe(true);
    // Body template: image caption edited from the inspector.
    await createChapterOfType("正文章节");
    fireEvent.click(screen.getByRole("group", { name: "编辑图片" }));
    const imageCaption = screen.getByLabelText("图片说明") as HTMLTextAreaElement;
    await selectFieldText(imageCaption, 0, 2);
    await applyToolbar("下划线");
    expect([...document.querySelectorAll<HTMLElement>(".image-preview figcaption span")].some((span) => (span.style.textDecoration ?? "").includes("underline"))).toBe(true);
  });

  it("keeps a typing style after a collapsed-caret toolbar toggle", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    const paragraph = document.querySelector(".block-paragraph textarea") as HTMLTextAreaElement;
    await selectFieldText(paragraph, 0, 0);
    await applyToolbar("加粗");
    expect(screen.getByRole("button", { name: "加粗" }).getAttribute("aria-pressed")).toBe("true");
    await act(async () => { fireEvent.change(paragraph, { target: { value: `前缀${paragraph.value}` } }); });
    const bold = [...document.querySelectorAll<HTMLElement>(".paper-columns p span")].find((span) => span.style.fontWeight === "700");
    expect(bold?.textContent).toBe("前缀");
  });

  it("supports module-title and 款 heading levels", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    selectChapter(BODY_ONE);
    fireEvent.click(screen.getByRole("button", { name: "插入标题" }));
    const newHeading = [...document.querySelectorAll<HTMLElement>(".heading-level")].at(-1)!;
    expect(newHeading.textContent).toBe("H2");
    fireEvent.click([...screen.getAllByRole("group", { name: "编辑节标题" })].at(-1)!);
    const levelSelect = screen.getByLabelText("标题层级") as HTMLSelectElement;
    expect([...levelSelect.options].map((option) => option.textContent)).toEqual(["模组标题", "章标题", "节标题", "条标题", "款标题"]);
    const inspector = screen.getByRole("complementary", { name: "内容块属性" });
    expect(within(inspector).getByText(/层级含义：模组标题 \/ 章/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("标题层级"), { target: { value: "0" } });
    expect([...document.querySelectorAll<HTMLElement>(".heading-level")].at(-1)!.textContent).toBe("H0");
    expect(document.querySelector(".paper-level-0")).toBeTruthy();
    compile();
    await screen.findByTitle("PDF 排版预览");
    expect(sourceOf()).toContain("\\DNDModuleTitle{新标题}{}");
    fireEvent.click(screen.getByRole("button", { name: "内容预览" }));
    fireEvent.change(screen.getByLabelText("标题层级"), { target: { value: "4" } });
    expect([...document.querySelectorAll<HTMLElement>(".heading-level")].at(-1)!.textContent).toBe("H4");
    expect(document.querySelector(".paper-level-4")).toBeTruthy();
    compile();
    await screen.findByTitle("PDF 排版预览");
    expect(sourceOf()).toContain("\\DNDHeading{4}{新标题}{}");
  });

  it("configures the long heading underline and mirrors it in preview and LaTeX", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    selectChapter(BODY_ONE);
    fireEvent.click(screen.getAllByRole("group", { name: "编辑条标题" })[0]);
    const checkbox = screen.getByLabelText("长下划线") as HTMLInputElement;
    // M5-3: the checkbox, title and help text share one toggle row.
    const toggleRow = checkbox.closest("label")!;
    expect(toggleRow.className).toContain("inspector-toggle");
    expect(toggleRow.querySelector("strong")?.textContent).toBe("长下划线");
    expect(toggleRow.querySelector("small")?.textContent).toContain("该层级默认");
    // 条 headings default to the reference long golden underline.
    expect(checkbox.checked).toBe(true);
    expect((document.querySelector(".paper-level-3") as HTMLElement).style.borderBottom).toContain("solid");
    fireEvent.click(checkbox);
    expect((document.querySelector(".paper-level-3") as HTMLElement).style.borderBottom).toBe("");
    compile();
    await screen.findByTitle("PDF 排版预览");
    expect(sourceOf()).toContain("\\DNDHeadingStyled{3}{失踪的守灯人}{}{0pt}{0}{1.00}{dndgold}{solid}");
  });

  it.skip("sets a custom block indent and mirrors it in preview and LaTeX", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    selectChapter(BODY_ONE);
    fireEvent.click(screen.getAllByRole("group", { name: "编辑正文段落" })[0]);
    fireEvent.change(screen.getByLabelText("块缩进"), { target: { value: "custom" } });
    expect((screen.getByLabelText("缩进量") as HTMLInputElement).value).toBe("5");
    expect((document.querySelector(".paper-columns p") as HTMLElement).style.marginLeft).toBe("5mm");
    compile();
    await screen.findByTitle("PDF 排版预览");
    const source = sourceOf();
    expect(source).toContain("\\usepackage{changepage}");
    expect(source).toContain("\\begin{adjustwidth}{14.17pt}{0pt}");
  });

  it("migrates legacy body heading levels once while keeping 序 headings at the chapter level", async () => {
    storedStarter();
    await renderEditor(true);
    selectChapter(PREFACE);
    const prefaceLevels = [...document.querySelectorAll<HTMLElement>(".heading-level")].map((level) => level.textContent);
    expect(prefaceLevels.every((level) => level === "H1" || level === "H3")).toBe(true);
    selectChapter(BODY_ONE);
    expect([...document.querySelectorAll<HTMLElement>(".heading-level")].map((level) => level.textContent)).toEqual(["H2", "H3"]);
  });
});

describe("content-preview pagination and legacy heading robustness", () => {
  it("pages the content preview into measured sheets with page numbers while scrolling continuously", async () => {
    // jsdom performs no layout; give every measured block a fixed logical height
    // so the measured pagination path runs as it does in a browser.
    const offsetHeight = vi.spyOn(window.HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(240);
    try {
      await renderEditor();
      selectChapter(BODY_ONE);
      await waitFor(() => expect(document.querySelectorAll(".paper-page").length).toBeGreaterThan(1));
      const pages = [...document.querySelectorAll<HTMLElement>(".paper-page")];
      expect(pages.map((page) => page.dataset.pageNumber)).toEqual(pages.map((_page, index) => String(index + 1)));
      expect(pages[0].querySelector(".paper-page-number")?.textContent).toBe("1");
      // Sheets have the physical page height; the canvas scrolls continuously.
      expect(parseFloat(pages[0].style.minHeight)).toBeGreaterThan(800);
      expect(document.querySelectorAll(".paper-preview")).toHaveLength(1);
      expect((document.querySelector(".paper-preview") as HTMLElement).style.height).toBe("auto");
      expect((document.querySelector(".paper-frame") as HTMLElement).style.height).not.toBe("");
      // Content is rendered exactly once across the sheets, not duplicated.
      expect(document.querySelectorAll(".paper-callout").length).toBe(2);
      expect(document.querySelectorAll(".paper-table").length).toBe(1);
      expect(document.querySelectorAll(".paper-page-columns").length).toBeGreaterThan(0);
      expect(document.querySelector(".preview-note")!.textContent).toContain("分页为前端近似");
    } finally {
      offsetHeight.mockRestore();
    }
  });

  it("opens a legacy heading's inspector without crashing when the block only has headingLevel", async () => {
    storedStarter((project) => {
      // Source-positioned imports are the projects that stored only headingLevel.
      project.settings.layoutMode = "source-positioned";
      project.chapters[0].blocks = [
        { id: "legacy-heading", type: "heading", headingLevel: 3, text: "旧版标题" },
        { id: "legacy-paragraph", type: "paragraph", text: "旧版正文" },
      ] as unknown as Block[];
    });
    await renderEditor(true);
    selectChapter(BODY_ONE);
    // Sidebar headings navigate only; clicking the editor heading card opens the inspector.
    fireEvent.click(document.querySelector(".content-block.block-heading") as HTMLElement);
    const inspector = screen.getByRole("complementary", { name: "内容块属性" });
    expect((within(inspector).getByLabelText("标题层级") as HTMLSelectElement).value).toBe("3");
    // The heading is visible in the paper preview and the editor is still alive.
    const paperHeading = document.querySelector(".paper-heading") as HTMLElement;
    expect(paperHeading.textContent).toContain("旧版标题");
    expect(paperHeading.className).toContain("paper-level-3");
    expect((screen.getByLabelText("章节标题") as HTMLTextAreaElement).value).toBe(BODY_ONE);
  });

  it("renders a raw legacy heading without a level through the preview fallback", () => {
    const project = createBlankProject();
    const chapter = {
      id: "legacy-chapter",
      title: "旧版章节",
      blocks: [
        { id: "legacy-heading", type: "heading", headingLevel: 3, text: "无 level 标题" },
        { id: "legacy-paragraph", type: "paragraph", text: "正文" },
      ],
    } as unknown as Chapter;
    render(<PreviewDocument chapter={chapter} project={project} selectChapter={() => undefined} />);
    const heading = document.querySelector(".paper-heading") as HTMLElement;
    expect(heading.textContent).toContain("无 level 标题");
    // Missing levels fall back to the deepest supported heading instead of throwing.
    expect(heading.className).toContain("paper-level-4");
    expect(document.querySelector(".paper-page")).toBeTruthy();
  });
});

/** Read the serialized preview PagePlan that the plan panel exposes for tests/WP5. */
function previewPlan(): PagePlan {
  const raw = document.querySelector(".page-plan-json")?.textContent ?? "";
  return JSON.parse(raw) as PagePlan;
}

/** Persisted project model, including the editor's autosave. */
function storedProject(): Project {
  return JSON.parse(localStorage.getItem("dnd-module-studio-project-v1") ?? "{}") as Project;
}

/** Build a real measurement-cache JSON for the project currently in the editor. */
function measurementCacheForStoredProject(): string {
  const project = migrateHeadingLevelScheme(storedProject());
  const adapted = adaptProjectForLayout(project);
  const measurements = mockMeasureProject(project, adapted.template, { document: adapted.document, synthetic: adapted.synthetic });
  return JSON.stringify(createMeasurementCache(project, adapted.template, measurements));
}

describe("PagePlan preview UX", () => {
  it.skip("authors semantic layout hints and renders them through the shared PagePlan", async () => {
    const offsetHeight = vi.spyOn(window.HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(260);
    try {
      await renderEditor();
      selectChapter(BODY_ONE);
      fireEvent.click(screen.getAllByRole("group", { name: "编辑提示框" })[0]);
      // Hints are intent only: span / float / keep / breaks, never coordinates.
      fireEvent.change(screen.getByLabelText("栏宽"), { target: { value: "full" } });
      fireEvent.change(screen.getByLabelText("浮动位置"), { target: { value: "next-page" } });
      fireEvent.change(screen.getByLabelText("保持规则"), { target: { value: "together" } });
      fireEvent.change(screen.getByLabelText("段前分页"), { target: { value: "page" } });
      await waitFor(() => {
        const body = storedProject().chapters.find((chapter) => chapter.id && chapter.title === BODY_ONE);
        const callout = body?.blocks.find((block) => block.type === "callout" && block.span === "full");
        expect(callout).toMatchObject({ layoutHints: { span: "full", float: "next-page", keep: "together", breakBefore: "page" }, keepTogether: true });
      });
      const plan = previewPlan();
      expect(plan.schemaVersion).toBe(1);
      expect(plan.stats.pageCount).toBeGreaterThan(1);
      expect(plan.placements.length).toBeGreaterThan(0);
      expect(plan.diagnostics.some((diagnostic) => diagnostic.code === "explicit-page-break")).toBe(true);
      // The rendered sheets and the plan summary agree with the plan itself.
      expect(document.querySelectorAll(".paper-page")).toHaveLength(plan.stats.pageCount);
      expect(document.querySelector(".page-plan-strip")?.getAttribute("data-page-plan-pages")).toBe(String(plan.stats.pageCount));
      expect(document.querySelector(".page-plan-strip")?.getAttribute("data-page-plan-full-width")).toBe(String(plan.stats.fullWidthPlacements));
      expect(plan.stats.fullWidthPlacements).toBeGreaterThan(0);
      expect(document.querySelector(".paper-page[data-plan-full-width]")).toBeTruthy();
    } finally {
      offsetHeight.mockRestore();
    }
  });

  it("serializes the preview PagePlan artifact for WP5 and exposes a manual export", async () => {
    const offsetHeight = vi.spyOn(window.HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(240);
    try {
      await renderEditor();
      selectChapter(BODY_ONE);
      await waitFor(() => expect(document.querySelectorAll(".paper-page").length).toBeGreaterThan(1));
      expect(screen.getByRole("button", { name: "导出页面计划 JSON" })).toBeTruthy();
      const plan = previewPlan() as PagePlan & { meta?: { status?: string; source?: string } };
      expect(plan.meta?.status).toBe("UNVERIFIED");
      expect(plan.meta?.source).toBe("editor-preview-dom-measurement");
      // The artifact uses the WP1 PagePlan JSON format (page 1-based, frames in pages).
      expect(plan.schemaVersion).toBe(1);
      expect(Array.isArray(plan.pages)).toBe(true);
      expect(plan.stats.pageCount).toBe(plan.pages.length);
      const target = resolve(process.cwd(), "build/layout-engine/preview/page-plan.json");
      // Keep a real-browser artifact when one already exists (regenerated by the
      // UI verification run); a fresh checkout gets a jsdom-approximated one.
      if (!existsSync(target)) {
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, document.querySelector(".page-plan-json")?.textContent ?? "", "utf8");
      }
      expect(existsSync(target)).toBe(true);
    } finally {
      offsetHeight.mockRestore();
    }
  });

  it("places the automatic contents on its own plan page in the 序 preview", async () => {
    await renderEditor();
    await waitFor(() => expect(document.querySelector(".page-plan-json")).toBeTruthy());
    const plan = previewPlan();
    const tocPlacement = plan.placements.find((placement) => placement.kind === "toc");
    expect(tocPlacement).toBeTruthy();
    expect(tocPlacement!.page).toBeGreaterThan(1);
    expect(plan.diagnostics.some((diagnostic) => diagnostic.code === "explicit-page-break")).toBe(true);
    expect(document.querySelectorAll(".paper-page")).toHaveLength(plan.stats.pageCount);
  });
});

describe("M2-3 project page plan and backend integration", () => {
  it("builds a project-wide PagePlan with the WP1 adapter, synthetic headings and mock measurements", () => {
    const project = JSON.parse(JSON.stringify(starterProject)) as Project;
    const result = buildProjectPagePlan(project);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.measurementMode).toBe("mock");
    expect(result.value.plan.schemaVersion).toBe(1);
    expect(result.value.plan.stats.pageCount).toBeGreaterThan(0);
    // The project adapter reserves chapter headings and supplies measurements for them.
    expect(result.value.synthetic.some((entry) => entry.reason === "chapter-heading")).toBe(true);
    expect(result.value.plan.placements.some((placement) => placement.blockId.includes("::chapter-heading"))).toBe(true);
    // Real block ids still come from the project.
    expect(result.value.plan.placements.some((placement) => placement.blockId === "paragraph-1")).toBe(true);
  });

  it("slices the project plan into self-consistent chapter preview stats", () => {
    const project = JSON.parse(JSON.stringify(starterProject)) as Project;
    const result = buildProjectPagePlan(project);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const sectionIds = [...new Set(result.value.plan.placements.map((placement) => placement.sectionId))];
    expect(sectionIds.length).toBeGreaterThan(1);
    for (const sectionId of sectionIds) {
      const slice = sliceChapterPlan(result.value.plan, sectionId);
      if (!slice) continue;
      // Pages/frames/placements are renumbered to the slice scope.
      expect(slice.stats.pageCount).toBe(slice.pages.length);
      expect(slice.placements.every((placement) => placement.page >= 1 && placement.page <= slice.stats.pageCount)).toBe(true);
      // Project-level counters must not leak into a chapter slice (WP5 audit).
      const boundaryDiagnostics = slice.diagnostics.filter((diagnostic) => diagnostic.code === "explicit-page-break" || diagnostic.code === "chapter-start").length;
      expect(slice.stats.forcedPageBreaks).toBe(boundaryDiagnostics);
      expect(slice.stats.fullWidthPlacements).toBe(slice.placements.filter((placement) => slice.pages[placement.page - 1]?.[placement.frame]?.kind === "full").length);
      expect(slice.stats.usedHeightPt).toBeCloseTo(slice.placements.reduce((total, placement) => total + (placement.endYPt - placement.startYPt), 0), 1);
    }
  });

  it("reports the project page plan diagnostics on compile while the planned backend is gated", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    compile();
    await screen.findByTitle("PDF 排版预览");
    const log = document.querySelector(".compile-log pre")?.textContent ?? "";
    expect(log).toContain("页面计划（WP1 composer");
    expect(log).toContain("mock 估算");
    expect(log).toContain("UNVERIFIED");
    expect(log).toContain("计划控制章节/全宽，自然分页（structural）");
    expect(log).toContain("strict 页级未完全对齐");
    expect(log).toContain("逐字节一致");
    expect(log).toMatch(/页面计划：\d+ 页/);
    // The compiled project plan is consumed by the content preview slice and
    // exposed for verification tooling (WP5).
    fireEvent.click(screen.getByRole("button", { name: "内容预览" }));
    await waitFor(() => expect(document.querySelector(".page-plan-strip")?.getAttribute("data-plan-source")).toBe("document-plan"));
    expect(document.querySelector(".page-plan-title")?.textContent).toContain("编译同次");
    expect(document.querySelector(".page-plan-json")).toBeTruthy();
    const documentPlan = JSON.parse(document.querySelector(".document-plan-json")?.textContent ?? "{}") as PagePlan;
    expect(documentPlan.schemaVersion).toBe(1);
    expect(documentPlan.stats.pageCount).toBeGreaterThan(0);
    expect(documentPlan.placements.some((placement) => placement.blockId.includes("::chapter-heading"))).toBe(true);
  });

  it("falls back to the legacy renderer and shows FALLBACK when the planned PDF compile fails", async () => {
    native.mockRejectedValueOnce(new Error("planned compile failed")).mockResolvedValueOnce(pdf);
    await renderEditor();
    compile();
    await screen.findByTitle("PDF 排版预览");
    // First invoke: planned source. Second: legacy recompile after the failure.
    expect(native).toHaveBeenCalledTimes(2);
    const log = document.querySelector(".compile-log pre")?.textContent ?? "";
    expect(log).toContain("FALLBACK：页面计划编译失败");
    // The fallback clears the project plan claim, so the preview drops back to its
    // labelled DOM approximation instead of claiming the PDF used the plan.
    fireEvent.click(screen.getByRole("button", { name: "内容预览" }));
    await waitFor(() => expect(document.querySelector(".page-plan-strip")?.getAttribute("data-plan-source")).toBe("editor-dom-approximation"));
  });
});

describe("M3-3 auto-column density integration", () => {
  it("converts wasteful full-width stats and returns an adjusted project for rendering", () => {
    const result = buildProjectPagePlan(densityProject());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.convertedBlockIds).toContain("stat-density");
    expect(result.value.density?.pagesBefore).toBeGreaterThan(0);
    // The renderer-facing project copy carries the column span/hint.
    const stat = result.value.adjustedProject.chapters.flatMap((chapter) => chapter.blocks).find((block) => block.id === "stat-density") as StatBlock;
    expect(stat.span).toBe("column");
    expect(stat.layoutHints?.span).toBe("column");
    // The density plan places the stat inside a column frame and records the conversion.
    const placement = result.value.plan.placements.find((entry) => entry.blockId === "stat-density");
    expect(placement).toBeTruthy();
    expect(result.value.plan.pages[placement!.page - 1]?.[placement!.frame]?.kind).toBe("column");
    expect(result.value.plan.diagnostics.some((diagnostic) => diagnostic.code === "full-width-columnized" && diagnostic.blockId === "stat-density")).toBe(true);
  });

  it("keeps the base plan when auto-column density is disabled", () => {
    const result = buildProjectPagePlan(densityProject(), { autoColumnStats: false });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.convertedBlockIds).toEqual([]);
    expect(result.value.density).toBeUndefined();
    expect(result.value.adjustedProject.chapters.flatMap((chapter) => chapter.blocks).some((block) => block.type === "statBlock" && block.span === "full")).toBe(true);
  });

  it("compiles the density-adjusted project and logs converted ids/page counts", async () => {
    native.mockResolvedValue(pdf);
    localStorage.setItem("dnd-module-studio-project-v1", JSON.stringify(densityProject()));
    await renderEditor(true);
    selectChapter(/第一章/);
    compile();
    await screen.findByTitle("PDF 排版预览");
    const log = document.querySelector(".compile-log pre")?.textContent ?? "";
    expect(log).toContain("自动密度（auto-column stat");
    expect(log).toContain("stat-density");
    expect(log).toMatch(/页数 \d+→\d+/);
    expect(log).toContain("band-only 浪费");
    // The accepted M3 reference status and the plan-fixed limitation are visible.
    expect(log).toContain("M3 参考（真实项目 m3-density-structural");
    expect(log).toContain("PDF 55 页");
    expect(log).toContain("plan-fixed 不采用");
    // Content preview consumes the density plan: the converted stat renders in a
    // column frame even though the authored block was full-width.
    fireEvent.click(screen.getByRole("button", { name: "内容预览" }));
    await waitFor(() => expect(document.querySelector(".page-plan-strip")?.getAttribute("data-plan-source")).toBe("document-plan"));
    const statNode = document.querySelector(".paper-pages .paper-stat");
    expect(statNode).toBeTruthy();
    expect(statNode?.closest('[data-frame-kind="column"]')).toBeTruthy();
    expect(statNode?.closest('[data-frame-kind="full"]')).toBeNull();
  });
});

describe("M4-4 desktop measurement cache", () => {
  const bundledPackage = () => ({
    path: "C:/tmp/stormbay-m4.dndproj",
    name: "stormbay-embers.dndproj",
    dataBase64: readFileSync(resolve(process.cwd(), "src/assets/stormbay-embers.dndproj")).toString("base64"),
  });

  async function openBundledFromDisk(): Promise<void> {
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /打开项目/ }));
    });
    await waitFor(() => expect(screen.queryByRole("button", { name: /打开入门示例/ })).toBeNull(), { timeout: 5000 });
    await waitFor(() => expect(storedProject().chapters?.length ?? 0).toBeGreaterThan(0), { timeout: 5000 });
  }

  it("reads the project measurement cache, compiles from it and logs cache mode", async () => {
    let cacheFactory: () => string | null = () => null;
    native.mockImplementation((async (command: string) => {
      if (command === "open_project_package") return bundledPackage();
      if (command === "read_measurement_cache") return cacheFactory();
      if (command === "compile_latex") return pdf;
      return null;
    }) as never);
    render(<App />);
    await openBundledFromDisk();
    cacheFactory = () => measurementCacheForStoredProject();
    compile();
    await screen.findByTitle("PDF 排版预览");
    const read = native.mock.calls.find(([command]) => command === "read_measurement_cache");
    expect(read?.[1]).toMatchObject({ projectPath: "C:/tmp/stormbay-m4.dndproj" });
    const log = document.querySelector(".compile-log pre")?.textContent ?? "";
    expect(log).toContain("测量：真实 LaTeX measurement cache");
    expect(log).not.toContain("测量：mock 估算");
  });

  it("falls back to the mock measurement adapter when the project has no cache", async () => {
    native.mockImplementation((async (command: string) => {
      if (command === "open_project_package") return bundledPackage();
      if (command === "read_measurement_cache") return null;
      if (command === "compile_latex") return pdf;
      return null;
    }) as never);
    render(<App />);
    await openBundledFromDisk();
    compile();
    await screen.findByTitle("PDF 排版预览");
    const log = document.querySelector(".compile-log pre")?.textContent ?? "";
    expect(log).toContain("测量：mock 估算（UNVERIFIED）");
    expect(log).not.toContain("测量：真实 LaTeX measurement cache");
  });

  it("falls back to mock when reading the cache command fails", async () => {
    native.mockImplementation((async (command: string) => {
      if (command === "open_project_package") return bundledPackage();
      if (command === "read_measurement_cache") throw new Error("cache unreadable");
      if (command === "compile_latex") return pdf;
      return null;
    }) as never);
    render(<App />);
    await openBundledFromDisk();
    compile();
    await screen.findByTitle("PDF 排版预览");
    const log = document.querySelector(".compile-log pre")?.textContent ?? "";
    expect(log).toContain("测量：mock 估算（UNVERIFIED）");
  });
});

describe("M6-3 module title size, inline English and bold headings", () => {
  it("defaults to the reference two-line 20.05pt bold cover title", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    expect((screen.getByLabelText("模组标题中英文同行") as HTMLInputElement).checked).toBe(false);
    const title = document.querySelector(".paper-module-title");
    expect(title).toBeTruthy();
    expect(title!.textContent).toContain("风暴湾的余烬");
    expect(title!.querySelector(".paper-module-title-english")).toBeNull();
    expect(document.querySelector(".paper-subtitle")?.textContent).toBe("Stormbay Embers");
    compile();
    await screen.findByTitle("PDF 排版预览");
    const source = String((native.mock.calls.at(-1)?.[1] as { source?: string } | undefined)?.source ?? "");
    expect(source).toMatch(/\\fontsize\{20\.05pt\}\{24pt\}\\selectfont\\bfseries .+\\par\{\\dndenglish\\bfseries /);
    expect(source).not.toContain("\\hspace{0.35em}{\\dndenglish\\bfseries");
  });

  it("keeps the English subtitle on the title line when enabled", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    fireEvent.click(screen.getByLabelText("模组标题中英文同行"));
    await waitFor(() => expect(storedProject().settings.titleInlineEnglish).toBe(true));
    const title = document.querySelector(".paper-module-title");
    expect(title!.querySelector(".paper-module-title-english")?.textContent).toBe("Stormbay Embers");
    expect(document.querySelector(".paper-subtitle")).toBeNull();
    compile();
    await screen.findByTitle("PDF 排版预览");
    const source = String((native.mock.calls.at(-1)?.[1] as { source?: string } | undefined)?.source ?? "");
    expect(source).toContain("\\hspace{0.35em}{\\dndenglish\\bfseries Stormbay Embers}");
  });

});

describe("M6-3 settings defaults", () => {
  it("defaults titleInlineEnglish to false for new projects", () => {
    expect(createBlankProject().settings.titleInlineEnglish).toBe(false);
    expect(createStarterCopy().settings.titleInlineEnglish).toBe(false);
  });
});

describe("M6-6 native two-column App integration", () => {
  it("compiles two-column projects with native columnFlow and logs it", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    compile();
    await screen.findByTitle("PDF 排版预览");
    const source = String((native.mock.calls[0][1] as { source?: string } | undefined)?.source ?? "");
    expect(source).toContain("\\usepackage{stfloats}");
    expect(source).toContain("\\twocolumn[{");
    const log = document.querySelector(".compile-log pre")?.textContent ?? "";
    expect(log).toContain("栏流：原生双栏");
    expect(log).toContain("twocolumn + figure*/table*[t]");
  });

  it("keeps single-column projects on the historic multicols path", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    const dialog = await openGlobalSettings();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /双栏正文/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "完成" }));
    compile();
    await screen.findByTitle("PDF 排版预览");
    const source = String((native.mock.calls[0][1] as { source?: string } | undefined)?.source ?? "");
    expect(source).not.toContain("\\twocolumn[");
    expect(source).not.toContain("\\begin{figure*}");
    const log = document.querySelector(".compile-log pre")?.textContent ?? "";
    expect(log).toContain("栏流：multicols（单栏/旧路径）");
  });

  it("uses native column flow for the legacy fallback source", async () => {
    native.mockRejectedValueOnce(new Error("planned compile failed")).mockResolvedValueOnce(pdf);
    await renderEditor();
    compile();
    await screen.findByTitle("PDF 排版预览");
    expect(native).toHaveBeenCalledTimes(2);
    const fallbackSource = String((native.mock.calls[1][1] as { source?: string } | undefined)?.source ?? "");
    expect(fallbackSource).toContain("\\twocolumn[{");
    const log = document.querySelector(".compile-log pre")?.textContent ?? "";
    expect(log).toContain("FALLBACK：页面计划编译失败");
    expect(log).toContain("栏流：原生双栏");
  });
});

describe("M9-2 title author/version visibility and always-visible heading levels", () => {
  it("defaults showTitleAuthor/showTitleVersion to true", () => {
    expect(createBlankProject().settings.showTitleAuthor).toBe(true);
    expect(createBlankProject().settings.showTitleVersion).toBe(true);
    expect(createStarterCopy().settings.showTitleAuthor).toBe(true);
    expect(createStarterCopy().settings.showTitleVersion).toBe(true);
  });

  it("toggles the author and version lines in the preview and project settings", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    const authorToggle = screen.getByLabelText("显示作者") as HTMLInputElement;
    const versionToggle = screen.getByLabelText("显示版本") as HTMLInputElement;
    expect(authorToggle.checked).toBe(true);
    expect(versionToggle.checked).toBe(true);
    expect(document.querySelector(".paper-author")?.textContent).toContain("D&D Module Studio");
    expect(document.querySelector(".paper-version")?.textContent).toContain("1.0");
    fireEvent.click(authorToggle);
    await waitFor(() => expect(document.querySelector(".paper-author")).toBeNull());
    await waitFor(() => expect(storedProject().settings.showTitleAuthor).toBe(false));
    expect(document.querySelector(".paper-version")).not.toBeNull();
    fireEvent.click(versionToggle);
    await waitFor(() => expect(document.querySelector(".paper-version")).toBeNull());
    await waitFor(() => expect(storedProject().settings.showTitleVersion).toBe(false));
    // The LaTeX title block respects the same flags (theme renderer reads them).
    compile();
    await screen.findByTitle("PDF 排版预览");
    const source = String((native.mock.calls.at(-1)?.[1] as { source?: string } | undefined)?.source ?? "");
    expect(source).not.toContain("\\mdseries D\\&D Module Studio");
    expect(source).not.toContain("\\par\\scriptsize 1.0");
  });


  it("keeps a level badge on every heading card without hover", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    const headingBlocks = [...document.querySelectorAll<HTMLElement>(".content-block")].filter((block) => block.querySelector(".heading-input"));
    expect(headingBlocks.length).toBeGreaterThan(0);
    for (const block of headingBlocks) {
      const badge = block.querySelector(".heading-level");
      expect(badge).toBeTruthy();
      expect(badge!.textContent?.trim()).toMatch(/^H[0-4]$/);
    }
  });
});

describe("M9-4 italic formatting regression", () => {
  async function selectText(field: HTMLTextAreaElement, start: number, end: number): Promise<void> {
    await act(async () => {
      field.focus();
      field.setSelectionRange(start, end);
      fireEvent.select(field);
    });
  }
  async function clickToolbar(name: string): Promise<void> {
    await act(async () => { fireEvent.click(screen.getByRole("button", { name })); });
  }
  it("applies italic to a paragraph, persists it, survives reload and reaches LaTeX", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    selectChapter(BODY_ONE);
    const paragraph = document.querySelector(".block-paragraph textarea") as HTMLTextAreaElement;
    const text = paragraph.value;
    await selectText(paragraph, 0, 4);
    await clickToolbar("斜体");
    const previewSpan = [...document.querySelectorAll<HTMLElement>(".paper-columns p span")].find((span) => span.style.fontStyle === "italic");
    expect(previewSpan?.textContent).toBe(text.slice(0, 4));
    await waitFor(() => {
      const body = storedProject().chapters?.find((chapter) => chapter.title === BODY_ONE);
      expect(body?.blocks.some((block) => block.type === "paragraph" && block.rich?.text?.some((run) => run.marks?.includes("italic")))).toBe(true);
    });
    compile();
    await screen.findByTitle("PDF 排版预览");
    const source = String((native.mock.calls.at(-1)?.[1] as { source?: string } | undefined)?.source ?? "");
    expect(source).toContain(`\\textit{${text.slice(0, 4)}}`);
    // The plan-mode preview (after compile) keeps the same italic run.
    fireEvent.click(screen.getByRole("button", { name: "内容预览" }));
    await waitFor(() => expect([...document.querySelectorAll<HTMLElement>(".paper-plan-frame p span, .paper-columns p span")].some((span) => span.style.fontStyle === "italic")).toBe(true));
    // Reload from the persisted project: the italic run must survive save/reopen.
    cleanup();
    await renderEditor(true);
    selectChapter(BODY_ONE);
    const reloadedSpan = [...document.querySelectorAll<HTMLElement>(".paper-columns p span")].find((span) => span.style.fontStyle === "italic");
    expect(reloadedSpan?.textContent).toBe(text.slice(0, 4));
  });
});

describe("M9-4 block cards drag/drop and preview reveal", () => {
  const cards = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(".content-block")];
  const blockIds = (): string[] => cards().map((card) => card.dataset.blockId ?? "");
  const handle = (card: HTMLElement): HTMLElement => card.querySelector<HTMLElement>("[data-drag-handle]")!;
  const transfer = () => ({ setData: vi.fn(), getData: vi.fn(() => ""), effectAllowed: "", dropEffect: "" });

  it("reorders blocks by pointer drag from the handle, selects the moved block and supports undo", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    const before = blockIds();
    expect(before.length).toBeGreaterThan(3);
    const source = cards()[0];
    const target = cards()[3];
    const sourceId = source.dataset.blockId!;
    const targetId = target.dataset.blockId!;
    // Cards are not native drag sources; the grip handle starts a pointer drag.
    expect(source.getAttribute("draggable")).not.toBe("true");
    expect(handle(source).getAttribute("draggable")).toBeNull();
    Object.defineProperty(document, "elementFromPoint", { value: () => target, configurable: true });
    Object.defineProperty(target, "getBoundingClientRect", { value: () => ({ top: 0, height: 100, bottom: 100, left: 0, right: 100, width: 100, x: 0, y: 0, toJSON: () => ({}) }), configurable: true });
    fireEvent.pointerDown(handle(source), { pointerId: 1, isPrimary: true, button: 0, clientX: 10, clientY: 10 });
    await waitFor(() => expect(document.body.classList.contains("is-block-dragging")).toBe(true));
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 20, clientY: 20 });
    await waitFor(() => expect(target.className).toContain("drop-before"));
    fireEvent.pointerUp(window, { pointerId: 1 });
    await waitFor(() => expect(blockIds()).not.toEqual(before));
    const expected = before.filter((id) => id !== sourceId);
    expected.splice(expected.indexOf(targetId), 0, sourceId);
    expect(blockIds()).toEqual(expected);
    expect(cards().find((card) => card.dataset.blockId === sourceId)?.className).toContain("is-selected");
    expect(document.body.classList.contains("is-block-dragging")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    await waitFor(() => expect(blockIds()).toEqual(before));
  });

  it("keeps the generated contents block undraggable and locked chapters read-only", async () => {
    await renderEditor();
    const tocCard = document.querySelector<HTMLElement>(".content-block.block-toc");
    expect(tocCard).toBeTruthy();
    expect(tocCard!.getAttribute("draggable")).not.toBe("true");
    expect(handle(tocCard!).getAttribute("draggable")).toBeNull();
    expect(handle(tocCard!).getAttribute("aria-disabled")).toBe("true");
    const before = blockIds();
    const dataTransfer = transfer();
    fireEvent.dragStart(handle(cards()[0]), { dataTransfer });
    fireEvent.dragOver(tocCard!, { dataTransfer });
    fireEvent.drop(tocCard!, { dataTransfer });
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 20)); });
    expect(blockIds()).toEqual(before);
    selectChapter(BODY_ONE);
    const dialog = await openChapterSettings();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "锁定章节" }));
    await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "完成" })); });
    expect(cards().every((card) => card.getAttribute("draggable") !== "true")).toBe(true);
    expect(cards().every((card) => handle(card).getAttribute("draggable") === null)).toBe(true);
  });

  it("keeps textareas out of the drag source so text can be selected normally", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    const before = blockIds();
    const field = document.querySelector<HTMLTextAreaElement>(".block-paragraph textarea")!;
    expect(field.getAttribute("draggable")).toBeNull();
    expect(field.closest(".content-block")?.getAttribute("draggable")).not.toBe("true");
    const dataTransfer = transfer();
    fireEvent.dragStart(field, { dataTransfer });
    await act(async () => { await new Promise((resolve) => window.setTimeout(resolve, 20)); });
    expect(blockIds()).toEqual(before);
    expect(document.querySelector(".content-block.is-dragging")).toBeNull();
    expect(dataTransfer.setData).not.toHaveBeenCalled();
  });

  it("scrolls the matching preview node into view in DOM and plan preview", async () => {
    native.mockResolvedValue(pdf);
    const scroll = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Object.defineProperty(Element.prototype, "scrollIntoView", { value: scroll, configurable: true, writable: true });
    try {
      await renderEditor();
      selectChapter(BODY_ONE);
      const card = cards().find((entry) => entry.classList.contains("block-paragraph"))!;
      const blockId = card.dataset.blockId!;
      expect(document.querySelector(`.preview-pane [data-block-id="${blockId}"]`)).toBeTruthy();
      fireEvent.click(card);
      await waitFor(() => expect(scroll).toHaveBeenCalled());
      expect(scroll).toHaveBeenLastCalledWith({ block: "center", behavior: "smooth" });
      // Clicking the already-selected card still re-reveals it.
      scroll.mockClear();
      fireEvent.click(card);
      await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
      // The compiled plan slice keeps the same block ids.
      compile();
      await screen.findByTitle("PDF 排版预览");
      fireEvent.click(screen.getByRole("button", { name: "内容预览" }));
      // Recheck the paragraph selected above. The chapter heading can be
      // rendered in the full-width header outside the planned body frames.
      await waitFor(() => expect(document.querySelector(`.paper-plan-frame [data-block-id="${blockId}"]`)).toBeTruthy());
      scroll.mockClear();
      fireEvent.click(cards().find(entry => entry.dataset.blockId === blockId)!);
      await waitFor(() => expect(scroll).toHaveBeenCalledTimes(1));
    } finally {
      if (original) Object.defineProperty(Element.prototype, "scrollIntoView", { value: original, configurable: true, writable: true });
      else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
    }
  });
});

describe("M11-1 paragraph flow, lists and shortcuts", () => {
  it("renders Enter paragraphs, blank lines and in-block lists in preview and LaTeX", async () => {
    native.mockResolvedValue(pdf);
    await renderEditor();
    selectChapter(BODY_ONE);
    const field = document.querySelector(".block-paragraph textarea") as HTMLTextAreaElement;
    await act(async () => { fireEvent.change(field, { target: { value: "第一段\n\n第二段\n- 项目一\n- 项目二" } }); });
    await waitFor(() => expect(document.querySelectorAll(".paper-flow-body .paper-flow-paragraph").length).toBe(2));
    expect(document.querySelector(".paper-flow-body .paper-flow-blank")).toBeTruthy();
    expect(document.querySelectorAll(".paper-flow-body .paper-inline-list li").length).toBe(2);
    compile();
    await screen.findByTitle("PDF 排版预览");
    const source = String((native.mock.calls.at(-1)?.[1] as { source?: string } | undefined)?.source ?? "");
    expect(source).toContain("第一段\\par");
    expect(source).toContain("\\begin{itemize}");
    expect(source).toContain("\\item 项目一");
  });

  it("applies Ctrl+B/I/U and Ctrl+Shift+X to the selected text", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    const field = document.querySelector(".block-paragraph textarea") as HTMLTextAreaElement;
    const text = field.value;
    await act(async () => { field.focus(); field.setSelectionRange(0, 4); fireEvent.select(field); });
    await act(async () => { fireEvent.keyDown(field, { key: "b", ctrlKey: true }); });
    expect([...document.querySelectorAll<HTMLElement>(".paper-columns p span")].some((span) => span.style.fontWeight === "700" && span.textContent === text.slice(0, 4))).toBe(true);
    await act(async () => { field.focus(); field.setSelectionRange(0, 4); fireEvent.select(field); fireEvent.keyDown(field, { key: "i", ctrlKey: true }); });
    expect([...document.querySelectorAll<HTMLElement>(".paper-columns p span")].some((span) => span.style.fontStyle === "italic" && span.textContent === text.slice(0, 4))).toBe(true);
    await act(async () => { field.focus(); field.setSelectionRange(0, 4); fireEvent.select(field); fireEvent.keyDown(field, { key: "X", ctrlKey: true, shiftKey: true }); });
    expect([...document.querySelectorAll<HTMLElement>(".paper-columns p span")].some((span) => (span.style.textDecoration ?? "").includes("line-through"))).toBe(true);
  });

  it("keeps inserted list blocks separate from text list formatting", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    const field = document.querySelector(".block-paragraph textarea") as HTMLTextAreaElement;
    const original = field.value;
    const before = document.querySelectorAll(".list-block-editor").length;
    const insert = screen.getByRole("button", { name: "插入列表块" });
    const unordered = screen.getByRole("button", { name: "文本列表格式：无序" });
    const ordered = screen.getByRole("button", { name: "文本列表格式：有序" });
    expect(insert.title).toContain("结构化列表块");
    expect(unordered.title).toContain("当前文本字段");
    expect(unordered.hasAttribute("disabled")).toBe(true);
    expect(ordered.hasAttribute("disabled")).toBe(true);
    fireEvent.click(insert);
    expect(document.querySelectorAll(".list-block-editor")).toHaveLength(before + 1);
    expect(field.value).toBe(original);
    await act(async () => { field.focus(); field.setSelectionRange(0, 0); fireEvent.select(field); });
    expect(unordered.hasAttribute("disabled")).toBe(false);
    await act(async () => { fireEvent.click(unordered); });
    await waitFor(() => expect(document.querySelector(".paper-flow-body .paper-inline-list li")).toBeTruthy());
    expect(field.value.startsWith("- ")).toBe(true);
    expect(document.querySelectorAll(".list-block-editor")).toHaveLength(before + 1);
    await act(async () => { field.focus(); field.setSelectionRange(0, 0); fireEvent.select(field); fireEvent.click(ordered); });
    expect(field.value.startsWith("1. ")).toBe(true);
    expect(document.querySelectorAll(".list-block-editor")).toHaveLength(before + 1);
    await act(async () => { field.focus(); field.setSelectionRange(0, 0); fireEvent.select(field); fireEvent.click(ordered); });
    expect(field.value).toBe(original);
  });

  it("reorders blocks with a pointer drag from the handle", async () => {
    await renderEditor();
    selectChapter(BODY_ONE);
    const cards = [...document.querySelectorAll<HTMLElement>(".content-block")];
    const source = cards[0];
    const target = cards[3];
    const before = cards.map((card) => card.dataset.blockId);
    const sourceId = source.dataset.blockId!;
    const targetId = target.dataset.blockId!;
    Object.defineProperty(document, "elementFromPoint", { value: () => target, configurable: true });
    fireEvent.pointerDown(source.querySelector("[data-drag-handle]")!, { pointerId: 1, isPrimary: true, button: 0, clientX: 10, clientY: 10 });
    await waitFor(() => expect(document.body.classList.contains("is-block-dragging")).toBe(true));
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 20, clientY: 300 });
    await waitFor(() => expect(target.className).toContain("drop-before"));
    fireEvent.pointerUp(window, { pointerId: 1 });
    await waitFor(() => expect([...document.querySelectorAll<HTMLElement>(".content-block")].map((card) => card.dataset.blockId)).not.toEqual(before));
    const after = [...document.querySelectorAll<HTMLElement>(".content-block")].map((card) => card.dataset.blockId);
    const expected = before.filter((id) => id !== sourceId);
    expected.splice(expected.indexOf(targetId), 0, sourceId);
    expect(after).toEqual(expected);
    expect(document.body.classList.contains("is-block-dragging")).toBe(false);
    expect(document.querySelector(`.content-block[data-block-id="${sourceId}"]`)?.className).toContain("is-selected");
  });

  it("keeps exactly six fixed stat abilities in model, preview and LaTeX", () => {
    const block: StatBlock = { id: "stat-x", type: "statBlock", name: "测试生物", english: "Test", lines: [], actions: [], abilities: [{ label: "力量", value: "14" }], span: "column" };
    const abilities = statAbilities(block);
    expect(abilities).toHaveLength(6);
    expect(abilities.map((ability) => ability.label)).toEqual(["力量", "敏捷", "体质", "智力", "感知", "魅力"]);
    expect(abilities[0].value).toBe("14");
    const project = { ...createStarterCopy(), chapters: [{ ...createStarterCopy().chapters[0], blocks: [block] }] };
    expect(renderProject(project)).toContain("\\textbf{力量}");
    expect(renderProject(project)).toContain("\\textbf{魅力}");
  });
});
import { loadProject } from "../storage";
