import { ResizablePreview } from "./components/ResizablePreview";
import { ScaledPaper } from "./components/ScaledPaper";
import { ImagePreview } from "./components/ImagePreview";
import { useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ArrowDown, ArrowUp, Ban, BookOpen, Braces, Check, ChevronDown, ChevronRight, CircleAlert, Copy, Download, FilePlus2, Heading as HeadingIcon, List, Lock, Minus, Swords,
  FileImage, FileText, ImagePlus, Import, LayoutTemplate, MonitorDown, PanelLeftClose, PanelLeftOpen,
  GripVertical, Plus, Redo2, RefreshCw, RotateCcw, Save, Settings2, Table2, Trash2, Undo2, Upload, X,
} from "lucide-react";
import type { Block, CalloutBlock, CalloutMarker, Chapter, DividerBlock, DividerColor, DividerStyle, HeadingBlock, HeadingLevel, HeadingUnderline, ImageAsset, ImageBlock, InsertableChapterKind, LayoutDiagnostic, ListBlock, PagePlan, ParagraphBlock, Project, StatActionKind, StatFieldGroup, StatBlock, TableBlock, UnderlineStyle } from "./model";
import { applyImageLayoutPreset, canDeleteChapter, canMoveChapter, chapterKind, chapterKindLabels, chapterOpeningImageMaxHeightMm, chapterTocEntryTitle, createBlankProject, createChapterTemplate, createId, createImageBlock, createStarterCopy, dividerColors, dividerStyles, duplicateChapter, emptyTable, headingLevelLabels, headingUnderlineDefaults, headingUnderlineRuleGapPt, hasCustomHeadingUnderline, imageSpansColumns, inlineColors, insertChapterInKindOrder, layoutBackendOptions, migrateHeadingLevelScheme, moveChapter, normalizeChapters, pageDimensions, imageRenderSettings, pruneRichFields, resolveCalloutMarker, resolveDivider, resolveImageLayout, resolveLayoutBackend, resolveStatFieldGroup, richFlowIsSingleParagraph, richFlowLines, statAbilities, statAbilityLabels, starterProject, withSampleImageAsset } from "./model";
import { imageDataUrlSize } from "./layout/measurement";
import { clearProjectBackupAsync, downloadBlob, exportProject, importProject, importProjectData, loadProject, loadProjectAsync, loadProjectBackupAsync, projectNeedsMigration, saveProjectAsync } from "./storage";
import { isDesktop, openProjectFile, pdfDataUrlToBytes, safeFileName, saveFileAs } from "./desktop";
import stormbaySampleUrl from "./assets/stormbay-embers.dndproj?url";
import { MenuBar } from "./components/MenuBar";
import { WelcomeScreen } from "./components/WelcomeScreen";
import { ChapterCreator } from "./components/ChapterCreator";
import { AutoGrowTextarea } from "./components/AutoGrowTextarea";
import { InlineRuns, RichTextFlow, blockIndentStyle } from "./components/InlineRuns";
import { RichTextField } from "./components/RichTextField";
import { CreatureEditor } from "./components/CreatureEditor";
import { convertCreature, newCreature } from "./creatureSheet";
import { RichTextToolbar } from "./components/RichTextToolbar";
import { RichTextToolbarProvider } from "./components/RichTextContext";
import { FrontMatterMetadata } from "./components/FrontMatterMetadata";
import { ChapterSettingsPanel } from "./components/ChapterSettingsPanel";
import { ImageAssetField } from "./components/ImageAssetField";
import { LayoutDiagnostics, PagePlanSummary, PaginatedPaper, usePaperPlan } from "./components/PaperPagination";
import type { PaperFlowItem } from "./components/PaperPagination";
import { buildProjectPagePlan, documentPlanPreviewMeta, planSummaryLines, sliceChapterPlan } from "./components/projectPagePlan";
import { visiblePlanDiagnostics } from "./components/planDiagnostics";
import { syntheticBlockId } from "./layout/projectAdapter";
import { safeHeadingLevel, safeHeadingLevelLabel, safeHeadingUnderline } from "./components/headingSafety";
import type { MenuDefinition } from "./components/MenuBar";
import { buildLatexSourceArchive } from "./exporters";
import { renderProject } from "./renderer";
import type { RenderOptions } from "./renderer";
import { projectTheme, themeDefinitions } from "./themes";
import { missingRequiredProjectFields, requiredProjectFieldLabels, validateProject } from "./validation";
import type { RequiredProjectField } from "./validation";
import { IconButton } from "./components/IconButton";
import { unverifiedBundledRuntime, type InstallerAssistantState, type RuntimeId, type RuntimeOption } from "./runtime-contract";

import brandIcon from "../src-tauri/icons/app-icon.svg";

type CompileStatus = "idle" | "working" | "ready" | "error";

interface CompileResult {
  overflow?: { horizontal: number; vertical: number } | null;
  pdfDataUrl: string;
  log: string;
}

type LatexTool = { available: boolean; path?: string; version?: string; error?: string; message?: string; status?: string; exitCode?: number };
type LatexEnvironment = { xelatex: LatexTool; latexmk: LatexTool; platform?: string; runtimeId?: RuntimeId };
type LatexToolResult = boolean | { available?: boolean; path?: string; version?: string; error?: string; message?: string; status?: string; exitCode?: number };
type LatexEnvironmentResult = {
  xelatex?: LatexToolResult;
  latexmk?: LatexToolResult;
  platform?: string;
  runtimeId?: RuntimeId;
  ready?: boolean;
  installHint?: string;
  runtimeOptions?: RuntimeOption[];
  pdfCompile?: InstallerAssistantState["pdfCompile"];
  webview2?: InstallerAssistantState["webview2"];
};

type EnvironmentCheckState = "idle" | "checking" | "ready" | "missing" | "unsupported" | "error";
type RuntimeCatalogEntry = { runtimeId: RuntimeId; method?: "official-texlive" | "verified-archive"; artifactUrl?: string | null; available: boolean; reason?: string };
type RuntimeInstallProgress = { runtimeId: RuntimeId; stage: string; downloadedBytes: number };
type ExtendedJobStage = "idle" | "starting" | "downloading" | "installing" | "testing" | "ready" | "failed";
type ExtendedJobStatus = { stage: ExtendedJobStage; detail: string };
const extendedJobActive = (stage: ExtendedJobStage): boolean => ["starting", "downloading", "installing", "testing"].includes(stage);

function validExtendedJobStatus(value: unknown): value is ExtendedJobStatus {
  if (!value || typeof value !== "object") return false;
  const status = value as Partial<ExtendedJobStatus>;
  return typeof status.detail === "string" && ["idle", "starting", "downloading", "installing", "testing", "ready", "failed"].includes(status.stage ?? "");
}

function isRuntimeId(value: unknown): value is RuntimeId {
  return value === "system-tex" || value === "bundled-minimal-texlive-2025" || value === "bundled-extended-texlive-2025";
}

const TEX_LIVE_WINDOWS_URL = "https://www.tug.org/texlive/windows.html";
const MIKTEX_DOWNLOAD_URL = "https://miktex.org/download";

/**
 * M2-3 integration: compile/export through the project PagePlan.
 *
 * The planned LaTeX backend renders the shared plan in `structural` page-break
 * mode: the plan controls chapter boundaries, full-width bands and explicit page
 * breaks, while ordinary columns flow naturally inside LaTeX. Strict block/page
 * alignment is the remaining M2 limitation (logged on every compile). A plan or
 * compile failure falls back to the legacy flow renderer and is reported.
 */
const PLANNED_COMPILE_ENABLED = true;

/**
 * M3-3: planned page-break strategy. M3 accepts `structural` (legacy flow) with
 * the auto-column density pass below. `plan-fixed` is implemented by the backend
 * but not adopted (21 Overfull, plan != PDF), so it stays out of the App path.
 */
const PLANNED_PAGE_BREAKS = "structural" as const;

/**
 * Accepted M3 reference status, appended to the compile log so users can tell the
 * App integration from the verified reference build. The App itself composes its
 * plan from mock measurements, so its own page/conversion numbers are logged
 * separately above this reference line.
 */
const M3_REFERENCE_NOTE = "M3 参考（真实项目 m3-density-structural，Lead 验收）：density 17 个 stat→column，PDF 55 页 / 0 blank / 0 overfull（目标 ≤58 已满足）；plan 53 页仅表示内容/顺序意图，PDF 与 plan 页号不 1:1；plan-fixed 不采用（21 Overfull、plan≠PDF，limitation）；structural = legacy flow 自然分页。";

/**
 * Apply the model migrations that the editor expects before a project is edited.
 *
 * Imported/loaded projects are not rewritten on disk by this call; the migration
 * marker travels with the project when the editor autosaves it.
 *
 * @param project Project loaded from a file, the autosave or the bundled example.
 * @returns The project with the current heading-level scheme.
 */
function prepareProject(project: Project): Project {
  const migrated = migrateHeadingLevelScheme(project);
  return { ...migrated, chapters: normalizeChapters(migrated.chapters, migrated.settings) };
}

interface HeadingTreeItem {
  heading: HeadingBlock;
  level: number;
  children: HeadingTreeItem[];
}

/** Build the heading hierarchy for the sidebar (章 is the parent, not a block). */
function buildHeadingTree(headings: readonly HeadingBlock[]): HeadingTreeItem[] {
  const roots: HeadingTreeItem[] = [];
  const stack: HeadingTreeItem[] = [];
  for (const heading of headings) {
    const level = safeHeadingLevel(heading.level);
    const item: HeadingTreeItem = { heading, level, children: [] };
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    if (stack.length) stack[stack.length - 1].children.push(item);
    else roots.push(item);
    stack.push(item);
  }
  return roots;
}

function validationTarget(project: Project, error: string): { chapterId: string; blockId?: string } | null {
  const block = project.chapters.flatMap((chapter) => chapter.blocks).find((candidate) => error.includes(candidate.id) || (candidate.type === "statBlock" && candidate.name && error.includes(candidate.name)) || (candidate.type === "table" && candidate.caption && error.includes(candidate.caption)));
  if (block) {
    const chapter = project.chapters.find((candidate) => candidate.blocks.some((item) => item.id === block.id));
    return chapter ? { chapterId: chapter.id, blockId: block.id } : null;
  }
  const chapter = project.chapters.find((candidate) => error.includes(candidate.title) || error.includes(candidate.id));
  return chapter ? { chapterId: chapter.id } : null;
}

function HeadingTreeView({ items, expanded, toggle, activeId, onSelect }: {
  items: readonly HeadingTreeItem[];
  expanded: ReadonlySet<string>;
  toggle: (id: string) => void;
  activeId: string | null;
  onSelect: (heading: HeadingBlock) => void;
}) {
  return <div className="heading-tree">{items.map((item) => {
    const hasChildren = item.children.length > 0;
    const isOpen = expanded.has(item.heading.id);
    const padding = 4 + Math.max(0, item.level - 2) * 11;
    return <div className="heading-tree-node" key={item.heading.id}>
      <div className="heading-tree-row" style={{ paddingLeft: padding }}>
        {hasChildren ? <button type="button" className="heading-tree-toggle" aria-label={isOpen ? "收起下级标题" : "展开下级标题"} aria-expanded={isOpen} onClick={(event) => { event.stopPropagation(); toggle(item.heading.id); }}>{isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</button> : <span className="heading-tree-spacer" />}
        <button type="button" className={`heading-tree-label ${item.heading.id === activeId ? "is-active" : ""}`} aria-current={item.heading.id === activeId ? "true" : undefined} onClick={() => onSelect(item.heading)}>{item.heading.text}</button>
      </div>
      {hasChildren && isOpen && <HeadingTreeView items={item.children} expanded={expanded} toggle={toggle} activeId={activeId} onSelect={onSelect} />}
    </div>;
  })}</div>;
}

export default function App() {
  const [project, setProjectState] = useState<Project>(() => prepareProject(loadProject() ?? starterProject));
  const projectRevision = useRef(0);
  const savedRevision = useRef(0);
  const queuedRevision = useRef(0);
  const latestProject = useRef(project);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const compileInFlight = useRef(false);
  const skipNextBackup = useRef(false);
  const clearBackupAfterSave = useRef(false);
  const [history, setHistory] = useState<{ past: Project[]; future: Project[] }>({ past: [], future: [] });
  const [chapterId, setChapterId] = useState(project.chapters[0]?.id ?? "");
  const [expandedChapters, setExpandedChapters] = useState<Set<string>>(() => new Set(project.chapters[0] ? [project.chapters[0].id] : []));
  const [expandedHeadings, setExpandedHeadings] = useState<Set<string>>(() => new Set());
  const [selectedBlockId, setSelectedBlockState] = useState<string | null>(null);
  const [draggedBlockId, setDraggedBlockId] = useState<string | null>(null);
  const [blockDropTarget, setBlockDropTarget] = useState<{ id: string; after: boolean } | null>(null);
  const [pointerDragActive, setPointerDragActive] = useState(false);
  const pointerDragSession = useRef<{ sourceId: string; pointerId: number; startX: number; startY: number; active: boolean; overId: string | null; after: boolean } | null>(null);
  const pointerDragCleanup = useRef<(() => void) | null>(null);
  const previewRevealTick = useRef(0);
  const [previewReveal, setPreviewReveal] = useState<{ blockId: string; tick: number; editing?: boolean } | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorPinned, setInspectorPinned] = useState(false);
  function setSelectedBlockId(id: string | null): void {
    setSelectedBlockState(id);
    if (id) setInspectorOpen(true);
    else if (!inspectorPinned) setInspectorOpen(false);
  }

  /** Select a block card and ask the preview to scroll that block into view. */
  function revealBlockInPreview(id: string): void {
    setSelectedBlockId(id);
    previewRevealTick.current += 1;
    setPreviewReveal({ blockId: id, tick: previewRevealTick.current });
  }

  // Switching chapters resets the outline: only the new chapter stays open and
  // its deeper heading levels return to the initial folded state.
  useEffect(() => {
    setExpandedChapters(new Set([chapterId]));
    setExpandedHeadings(new Set());
  }, [chapterId]);

  useEffect(() => setValidationIssues([]), [project.id]);

  /** Navigate to a chapter opening without opening the inspector. */
  function navigateToChapter(id: string): void {
    setChapterId(id);
    setSelectedBlockState(null);
    if (!inspectorPinned) setInspectorOpen(false);
    setExpandedChapters((current) => new Set(current).add(id));
    window.requestAnimationFrame(() => {
      const editor = document.querySelector<HTMLElement>(".editor-pane");
      if (typeof editor?.scrollTo === "function") editor.scrollTo({ top: 0 });
      const pane = document.querySelector<HTMLElement>(".preview-pane .preview-document");
      if (typeof pane?.scrollTo === "function") pane.scrollTo({ top: 0 });
    });
  }

  /** Navigate to a heading in the editor and content preview without opening properties. */
  function navigateToHeading(targetChapterId: string, headingId: string): void {
    setChapterId(targetChapterId);
    setSelectedBlockState(headingId);
    if (!inspectorPinned) setInspectorOpen(false);
    setExpandedChapters((current) => new Set(current).add(targetChapterId));
    previewRevealTick.current += 1;
    setPreviewReveal({ blockId: headingId, tick: previewRevealTick.current });
    window.requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>(`.editor-pane [data-block-id="${headingId}"]`);
      target?.scrollIntoView({ block: "center" });
    });
  }
  function navigateToValidationBlock(targetChapterId: string, blockId: string): void {
    setChapterId(targetChapterId);
    setSelectedBlockId(blockId);
    setExpandedChapters((current) => new Set(current).add(targetChapterId));
    window.requestAnimationFrame(() => document.querySelector<HTMLElement>(`.editor-pane [data-block-id="${blockId}"]`)?.scrollIntoView({ block: "center" }));
  }
  const [compileStatus, setCompileStatus] = useState<CompileStatus>("idle");
  const [latexSource, setLatexSource] = useState("");
  const [pdfDataUrl, setPdfDataUrl] = useState("");
  const [pdfPreviewUrl, setPdfPreviewUrl] = useState("");
  const [exportingPdf, setExportingPdf] = useState(false);
  const [exportingSource, setExportingSource] = useState(false);
  const [compileLog, setCompileLog] = useState("");
  // M2-3: the project-wide PagePlan generated for the last compile. The content
  // preview consumes a chapter slice of this same plan until the project changes.
  const [documentPlan, setDocumentPlan] = useState<PagePlan | null>(null);
  // M3-3: adjusted project that produced the compiled plan (density converts some
  // full-width stats to column flow); the preview renders block nodes from this
  // copy so it matches the PDF content view.
  const [documentPlanProject, setDocumentPlanProject] = useState<Project | null>(null);
  const [documentPlanDiagnostics, setDocumentPlanDiagnostics] = useState<readonly LayoutDiagnostic[]>([]);
  // Any document edit invalidates the compiled plan; the preview falls back to its
  // DOM approximation until the next compile regenerates a matching plan.
  useEffect(() => {
    setDocumentPlan(null);
    setDocumentPlanProject(null);
    setDocumentPlanDiagnostics([]);
  }, [project.updatedAt]);

  const [showPreview, setShowPreview] = useState(true);
  const [showLatex, setShowLatex] = useState(false);
  // Clicking a block card scrolls the matching preview block into view. The
  // `data-block-id` node exists in both the DOM approximation and the plan slice.
  useEffect(() => {
    if (!previewReveal || !showPreview) return;
    const frame = window.requestAnimationFrame(() => {
      const pane = document.querySelector(".preview-pane");
      const target = [...(pane?.querySelectorAll<HTMLElement>(".paper-pages [data-block-id]") ?? [])].find((node) => node.dataset.blockId === previewReveal.blockId);
      if (typeof target?.scrollIntoView === "function") {
        target.scrollIntoView(previewReveal.editing ? { block: "nearest", behavior: "instant" } : { block: "center", behavior: "smooth" });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [previewReveal, showPreview, pdfPreviewUrl, documentPlan]);

  // Pointer/mouse block drag. WebView2 can consume the native HTML5 drag before
  // the page receives it, so the pointer path is the primary implementation and
  // its window listeners are installed synchronously in `beginPointerDrag`:
  // React effects run after the event, and a quick click-drag could otherwise
  // lose the first pointermove (or the pointerup entirely).
  useEffect(() => () => pointerDragCleanup.current?.(), []);
  const [showGlobalSettings, setShowGlobalSettings] = useState(false);
  const [showChapterSettings, setShowChapterSettings] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [importing, setImporting] = useState(false);
  const [savedLocally, setSavedLocally] = useState(true);
  const [saving, setSaving] = useState(false);
  const [autosaveReady, setAutosaveReady] = useState(false);
  const [autosaveError, setAutosaveError] = useState("");
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
  const [notice, setNotice] = useState("");
  const [missingHeadingFont, setMissingHeadingFont] = useState<"install" | "substitute" | null>(null);
  const [showValidation, setShowValidation] = useState(false);
  const [validationIssues, setValidationIssues] = useState<string[]>([]);
  const [showEnvironment, setShowEnvironment] = useState(false);
  const [showEnvironmentGuide, setShowEnvironmentGuide] = useState(false);
  const [environmentState, setEnvironmentState] = useState<EnvironmentCheckState>("idle");
  const [latexEnvironment, setLatexEnvironment] = useState<LatexEnvironment | null>(null);
  const [environmentError, setEnvironmentError] = useState("");
  const [environmentInstallHint, setEnvironmentInstallHint] = useState("");
  const [selectedRuntimeId, setSelectedRuntimeId] = useState<RuntimeId>(() => {
    const value = localStorage.getItem("dnd-module-studio-runtime-id");
    return value === "bundled-minimal-texlive-2025" || value === "bundled-extended-texlive-2025" ? value : "system-tex";
  });
  const [runtimeCatalog, setRuntimeCatalog] = useState<RuntimeCatalogEntry[]>([]);
  const [runtimeInstallProgress, setRuntimeInstallProgress] = useState<RuntimeInstallProgress | null>(null);
  const [runtimeInstallError, setRuntimeInstallError] = useState("");
  const [runtimeInstalling, setRuntimeInstalling] = useState(false);
  const runtimeInstallingRef = useRef(false);
  const [extendedJob, setExtendedJob] = useState<ExtendedJobStatus>({ stage: "idle", detail: "" });
  const extendedStageRef = useRef<ExtendedJobStage>("idle");
  const [extendedPromptDismissed, setExtendedPromptDismissed] = useState(false);
  const extendedStartRef = useRef(false);
  const extendedJobRequestRef = useRef(0);
  const selectedRuntimeRef = useRef(selectedRuntimeId);
  const environmentCheckRef = useRef(0);
  const [chapterToDelete, setChapterToDelete] = useState<Chapter | null>(null);
  const [chapterCreatorOpen, setChapterCreatorOpen] = useState(false);
  const [recoveryProject, setRecoveryProject] = useState<Project | null>(null);
  // The editor never opens a project on launch: the user picks one from the
  // welcome screen so an old draft cannot be edited by accident. The locally
  // autosaved document is offered as an explicit choice instead of being opened
  // automatically.
  const [showWelcome, setShowWelcome] = useState(true);
  const [lastLocalProject, setLastLocalProject] = useState<Project | null>(null);
  useEffect(() => {
    let active = true;
    void Promise.all([loadProjectAsync(), loadProjectBackupAsync()]).then(([local, backup]) => {
      if (!active) return;
      setLastLocalProject(local ? prepareProject(local) : null);
      setRecoveryProject(backup ? prepareProject(backup) : null);
    }).finally(() => { if (active) setAutosaveReady(true); });
    return () => { active = false; };
  }, []);
  // Path of the project package this document is bound to, once the user has
  // chosen one. `null` means "not written to disk yet", so Save behaves as
  // Save As.
  const [projectPath, setProjectPath] = useState<string | null>(null);
  // M4-4: desktop measurement-cache sidecar text for the bound project file.
  const [measurementCache, setMeasurementCache] = useState<string | null>(null);
  const [savingToDisk, setSavingToDisk] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageInput = useRef<HTMLInputElement>(null);

  function setProject(next: Project): void {
    setMissingHeadingFont(null);
    projectRevision.current += 1;
    latestProject.current = next;
    setSavedLocally(false);
    setProjectState(next);
    setPdfDataUrl("");
    setLatexSource("");
    setCompileLog("");
    setCompileStatus("idle");
    setNotice("");
  }

  function canProbeDesktopEnvironment(): boolean {
    const internals = (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    return Boolean(internals && typeof internals === "object" && Reflect.ownKeys(internals).length > 0);
  }

  function normalizeLatexTool(value: LatexToolResult | undefined): LatexTool {
    if (typeof value === "boolean") return { available: value };
    return { available: Boolean(value?.available), path: value?.path, version: value?.version, error: value?.error, message: value?.message, status: value?.status, exitCode: value?.exitCode };
  }

  async function checkEnvironment(openWhenMissing = false, runtimeOverride: RuntimeId = selectedRuntimeId): Promise<void> {
    const checkId = ++environmentCheckRef.current;
    setEnvironmentError("");
    setEnvironmentInstallHint("");
    if (!("__TAURI_INTERNALS__" in window)) {
      setLatexEnvironment(null);
      setEnvironmentState("unsupported");
      return;
    }
    setEnvironmentState("checking");
    try {
      const catalog = await invoke<RuntimeCatalogEntry[]>("runtime_install_catalog").catch(() => null);
      if (checkId !== environmentCheckRef.current || runtimeOverride !== selectedRuntimeRef.current) return;
      if (Array.isArray(catalog)) setRuntimeCatalog(catalog);
      const result = runtimeOverride === "system-tex"
        ? await invoke<LatexEnvironmentResult>("detect_latex")
        : await invoke<LatexEnvironmentResult>("detect_latex", { runtimeId: runtimeOverride });
      if (checkId !== environmentCheckRef.current || runtimeOverride !== selectedRuntimeRef.current) return;
      const environment = { xelatex: normalizeLatexTool(result?.xelatex), latexmk: normalizeLatexTool(result?.latexmk), platform: result?.platform, runtimeId: result?.runtimeId };
      setLatexEnvironment(environment);
      setEnvironmentInstallHint(result?.installHint ?? "");
      const ready = environment.xelatex.available && environment.latexmk.available && runtimeOverride === (environment.runtimeId ?? runtimeOverride);
      setEnvironmentState(ready ? "ready" : "missing");
      if (openWhenMissing && !ready) setShowEnvironment(true);
    } catch (error) {
      if (checkId !== environmentCheckRef.current || runtimeOverride !== selectedRuntimeRef.current) return;
      setLatexEnvironment(null);
      setEnvironmentState("error");
      setEnvironmentError(error instanceof Error ? error.message : String(error));
      if (openWhenMissing) setShowEnvironment(true);
    }
  }

  function openEnvironment(): void {
    setShowEnvironment(true);
    if (environmentState === "idle") void checkEnvironment();
  }

  function selectRuntime(runtimeId: RuntimeId): void {
    selectedRuntimeRef.current = runtimeId;
    setSelectedRuntimeId(runtimeId);
    setRuntimeInstallProgress(null);
    localStorage.setItem("dnd-module-studio-runtime-id", runtimeId);
    if (canProbeDesktopEnvironment()) {
      void invoke("set_runtime_selection", { runtimeId }).catch((error) => {
        setRuntimeInstallError(`无法保存运行时选择：${error instanceof Error ? error.message : String(error)}`);
      });
    }
    setRuntimeInstallError("");
    void checkEnvironment(false, runtimeId);
  }

  async function installRuntime(entry: RuntimeCatalogEntry): Promise<void> {
    if (runtimeInstallingRef.current) return;
    const official = entry.method === "official-texlive" && entry.runtimeId === "bundled-extended-texlive-2025";
    if (!entry.available || (!official && !entry.artifactUrl)) {
      setRuntimeInstallError(entry.reason ?? "当前安装包未提供此运行时。");
      return;
    }
    runtimeInstallingRef.current = true;
    setRuntimeInstalling(true);
    setRuntimeInstallError("");
    setRuntimeInstallProgress({ runtimeId: entry.runtimeId, stage: "starting", downloadedBytes: 0 });
    try {
      const result = await invoke<{ runtimeId: RuntimeId; downloadedBytes: number }>("install_verified_runtime", {
        request: { runtimeId: entry.runtimeId, ...(entry.artifactUrl ? { artifactUrl: entry.artifactUrl } : {}) },
      });
      selectRuntime(result.runtimeId);
      setRuntimeInstallProgress({ runtimeId: result.runtimeId, stage: "ready", downloadedBytes: result.downloadedBytes });
      setNotice("运行时安装完成，正在重新检测编译环境。");
    } catch (error) {
      setRuntimeInstallError(error instanceof Error ? error.message : String(error));
      setRuntimeInstallProgress(null);
    } finally {
      runtimeInstallingRef.current = false;
      setRuntimeInstalling(false);
    }
  }

  async function refreshExtendedJob(): Promise<void> {
    const request = ++extendedJobRequestRef.current;
    try {
      const status = await invoke<ExtendedJobStatus>("extended_job_status");
      if (request !== extendedJobRequestRef.current || !validExtendedJobStatus(status)) return;
      if (status.stage === "idle" && (extendedStartRef.current || extendedJobActive(extendedStageRef.current))) return;
      extendedStageRef.current = status.stage;
      setExtendedJob(status);
    } catch {
      // Older desktop bridges have no background job command.
    }
  }

  async function startExtendedJob(): Promise<void> {
    if (extendedStartRef.current || extendedJobActive(extendedJob.stage)) return;
    extendedStartRef.current = true;
    extendedJobRequestRef.current += 1;
    extendedStageRef.current = "starting";
    setExtendedJob({ stage: "starting", detail: "正在启动增强版安装。" });
    try {
      const status = await invoke<ExtendedJobStatus>("start_extended_job");
      if (validExtendedJobStatus(status)) {
        extendedStageRef.current = status.stage;
        setExtendedJob(status);
      } else {
        await refreshExtendedJob();
      }
    } catch (error) {
      extendedStageRef.current = "failed";
      setExtendedJob({ stage: "failed", detail: error instanceof Error ? error.message : String(error) });
    } finally {
      extendedStartRef.current = false;
    }
  }

  async function openExternalUrl(url: string): Promise<void> {
    try {
      if (canProbeDesktopEnvironment()) {
        await openUrl(url);
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    } catch (error) {
      // Keep the installation guide usable even if the native opener is unavailable.
      window.open(url, "_blank", "noopener,noreferrer");
      setNotice(`无法直接打开链接：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  useEffect(() => {
    if (!canProbeDesktopEnvironment()) return;
    let disposed = false;
    const startupSelection = selectedRuntimeRef.current;
    let unlisten: (() => void) | undefined;
    void listen<RuntimeInstallProgress>("runtime-install-progress", (event) => {
      if (!disposed && runtimeInstallingRef.current) setRuntimeInstallProgress(event.payload);
    }).then((dispose) => {
      if (disposed) dispose();
      else unlisten = dispose;
    }).catch((error) => {
      if (!disposed) setRuntimeInstallError(`无法接收安装进度：${error instanceof Error ? error.message : String(error)}`);
    });
    void checkEnvironment(true, selectedRuntimeRef.current);
    void invoke<string>("get_runtime_selection").then((persisted) => {
      if (disposed || selectedRuntimeRef.current !== startupSelection) return;
      if (!isRuntimeId(persisted) || persisted === selectedRuntimeRef.current) return;
      selectedRuntimeRef.current = persisted;
      setSelectedRuntimeId(persisted);
      localStorage.setItem("dnd-module-studio-runtime-id", persisted);
      void checkEnvironment(true, persisted);
    }).catch(() => { /* browser/test bridges may not expose persistence yet */ }).finally(() => {
      if (!disposed) void refreshExtendedJob();
    });
    return () => {
      disposed = true;
      environmentCheckRef.current += 1;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!canProbeDesktopEnvironment() || !extendedJobActive(extendedJob.stage)) return;
    const timer = window.setInterval(() => { void refreshExtendedJob(); }, 1500);
    return () => window.clearInterval(timer);
  }, [extendedJob.stage]);

  const chapter = project.chapters.find((candidate) => candidate.id === chapterId) ?? project.chapters[0];
  const locked = Boolean(chapter?.locked);
  const selectedBlock = chapter?.blocks.find((block) => block.id === selectedBlockId) ?? null;
  const validationErrors = useMemo(() => validateProject(project), [project]);

  function flushAutosave(): Promise<void> {
    if (!autosaveReady || showWelcome || queuedRevision.current === projectRevision.current || savedRevision.current === projectRevision.current) return saveQueue.current;
    const revision = projectRevision.current;
    queuedRevision.current = revision;
    const snapshot = latestProject.current;
    const backup = !skipNextBackup.current;
    setSaving(true);
    saveQueue.current = saveQueue.current.catch(() => undefined).then(async () => {
      const result = await saveProjectAsync(snapshot, { backup });
      if (result.ok) {
        savedRevision.current = revision;
        skipNextBackup.current = false;
        if (clearBackupAfterSave.current) {
          clearBackupAfterSave.current = false;
          try { await clearProjectBackupAsync(); setRecoveryProject(null); setAutosaveError(""); }
          catch (error) { setAutosaveError(`恢复备份清理失败：${String(error)}`); }
        } else {
          setAutosaveError("");
        }
        setLastSavedAt(new Date());
      } else {
        setAutosaveError(result.error ?? "写入失败");
        queuedRevision.current = 0;
      }
      setSavedLocally(result.ok && revision === projectRevision.current);
      setSaving(false);
    });
    return saveQueue.current;
  }

  useEffect(() => {
    if (!autosaveReady || showWelcome) return;
    if (clearBackupAfterSave.current) void flushAutosave();
    const timer = window.setInterval(() => { void flushAutosave(); }, (project.settings.autosaveIntervalSec ?? 10) * 1000);
    return () => window.clearInterval(timer);
  }, [autosaveReady, showWelcome, project.settings.autosaveIntervalSec]);

  useEffect(() => {
    const close = () => {
      if (!autosaveReady || showWelcome || savedRevision.current === projectRevision.current) return;
      // The bridge may outlive pagehide; this starts one bounded best-effort flush.
      void Promise.race([flushAutosave(), new Promise<void>((resolve) => window.setTimeout(resolve, 1500))]);
    };
    window.addEventListener("pagehide", close);
    window.addEventListener("beforeunload", close);
    return () => { window.removeEventListener("pagehide", close); window.removeEventListener("beforeunload", close); };
  }, [autosaveReady, showWelcome]);

  useEffect(() => {
    if (!isDesktop()) return;
    const internals = (window as Window & { __TAURI_INTERNALS__?: { metadata?: { currentWindow?: unknown } } }).__TAURI_INTERNALS__;
    if (!internals?.metadata?.currentWindow) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow().onCloseRequested((event) => {
      if (!autosaveReady || showWelcome || savedRevision.current === projectRevision.current) return;
      event.preventDefault();
      void Promise.race([
        flushAutosave().then(() => true),
        new Promise<false>((resolve) => window.setTimeout(() => resolve(false), 1500)),
      ]).then((completed) => {
        if (!completed) { setAutosaveError("关闭前保存超时，请手动保存后重试"); return; }
        if (savedRevision.current !== projectRevision.current) return;
        void getCurrentWindow().destroy();
      });
    }).then((stop) => { if (disposed) stop(); else unlisten = stop; });
    return () => { disposed = true; unlisten?.(); };
  }, [autosaveReady, showWelcome]);

  // A large compiled module exceeds the size a WebView reliably loads from a
  // `data:` URL (the ~22 MB replica PDF showed a blank iframe). Decode the
  // compile result once and give the `<iframe>` a revocable Blob URL instead.
  // The raw data URL stays in state for exporting the same bytes; when object
  // URLs are unavailable (jsdom, restricted hosts) the data URL remains the src.
  useEffect(() => {
    if (!pdfDataUrl) {
      setPdfPreviewUrl("");
      return;
    }
    const bytes = pdfDataUrlToBytes(pdfDataUrl);
    const canCreateObjectUrl = typeof URL !== "undefined" && typeof URL.createObjectURL === "function";
    if (!bytes || !canCreateObjectUrl) {
      setPdfPreviewUrl(pdfDataUrl);
      return;
    }
    let objectUrl: string;
    try {
      objectUrl = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    } catch {
      // A host that cannot allocate a Blob URL keeps the data-URL fallback.
      setPdfPreviewUrl(pdfDataUrl);
      return;
    }
    setPdfPreviewUrl(objectUrl);
    return () => {
      if (typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(objectUrl);
    };
  }, [pdfDataUrl]);

  useEffect(() => {
    function handleHistoryShortcut(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        if (chapterCreatorOpen) { setChapterCreatorOpen(false); return; }
        if (chapterToDelete) { setChapterToDelete(null); return; }
        if (showValidation) { setShowValidation(false); return; }
        if (showChapterSettings) { setShowChapterSettings(false); return; }
        if (showGlobalSettings) { setShowGlobalSettings(false); return; }
        if (inspectorOpen && !inspectorPinned) { setInspectorOpen(false); return; }
        if (notice) { setNotice(""); return; }
      }
      const isEditingText = event.target instanceof HTMLElement && (event.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName));
      if (isEditingText) return;
      const modifier = event.ctrlKey || event.metaKey;
      if (modifier && event.key === "Enter") { event.preventDefault(); void compile(); return; }
      if (modifier && event.key.toLowerCase() === "z" && !event.shiftKey) { event.preventDefault(); undo(); return; }
      if (modifier && ((event.key.toLowerCase() === "z" && event.shiftKey) || event.key.toLowerCase() === "y")) { event.preventDefault(); redo(); return; }
      if (!selectedBlockId) return;
      if (modifier && event.key.toLowerCase() === "d") { event.preventDefault(); duplicateBlock(selectedBlockId); return; }
      if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); deleteBlock(selectedBlockId); return; }
      if (event.altKey && event.key === "ArrowUp") { event.preventDefault(); moveBlock(selectedBlockId, -1); return; }
      if (event.altKey && event.key === "ArrowDown") { event.preventDefault(); moveBlock(selectedBlockId, 1); }
    }
    window.addEventListener("keydown", handleHistoryShortcut);
    return () => window.removeEventListener("keydown", handleHistoryShortcut);
  }, [project, history, selectedBlockId, chapterToDelete, chapterCreatorOpen, showValidation, showGlobalSettings, showChapterSettings, notice, inspectorOpen, inspectorPinned]);

  function commit(next: Project): void {
    setHistory((current) => ({ past: [...current.past, project].slice(-50), future: [] }));
    setProject({ ...next, updatedAt: new Date().toISOString() });
    setPdfDataUrl("");
    setCompileStatus("idle");
    setCompileLog("");
  }

  function restoreRecovery(): void {
    if (!recoveryProject) return;
    const restored = prepareProject(recoveryProject);
    skipNextBackup.current = true;
    clearBackupAfterSave.current = true;
    setProject(restored);
    setHistory({ past: [], future: [] });
    setChapterId(restored.chapters[0]?.id ?? "");
    setSelectedBlockId(null);
    setPdfDataUrl("");
    setLatexSource("");
    setCompileLog("");
    setCompileStatus("idle");
    setShowWelcome(false);
    setNotice("已恢复上一份本地项目");
  }

  function undo(): void {
    setHistory((current) => {
      const previous = current.past.at(-1);
      if (!previous) return current;
      setProject(previous);
      return { past: current.past.slice(0, -1), future: [project, ...current.future].slice(0, 50) };
    });
    setSelectedBlockId(null);
  }

  function redo(): void {
    setHistory((current) => {
      const next = current.future[0];
      if (!next) return current;
      setProject(next);
      return { past: [...current.past, project].slice(-50), future: current.future.slice(1) };
    });
    setSelectedBlockId(null);
  }

  /**
   * Apply an edit to the selected chapter.
   *
   * A locked chapter is read-only: every content edit funnels through this
   * helper, so one guard here covers typing, block changes, the inspector and
   * keyboard shortcuts. Lock and deletion-protection themselves are changed by
   * `updateChapterFlags`, which deliberately bypasses the guard so the chapter
   * can always be unlocked from its settings.
   */
  function updateChapter(mutator: (current: Chapter) => Chapter): void {
    if (locked) {
      setNotice("当前章节已锁定：请在“章节设置”中解锁后再编辑。");
      return;
    }
    commit({ ...project, chapters: project.chapters.map((current) => current.id === chapter?.id ? mutator(current) : current) });
  }

  /** Change the selected chapter's lock/protection flags; allowed while locked. */
  function updateChapterFlags(changes: Partial<Pick<Chapter, "locked" | "deleteProtected">>): void {
    if (!chapter) return;
    commit({ ...project, chapters: project.chapters.map((current) => current.id === chapter.id ? { ...current, ...changes } : current) });
  }

  function updateBlock(id: string, mutator: (block: Block) => Block): void {
    updateChapter((current) => ({ ...current, blocks: current.blocks.map((block) => block.id === id ? pruneRichFields(mutator(block)) : block) }));
    setPreviewReveal({ blockId: id, tick: ++previewRevealTick.current, editing: true });
  }

  /**
   * Store a picked image as a project asset and hand it to `apply`.
   *
   * Uploads reach the editor through a plain file input in both the cover field
   * and the chapter header image field, so both share this reader.
   */
  function storeImageAsset(file: File, apply: (asset: ImageAsset) => void): void {
    const mimeType = supportedImageMimeType(file);
    if (!mimeType) {
      setNotice("仅支持 PNG、JPEG 和 PDF 图片资源。");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => apply({ id: createId("asset"), name: file.name, mimeType, dataUrl: String(reader.result) });
    reader.readAsDataURL(file);
  }

  function uploadCover(file: File): void {
    if (locked) return;
    storeImageAsset(file, (asset) => commit({ ...project, assets: [...project.assets, asset], coverImageAssetId: asset.id }));
  }

  function uploadChapterImage(file: File): void {
    if (locked || !chapter) return;
    storeImageAsset(file, (asset) => commit({
      ...project,
      assets: [...project.assets, asset],
      chapters: project.chapters.map((current) => current.id === chapter.id ? { ...current, openingImageAssetId: asset.id } : current),
    }));
  }

  function setChapterImage(assetId: string | undefined): void {
    if (locked) return;
    updateChapter((current) => ({ ...current, openingImageAssetId: assetId }));
  }

  /** Index before which new blocks must be inserted: the automatic contents block stays last. */
  function tocInsertionLimit(current: Chapter): number {
    const tocIndex = current.blocks.findIndex((block) => block.type === "toc");
    return tocIndex >= 0 ? tocIndex : current.blocks.length;
  }

  function moveBlock(id: string, direction: -1 | 1): void {
    updateChapter((current) => {
      const index = current.blocks.findIndex((block) => block.id === id);
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= current.blocks.length) return current;
      // The automatic contents block is pinned to the end of the front matter.
      if (current.blocks[index].type === "toc" || current.blocks[nextIndex].type === "toc") return current;
      const blocks = [...current.blocks];
      [blocks[index], blocks[nextIndex]] = [blocks[nextIndex], blocks[index]];
      return { ...current, blocks };
    });
  }

  /** Start a pointer/mouse drag from the grip handle (WebView2 path). */
  function beginPointerDrag(sourceId: string, event: ReactPointerEvent<HTMLElement>): void {
    if (event.isPrimary === false || (event.button !== undefined && event.button !== 0)) return;
    event.preventDefault();
    event.stopPropagation();
    pointerDragCleanup.current?.();
    setSelectedBlockId(sourceId);
    setDraggedBlockId(sourceId);
    setBlockDropTarget(null);
    const session = { sourceId, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, active: false, overId: null, after: false };
    pointerDragSession.current = session;
    setPointerDragActive(true);
    document.body.classList.add("is-block-dragging");
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer capture is an enhancement */ }
    const move = (moveEvent: PointerEvent): void => {
      const current = pointerDragSession.current;
      if (!current) return;
      if (current.pointerId !== moveEvent.pointerId) return;
      if (!current.active && Math.hypot(moveEvent.clientX - current.startX, moveEvent.clientY - current.startY) < 4) return;
      current.active = true;
      if (moveEvent.cancelable) moveEvent.preventDefault();
      const element = typeof document.elementFromPoint === "function" ? document.elementFromPoint(moveEvent.clientX, moveEvent.clientY) : null;
      const card = element?.closest<HTMLElement>(".editor-pane .content-block[data-block-id]");
      const blockId = card?.dataset.blockId ?? "";
      if (!card || !blockId || blockId === current.sourceId || card.classList.contains("block-toc")) {
        current.overId = null;
        setBlockDropTarget(null);
        return;
      }
      const rect = card.getBoundingClientRect();
      current.overId = blockId;
      current.after = moveEvent.clientY > rect.top + rect.height / 2;
      setBlockDropTarget({ id: blockId, after: current.after });
    };
    const finish = (): void => {
      const current = pointerDragSession.current;
      cleanup();
      if (current?.active && current.overId) moveBlockTo(current.sourceId, current.overId, current.after);
    };
    const cancel = (): void => cleanup();
    const escape = (keyEvent: KeyboardEvent): void => { if (keyEvent.key === "Escape") cleanup(); };
    const cleanup = (): void => {
      pointerDragCleanup.current = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape);
      pointerDragSession.current = null;
      setPointerDragActive(false);
      setDraggedBlockId(null);
      setBlockDropTarget(null);
      document.body.classList.remove("is-block-dragging");
    };
    pointerDragCleanup.current = cleanup;
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape);
  }

  /** Move a block card to a before/after position using HTML5 drag and drop. */
  function moveBlockTo(sourceId: string, targetId: string, after: boolean): void {
    updateChapter((current) => {
      const source = current.blocks.find((block) => block.id === sourceId);
      const target = current.blocks.find((block) => block.id === targetId);
      if (!source || !target || source.type === "toc" || target.type === "toc") return current;
      const remaining = current.blocks.filter((block) => block.id !== sourceId);
      const targetIndex = remaining.findIndex((block) => block.id === targetId);
      if (targetIndex < 0) return current;
      const insertAt = targetIndex + (after ? 1 : 0);
      // Keep the automatic contents block pinned to the end of the front matter.
      const tocIndex = remaining.findIndex((block) => block.type === "toc");
      const boundedInsertAt = tocIndex >= 0 ? Math.min(insertAt, tocIndex) : insertAt;
      const blocks = [...remaining.slice(0, boundedInsertAt), source, ...remaining.slice(boundedInsertAt)];
      return { ...current, blocks };
    });
    setSelectedBlockId(sourceId);
  }

  function duplicateBlock(id: string): void {
    const current = chapter;
    if (!current) return;
    const index = current.blocks.findIndex((block) => block.id === id);
    if (index < 0 || current.blocks[index].type === "toc") return;
    const copy = structuredClone(current.blocks[index]);
    copy.id = createId(copy.type);
    const blocks = [...current.blocks];
    blocks.splice(Math.min(index + 1, tocInsertionLimit(current)), 0, copy);
    updateChapter(() => ({ ...current, blocks }));
    setSelectedBlockId(copy.id);
  }

  function deleteBlock(id: string): void {
    if (chapter?.blocks.find((block) => block.id === id)?.type === "toc") {
      if (locked) return;
      commit({ ...project, settings: { ...project.settings, omitToc: true }, chapters: project.chapters.map(c => c.id === chapter.id ? { ...c, blocks: c.blocks.filter(b => b.id !== id) } : c) });
      setSelectedBlockId(null);
      return;
    }
    updateChapter((current) => ({ ...current, blocks: current.blocks.filter((block) => block.id !== id) }));
    setSelectedBlockId(null);
  }

  function insertBlock(block: Block, baseProject: Project = project): void {
    if (locked) {
      setNotice("当前章节已锁定：请在“章节设置”中解锁后再插入内容。");
      return;
    }
    const activeChapter = baseProject.chapters.find((candidate) => candidate.id === chapterId) ?? baseProject.chapters[0];
    const selectedIndex = activeChapter?.blocks.findIndex((candidate) => candidate.id === selectedBlockId) ?? -1;
    const insertion = activeChapter
      ? Math.min(selectedIndex >= 0 ? selectedIndex + 1 : activeChapter.blocks.length, tocInsertionLimit(activeChapter))
      : 0;
    const chapters = baseProject.chapters.map((current) => {
      if (current.id !== activeChapter?.id) return current;
      const blocks = [...current.blocks];
      blocks.splice(insertion, 0, block);
      return { ...current, blocks };
    });
    commit({ ...baseProject, chapters });
    setSelectedBlockId(block.id);
  }

  /**
   * Insert a body chapter or appendix. The mandatory “序” is not creatable: it
   * exists in every project and is fixed first. A body chapter is created with
   * the template's image example, so the project receives the bundled sample
   * illustration when it holds no image yet.
   */
  function createChapter(kind: InsertableChapterKind): void {
    const assets = kind === "chapter" ? withSampleImageAsset(project.assets) : project.assets;
    const next = createChapterTemplate(kind, project.chapters, assets);
    commit({ ...project, assets, chapters: insertChapterInKindOrder(project.chapters, next) });
    setChapterId(next.id);
    setSelectedBlockId(next.blocks[0]?.id ?? null);
    setChapterCreatorOpen(false);
    setNotice(`已新建${chapterKindLabels[kind]}：${next.title}`);
  }

  function copyChapter(): void {
    if (!chapter || chapterKind(chapter) === "frontMatter") return;
    const copy = duplicateChapter(chapter);
    commit({ ...project, chapters: insertChapterInKindOrder(project.chapters, copy) });
    setChapterId(copy.id);
    setSelectedBlockId(copy.blocks[0]?.id ?? null);
    setNotice(`已复制章节：${copy.title}`);
  }

  function removeChapter(): void {
    if (project.chapters.length <= 1 || !chapter) return;
    if (!canDeleteChapter(chapter)) {
      setNotice(chapterKind(chapter) === "frontMatter"
        ? "“序”已开启删除保护：请先在“章节设置”中关闭删除保护并解锁章节。"
        : "该章节已开启删除保护：请先在“章节设置”中关闭删除保护。");
      return;
    }
    if (chapterKind(chapter) === "chapter" && project.chapters.some((candidate) => chapterKind(candidate) === "appendix")) {
      const remainingBodyChapters = project.chapters.filter((candidate) => candidate.id !== chapter.id && chapterKind(candidate) === "chapter");
      if (remainingBodyChapters.length === 0) {
        setNotice("附录必须位于正文章节之后：请先删除附录，或保留至少一个正文章节。");
        return;
      }
    }
    setChapterToDelete(chapter);
  }

  function reorderChapter(direction: -1 | 1): void {
    if (!chapter) return;
    const chapters = moveChapter(project.chapters, chapter.id, direction);
    if (chapters === project.chapters) return;
    commit({ ...project, chapters });
    setNotice(`已${direction === -1 ? "上移" : "下移"}章节：${chapter.title}`);
  }

  function confirmRemoveChapter(): void {
    if (project.chapters.length <= 1 || !chapterToDelete) return;
    if (!canDeleteChapter(chapterToDelete)) return;
    const removedIndex = project.chapters.findIndex((candidate) => candidate.id === chapterToDelete.id);
    const remaining = project.chapters.filter((candidate) => candidate.id !== chapterToDelete.id);
    const settings = chapterKind(chapterToDelete) === "frontMatter"
      ? { ...project.settings, omitFrontMatter: true, omitToc: true, includeTableOfContents: false }
      : project.settings;
    commit({ ...project, settings, chapters: remaining });
    // Keep the neighbouring chapter selected instead of jumping back to the cover.
    setChapterId(remaining[Math.min(removedIndex, remaining.length - 1)].id);
    setSelectedBlockId(null);
    setChapterToDelete(null);
    setNotice(`已删除章节：${chapterToDelete.title}`);
  }

  /** Select the mandatory “序” chapter, e.g. from the global-settings metadata entry. */
  function openFrontMatter(): void {
    const frontMatter = project.chapters.find((candidate) => chapterKind(candidate) === "frontMatter");
    if (!frontMatter) { setShowGlobalSettings(true); return; }
    setChapterId(frontMatter.id);
    setSelectedBlockId(null);
    setShowGlobalSettings(false);
  }

  /** Edit one required project metadata field; the “序” form is the only writer. */
  function updateProjectMetadata(field: RequiredProjectField, value: string): void {
    commit({ ...(project), [field]: value } as Project);
  }

  /**
   * Write the project package to disk.
   *
   * Save validates the required “序” metadata first: the package is the document
   * the user will open later, so it must not be written with an empty title,
   * subtitle, author or version. `saveAs` always asks for a destination; a plain
   * save reuses the path the document is already bound to and only falls back to
   * the dialog when it has none. The browser build has no dialog, so it
   * downloads instead.
   */
  async function handleSaveProject(saveAs: boolean): Promise<void> {
    if (savingToDisk) return;
    const missing = missingRequiredProjectFields(project);
    if (missing.length) {
      setShowValidation(true);
      setCompileLog(missing.map((field) => `${requiredProjectFieldLabels[field]}不能为空。`).join("\n"));
      setNotice(`保存前请先在“序”中填写：${missing.map((field) => requiredProjectFieldLabels[field]).join("、")}`);
      return;
    }
    setSavingToDisk(true);
    try {
      const blob = await exportProject(project);
      const suggested = `${safeFileName(project.title || "dnd-project")}.dndproj`;
      const target = saveAs ? undefined : projectPath ?? undefined;
      const result = await saveFileAs(blob, suggested, target);
      if (result.status === "cancelled") return;
      if (result.status === "unsupported") {
        downloadBlob(blob, suggested);
        setNotice("浏览器模式：项目包已下载，无法选择保存路径");
        return;
      }
      setProjectPath(result.path);
      syncMeasurementCache(result.path);
      setNotice(saveAs ? `已另存为：${result.path}` : `已保存：${result.path}`);
    } catch (error) {
      setNotice(`保存失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setSavingToDisk(false);
    }
  }

  /**
   * Read the desktop measurement-cache sidecar for a project path.
   *
   * The sidecar (`<project>.measurement-cache.json`) is produced by the desktop
   * measurement pass; browsers have no cache and keep the mock adapter.
   */
  function syncMeasurementCache(path: string | null): void {
    if (!path || !("__TAURI_INTERNALS__" in window)) {
      setMeasurementCache(null);
      return;
    }
    void invoke<string | null>("read_measurement_cache", { projectPath: path })
      .then((cache) => setMeasurementCache(cache ?? null))
      .catch(() => setMeasurementCache(null));
  }

  /** Load a project document into the editor and leave the welcome screen. */
  function adoptProject(next: Project, path: string | null): void {
    const prepared = prepareProject(next);
    setProject(prepared);
    setHistory({ past: [], future: [] });
    setChapterId(prepared.chapters[0]?.id ?? "");
    setSelectedBlockId(null);
    setProjectPath(path);
    syncMeasurementCache(path);
    setShowWelcome(false);
  }

  /**
   * Start a new project. The user is asked where to save it first, because a new
   * document that exists only in memory is easy to lose; cancelling the dialog
   * cancels the new project.
   */
  async function handleNewProject(): Promise<void> {
    const created = createBlankProject();
    if (isDesktop()) {
      try {
        const blob = await exportProject(created);
        const suggested = `${safeFileName(created.title)}.dndproj`;
        const result = await saveFileAs(blob, suggested);
        if (result.status === "cancelled") return;
        if (result.status === "saved") {
          adoptProject(created, result.path);
          setNotice(`已新建项目并保存到：${result.path}`);
          return;
        }
      } catch (error) {
        setNotice(error instanceof Error ? `无法保存新项目：${error.message}` : "无法保存新项目");
        return;
      }
    }
    adoptProject(created, null);
    setNotice(isDesktop() ? "已新建项目：尚未保存到磁盘" : "已新建项目");
  }

  /** Open the bundled original example as an editable copy. */
  async function handleOpenStarter(): Promise<void> {
    try {
      const response = await fetch(stormbaySampleUrl);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = await response.arrayBuffer();
      const imported = await importProjectData("stormbay-embers.dndproj", new Uint8Array(bytes));
      await applyImportedProject(imported, false, "内置原创示例模组");
    } catch {
      // The browser/test environment may not expose the bundled asset through
      // fetch; the built-in starter copy remains a complete offline fallback.
      adoptProject(createStarterCopy(), null);
      setNotice("已打开入门示例副本，可自由修改");
    }
  }


  /**
   * Resume the locally autosaved document. This is an explicit choice, not an
   * automatic restore: the welcome screen shows the title so the user knows
   * which draft they are reopening.
   */
  function handleResumeLast(): void {
    if (!lastLocalProject) return;
    adoptProject(lastLocalProject, null);
    setNotice(`已继续上次项目：${lastLocalProject.title}（尚未绑定到磁盘文件）`);
  }

  async function applyImportedProject(imported: Project, legacyFormat: boolean, source: string, path: string | null = null): Promise<void> {
    const validationErrors = validateProject(imported);
    if (validationErrors.length) throw new Error(`导入项目校验失败：\n${validationErrors.join("\n")}`);
    adoptProject(imported, path);
    setNotice(legacyFormat ? `已导入并兼容迁移：${imported.title}` : `已导入项目：${imported.title}${source ? `（${source}）` : ""}`);
  }

  async function handleImport(file?: File): Promise<void> {
    if (!file) return;
    setImporting(true);
    try {
      const rawText = file.name.toLowerCase().endsWith(".json") ? await file.text() : "";
      const legacyFormat = rawText ? projectNeedsMigration(JSON.parse(rawText)) : false;
      if (rawText) file = new File([rawText], file.name, { type: file.type });
      await applyImportedProject(await importProject(file), legacyFormat, "");
    } catch (error) {
      const reason = error instanceof SyntaxError ? "文件内容不是有效的 JSON，请检查是否选择了正确的项目文件" : error instanceof Error ? error.message : "项目包无法读取";
      setNotice(`导入失败：${reason}`);
    } finally {
      setImporting(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  /** Desktop "打开项目": pick a file through the native dialog. */
  async function handleOpenFromDisk(): Promise<void> {
    setImporting(true);
    try {
      const picked = await openProjectFile();
      if (picked === "unsupported") {
        fileInput.current?.click();
        return;
      }
      if (!picked) return;
      const legacyFormat = picked.name.toLowerCase().endsWith(".json")
        ? projectNeedsMigration(JSON.parse(new TextDecoder().decode(picked.bytes)))
        : false;
      await applyImportedProject(await importProjectData(picked.name, picked.bytes), legacyFormat, picked.name, picked.path);
    } catch (error) {
      const reason = error instanceof SyntaxError ? "文件内容不是有效的 JSON，请检查是否选择了正确的项目文件" : error instanceof Error ? error.message : "项目包无法读取";
      setNotice(`导入失败：${reason}`);
    } finally {
      setImporting(false);
    }
  }

  function handleImage(file?: File): void {
    if (!file) return;
    storeImageAsset(file, (asset) => insertBlock(createImageBlock(asset.id, file.name), { ...project, assets: [...project.assets, asset] }));
    if (imageInput.current) imageInput.current.value = "";
  }

  /**
   * Compile the current project.
   *
   * @returns The compiled PDF data URL when this run produced one (desktop with
   * a working LaTeX environment), otherwise null. The caller uses it for
   * "compile then export PDF"; the preview always follows the state above.
   */
  async function compile(): Promise<string | null> {
    if (compileInFlight.current) {
      setNotice("上一份内容仍在编译，请稍后重新编译当前内容。");
      return null;
    }
    compileInFlight.current = true;
    const revision = projectRevision.current;
    setCompileStatus("working");
    setPdfDataUrl("");
    try {
      if (canProbeDesktopEnvironment() && environmentState === "idle") {
        void checkEnvironment(true);
        setCompileStatus("idle");
        setNotice("正在检查 LaTeX 编译环境，请稍后重试");
        return null;
      }
      if (("__TAURI_INTERNALS__" in window) && (environmentState === "missing" || environmentState === "error")) {
        const message = "桌面 PDF 编译不可用：请安装 XeLaTeX 与 latexmk，并将它们加入 PATH 后，在“环境检查”中重新检测。";
        setCompileLog(message);
        setCompileStatus("error");
        setNotice("缺少 LaTeX 编译环境，未开始编译");
        return null;
      }
      if (("__TAURI_INTERNALS__" in window) && environmentState === "checking") {
        setCompileStatus("idle");
        setNotice("正在检查 LaTeX 编译环境，请稍后重试");
        return null;
      }
      const validationErrors = validateProject(project);
      if (validationErrors.length) {
        setValidationIssues(validationErrors);
        throw new Error(`项目校验失败：\n${validationErrors.join("\n")}`);
      }
      // M2-3 integration: build the project PagePlan and compile from it in the
      // backend's structural page-break mode. The plan controls chapter starts,
      // full-width bands and explicit page breaks; LaTeX flows ordinary columns
      // naturally. Strict page-level alignment is a known M2 limitation. Any plan
      // or LaTeX failure falls back to the legacy renderer and is logged.
      // M4-4: prefer the desktop's real LaTeX measurement cache (sidecar next to
      // the project file); a missing/unreadable cache keeps the mock adapter and
      // is reported in the compile log.
      let cache: string | null = measurementCache;
      if (projectPath && ("__TAURI_INTERNALS__" in window)) {
        try {
          cache = (await invoke<string | null>("read_measurement_cache", { projectPath })) ?? null;
          setMeasurementCache(cache);
        } catch {
          cache = null;
          setMeasurementCache(null);
        }
      }
      const planResult = buildProjectPagePlan(project, cache ? { measurementCache: cache } : undefined);
      const planNotes: string[] = [];
      let source = "";
      let latexSource = "";
      let legacySource = "";
      /** Self-contained HTML for the experimental HTML Paged backend. */
      let usedPlan = false;
      // M6-6: two-column projects compile with LaTeX's native `	wocolumn` flow
      // (figure*/table*[t] double floats). Single-column projects keep the historic
      // multicols renderer. The legacy fallback intentionally uses the same flow
      // so a planned-backend failure does not silently revert the column engine.
      const nativeColumnFlow = project.settings.twoColumn ? "native" as const : undefined;
      const columnFlowLabel = nativeColumnFlow
        ? "原生双栏 \\twocolumn + figure*/table*[t]（native）"
        : "multicols（单栏/旧路径）";
      const renderFlow = (target: Project, options: RenderOptions = {}): string => {
        if (!nativeColumnFlow) return renderProject(target, options);
        try {
          return renderProject(target, { ...options, columnFlow: nativeColumnFlow });
        } catch (error) {
          planNotes.push(`FALLBACK：原生双栏渲染失败，回退 multicols：${error instanceof Error ? error.message : String(error)}`);
          return renderProject(target, options);
        }
      };
      if (planResult.ok) {
        try {
          // M3-3: density converts wasteful full-width stat blocks to column flow;
          // render the adjusted project (legacy span = "column") for both the
          // planned backend and the legacy fallback so PDF/preview share content.
          const planProject = planResult.value.adjustedProject;
          latexSource = renderFlow(planProject, { includeComments: true, layoutPlan: planResult.value.plan, layoutTemplate: planResult.value.template, layoutPageBreaks: PLANNED_PAGE_BREAKS });
          legacySource = renderFlow(planProject, { includeComments: true });
          setDocumentPlan(planResult.value.plan);
          setDocumentPlanProject(planProject);
          setDocumentPlanDiagnostics(planResult.value.diagnostics);
          usedPlan = true;
          const measurementLabel = planResult.value.measurementMode === "cache" ? "LaTeX measurement cache" : "mock 估算";
          planNotes.push(planSummaryLines(planResult.value.plan, `页面计划（WP1 composer · 测量：${measurementLabel} · UNVERIFIED）`, project));
          const cacheStatus = planResult.value.measurementCacheStatus;
          if (planResult.value.measurementMode === "cache") {
            planNotes.push(`测量：真实 LaTeX measurement cache（${cacheStatus?.cache?.stats.measuredBlocks ?? "?"} 块，schema v${cacheStatus?.cache?.schemaVersion ?? "?"}）。`);
          } else {
            // Only explain a rejected cache when one was actually attempted; a
            // browser/no-path build has no cache and should not log a reason.
            const reason = cache && cacheStatus && !cacheStatus.valid ? `；cache 不可用：${cacheStatus.reason ?? "原因未知"}` : "";
            planNotes.push(`测量：mock 估算（UNVERIFIED）${reason}`);
          }
          planNotes.push("计划控制章节/全宽，自然分页（structural）；strict 页级未完全对齐（M2 limitation）。");
          planNotes.push("WP2 约定：structural 委托现有 legacy flow 渲染，PDF 输出与无 plan 的 legacy 逐字节一致；页面计划用于预览/诊断/结构校验，PDF 页号以 PDF 为准。");
          planNotes.push(`栏流：${columnFlowLabel}；legacy fallback 使用同一栏流。`);
          const density = planResult.value.density;
          if (density) {
            const ids = density.convertedBlockIds;
            const idList = ids.length === 0 ? "无" : `${ids.slice(0, 8).join(", ")}${ids.length > 8 ? `…（共 ${ids.length}）` : ""}`;
            planNotes.push(`自动密度（auto-column stat，用户已批准）：转换 ${ids.length} 个全宽资料块 → ${idList}；页数 ${density.pagesBefore}→${density.pagesAfter}；band-only 浪费 ${density.bandOnlyWasteBefore}→${density.bandOnlyWasteAfter}；skipped ${density.skipped.length}${density.skipped.length > 0 ? `（${density.skipped.map((entry) => `${entry.blockId}:${entry.reason}`).join("；")}）` : ""}。`);
          } else if (planResult.value.densityError) {
            planNotes.push(`自动密度未启用（回退基础 plan，页面仍可编译）：${planResult.value.densityError}`);
          } else {
            planNotes.push("自动密度：未启用（autoColumnStats=false）。");
          }
          planNotes.push(M3_REFERENCE_NOTE);
          source = latexSource;
        } catch (error) {
          source = renderFlow(project, { includeComments: true });
          latexSource = source;
          legacySource = source;
          setDocumentPlan(null);
          setDocumentPlanProject(null);
          setDocumentPlanDiagnostics([]);
          planNotes.push(`FALLBACK：页面计划渲染失败，已回退旧排版：${error instanceof Error ? error.message : String(error)}`);
        }
      } else {
        source = renderFlow(project, { includeComments: true });
        legacySource = source;
        setDocumentPlan(null);
        setDocumentPlanProject(null);
        setDocumentPlanDiagnostics([]);
        planNotes.push(`栏流：${columnFlowLabel}；legacy fallback 使用同一栏流。`);
        planNotes.push(`FALLBACK：未使用页面计划（旧排版）：${planResult.error}`);
      }
      let planLog = planNotes.join("\n");
      setLatexSource(latexSource || source);
      let compiledPdf: string | null = null;
      if ("__TAURI_INTERNALS__" in window) {
        let result: CompileResult | null = null;
        {
          try {
            result = await invoke<CompileResult>("compile_latex", { source, assets: project.assets, theme: projectTheme(project), runtimeId: selectedRuntimeId });
          } catch (error) {
            // A project edit during compilation aborts this run before any fallback.
            if (revision !== projectRevision.current) return null;
            if (!usedPlan || String(error).includes("DND-MISSING-SIMHEI")) throw error;
            // The planned backend failed inside LaTeX: recompile with the legacy
            // flow source and surface the fallback instead of failing the run.
            result = await invoke<CompileResult>("compile_latex", { source: legacySource, assets: project.assets, theme: projectTheme(project), runtimeId: selectedRuntimeId });
            setDocumentPlan(null);
            setDocumentPlanProject(null);
            setDocumentPlanDiagnostics([]);
            planNotes.push(`FALLBACK：页面计划编译失败，已用旧排版重新编译：${error instanceof Error ? error.message : String(error)}`);
            setLatexSource(legacySource);
          }
        }
        if (revision !== projectRevision.current) return null;
        if (!result) throw new Error("编译流程没有返回结果");
        compiledPdf = result.pdfDataUrl;
        setPdfDataUrl(compiledPdf);
        const counts = result.overflow;
        const overflowNotice = counts
          ? counts.horizontal || counts.vertical ? `成品 PDF 溢出：横向 ${counts.horizontal} 处，纵向 ${counts.vertical} 处。` : ""
          : "成品 PDF 溢出统计不可用。";
        let imageWarnings: string[] = [];
        if (project.chapters.some(ch => ch.blocks.some(b => b.type === "image" && resolveImageLayout(b).positionMode === "absolute"))) {
          try {
            const { inspectImageOverlap } = await import("./imageOverlap");
            imageWarnings = await inspectImageOverlap(compiledPdf, project);
          } catch {
            imageWarnings = ["绝对定位图片的遮挡检查未完成，请查看成品 PDF。"];
          }
          if (revision !== projectRevision.current) return null;
          planNotes.push(...imageWarnings);
        }
        if (!counts) planNotes.push(overflowNotice);
        planLog = planNotes.join("\n");
        setCompileLog([result.log, "", planLog].filter(Boolean).join("\n"));
        const notices = [overflowNotice, imageWarnings.length ? `图片检查：${imageWarnings[0]}` : ""].filter(Boolean);
        setNotice(notices.length ? `PDF 编译完成。${notices.join(" ")}（详见编译日志）` : "PDF 编译完成，预览已更新");
      } else {
        const browserHeadline = "已生成 LaTeX 源码。浏览器模式不编译 PDF；请在桌面版编译，或导出后使用 XeLaTeX。";
        setCompileLog([browserHeadline, "", planLog].join("\n"));
        setNotice(usedPlan ? "LaTeX 已生成（含页面计划）；浏览器模式未编译 PDF" : "LaTeX 已生成；浏览器模式未编译 PDF");
      }
      setCompileStatus("ready");
      setShowPreview(true);
      return compiledPdf;
    } catch (error) {
      if (revision !== projectRevision.current) return null;
      setCompileLog(error instanceof Error ? error.message : String(error));
      setCompileStatus("error");
      if (String(error).includes("DND-MISSING-SIMHEI")) {
        setMissingHeadingFont("install");
        setNotice("当前编译环境缺少中文标题所需的黑体");
      } else setNotice("编译失败，请查看编译日志");
      return null;
    } finally {
      compileInFlight.current = false;
    }
  }

  /**
   * Save the compiled PDF through the native save dialog.
   *
   * Exporting needs a PDF compiled from the current project state. When no
   * preview exists yet the editor compiles first and saves only when that run
   * produces a PDF; a browser build cannot compile, so it explains the
   * requirement instead of writing a broken file. Browsers fall back to a
   * download when the native dialog is unavailable.
   */
  async function handleExportPdf(): Promise<void> {
    if (exportingPdf) return;
    if (compileStatus === "working") {
      setNotice("正在编译当前内容，请稍后再导出 PDF。");
      return;
    }
    setExportingPdf(true);
    try {
      let dataUrl = pdfDataUrl;
      if (!dataUrl) {
        setNotice("尚未编译当前内容，正在编译后再导出 PDF…");
        dataUrl = (await compile()) ?? "";
        if (!dataUrl) {
          setNotice("导出 PDF 失败：请先成功编译项目（桌面版需要 XeLaTeX 与 latexmk）。");
          return;
        }
      }
      const bytes = pdfDataUrlToBytes(dataUrl);
      if (!bytes) {
        setNotice("PDF 数据无效，无法导出。");
        return;
      }
      const suggested = `${safeFileName(project.title || "dnd-project")}.pdf`;
      // Hand the bytes to the native writer directly: it already accepts a
      // Uint8Array, and a Blob round-trip would copy the whole PDF again.
      const result = await saveFileAs(bytes, suggested);
      if (result.status === "cancelled") return;
      if (result.status === "unsupported") {
        downloadBlob(new Blob([bytes], { type: "application/pdf" }), suggested);
        setNotice("浏览器模式：PDF 已下载");
        return;
      }
      setNotice(`已导出 PDF：${result.path}`);
    } catch (error) {
      setNotice(error instanceof Error ? `导出 PDF 失败：${error.message}` : "导出 PDF 失败");
    } finally {
      setExportingPdf(false);
    }
  }

  async function saveExport(bytes: Uint8Array, suggested: string, mime: string, label: string): Promise<void> {
    try {
      const result = await saveFileAs(bytes, suggested);
      if (result.status === "cancelled") return;
      if (result.status === "unsupported") {
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        downloadBlob(new Blob([buffer], { type: mime }), suggested);
        setNotice(`浏览器模式：${label}已下载`);
        return;
      }
      setNotice(`已导出${label}：${result.path}`);
    } catch (error) {
      setNotice(error instanceof Error ? `导出${label}失败：${error.message}` : `导出${label}失败`);
    }
  }

  async function handleExportLatexSource(): Promise<void> {
    if (exportingSource) return;
    setExportingSource(true);
    try {
      const bytes = await buildLatexSourceArchive(project);
      await saveExport(bytes, `${safeFileName(project.title || "dnd-project")}-latex.zip`, "application/zip", " LaTeX 源码包");
    } finally {
      setExportingSource(false);
    }
  }



  function checkProject(): void {
    setValidationIssues(validationErrors);
    setShowValidation(true);
    if (validationErrors.length) {
      setCompileLog(validationErrors.join("\n"));
      setNotice(`发现 ${validationErrors.length} 个项目问题，请查看编译日志`);
      return;
    }
    setCompileLog("项目结构校验通过。\n可以安全编译当前内容。 ");
    setNotice("项目校验通过");
  }

  /**
   * Modal panels and the recovery banner, shared by the welcome screen and the
   * editor so a dialog can be opened from either surface.
   */
  function renderDialogs(): React.ReactNode {
    return <>
      {showGlobalSettings && <GlobalSettingsPanel project={project} close={() => setShowGlobalSettings(false)} update={(settings) => commit({ ...project, settings: { ...project.settings, ...settings } })} updateMetadata={updateProjectMetadata} openFrontMatter={openFrontMatter} />}
      {missingHeadingFont && <div className="settings-backdrop"><section className="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="missing-heading-title">
        <h2 id="missing-heading-title">{missingHeadingFont === "install" ? "请先补装黑体（SimHei）" : "为当前项目使用替代标题字体？"}</h2>
        {missingHeadingFont === "install" ? <>
          <p>打开 Windows 设置，搜索“可选功能”，添加“简体中文补充字体”。安装完成后重新编译。</p>
          <div className="confirm-actions">
            <button className="secondary-button" onClick={() => setMissingHeadingFont("substitute")}>拒绝补装</button>
            <button className="secondary-button" onClick={() => setMissingHeadingFont(null)}>返回编辑</button>
            <button autoFocus className="primary-button" onClick={() => { setMissingHeadingFont(null); void compile(); }}>已补装，重新编译</button>
          </div></> : <>
          <p>缺少黑体时使用 Noto Sans SC Bold 排印中文标题，换行可能变化。此选择随项目保存，黑体可用时优先使用黑体。</p>
          <div className="confirm-actions">
            <button autoFocus className="secondary-button" onClick={() => setMissingHeadingFont(null)}>取消</button>
            <button className="primary-button" onClick={() => {
              commit({ ...project, settings: { ...project.settings, allowMissingSimHeiSubstitute: true } });
              setNotice("已为当前项目启用缺黑体替代，可重新编译");
            }}>确认用于当前项目</button>
          </div></>}
      </section></div>}
      {showChapterSettings && chapter && <ChapterSettingsPanel chapter={chapter} close={() => setShowChapterSettings(false)} setLocked={(value) => updateChapterFlags({ locked: value })} setDeleteProtected={(value) => updateChapterFlags({ deleteProtected: value })} />}
      {showEnvironment && <EnvironmentPanel state={environmentState} environment={latexEnvironment} error={environmentError} installHint={environmentInstallHint} check={checkEnvironment} close={() => setShowEnvironment(false)} openGuide={() => setShowEnvironmentGuide(true)} runtimeCatalog={runtimeCatalog} selectedRuntimeId={selectedRuntimeId} selectRuntime={selectRuntime} installRuntime={installRuntime} installProgress={runtimeInstallProgress} installError={runtimeInstallError} installing={runtimeInstalling} extendedJob={extendedJob} startExtendedJob={startExtendedJob} />}
      {extendedJob.stage === "ready" && selectedRuntimeId !== "bundled-extended-texlive-2025" && !extendedPromptDismissed && !showEnvironment && <div className="recovery-banner" role="status"><span><Check size={14} />增强运行时已就绪。</span><button type="button" onClick={() => setShowEnvironment(true)}>查看并切换</button><button type="button" className="recovery-dismiss" aria-label="关闭增强运行时提示" onClick={() => setExtendedPromptDismissed(true)}>关闭</button></div>}
      {showEnvironmentGuide && <EnvironmentGuide close={() => setShowEnvironmentGuide(false)} openExternal={openExternalUrl} />}
      {recoveryProject && <div className="recovery-banner" role="status"><span><Save size={14} />发现上一份本地项目备份。</span><button type="button" onClick={restoreRecovery}>恢复</button><button type="button" className="recovery-dismiss" onClick={() => { void clearProjectBackupAsync(); setRecoveryProject(null); }}>忽略</button></div>}
      {showValidation && <div className="settings-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowValidation(false); }}><section className="settings-dialog validation-dialog" role="dialog" aria-modal="true" aria-labelledby="validation-title"><div className="settings-dialog-head"><div><span className="eyebrow">项目校验</span><h2 id="validation-title">{validationIssues.length ? `发现 ${validationIssues.length} 个问题` : "项目结构正常"}</h2></div><button type="button" className="dialog-close" onClick={() => setShowValidation(false)} aria-label="关闭项目校验"><X size={17} /></button></div>{validationIssues.length ? <ul className="validation-list">{validationIssues.map((error, index) => { const target = validationTarget(project, error); return <li key={`${error}-${index}`}><CircleAlert size={14} /><span>{error}</span>{target && <button type="button" className="validation-jump" onClick={() => { setShowValidation(false); if (target.blockId) navigateToValidationBlock(target.chapterId, target.blockId); else navigateToChapter(target.chapterId); }}>定位</button>}</li>; })}</ul> : <p className="validation-success"><Check size={17} />章节、内容块、表格和图片资源引用均通过校验。</p>}<div className="confirm-actions"><button type="button" className="primary-button" onClick={() => setShowValidation(false)}>完成</button></div></section></div>}
      {chapterToDelete && <div className="settings-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setChapterToDelete(null); }}><section className="settings-dialog confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="delete-chapter-title"><div className="settings-dialog-head"><div><span className="eyebrow">删除章节</span><h2 id="delete-chapter-title">确认删除“{chapterToDelete.title}”？</h2></div><button type="button" className="dialog-close" onClick={() => setChapterToDelete(null)} aria-label="取消删除"><X size={17} /></button></div><p className="form-help">章节中的正文、组件和图片引用会从当前项目中移除。该操作可以使用撤销恢复。</p><div className="confirm-actions"><button type="button" className="secondary-button" onClick={() => setChapterToDelete(null)}>取消</button><button type="button" className="danger-button" onClick={confirmRemoveChapter}>删除章节</button></div></section></div>}
      {chapterCreatorOpen && <ChapterCreator close={() => setChapterCreatorOpen(false)} create={createChapter} />}
    </>;
  }

  const menus: MenuDefinition[] = [
    {
      label: "项目",
      items: [
        { kind: "item", label: "新建项目…", shortcut: "Ctrl+N", onSelect: () => void handleNewProject() },
        { kind: "item", label: "打开项目…", shortcut: "Ctrl+O", onSelect: () => void handleOpenFromDisk() },
        { kind: "item", label: "打开入门示例", onSelect: handleOpenStarter },
        { kind: "separator" },
        { kind: "item", label: projectPath ? "保存" : "保存…", shortcut: "Ctrl+S", disabled: savingToDisk, onSelect: () => void handleSaveProject(false) },
        { kind: "item", label: "另存为…", shortcut: "Ctrl+Shift+S", disabled: savingToDisk, onSelect: () => void handleSaveProject(true) },
        { kind: "separator" },
        { kind: "item", label: "导出 PDF…", disabled: exportingPdf || compileStatus === "working", onSelect: () => void handleExportPdf() },
        { kind: "item", label: "导出 LaTeX 源码包…", disabled: exportingSource, onSelect: () => void handleExportLatexSource() },
        { kind: "separator" },
        { kind: "item", label: "回到欢迎页", onSelect: () => { void flushAutosave(); setShowWelcome(true); } },
      ],
    },
    {
      label: "设置",
      items: [
        { kind: "item", label: "全局设置…", onSelect: () => setShowGlobalSettings(true) },
        { kind: "separator" },
        { kind: "item", label: "编译预览", shortcut: "Ctrl+Enter", disabled: compileStatus === "working", onSelect: () => void compile() },
        { kind: "item", label: "检查项目", onSelect: checkProject },
        { kind: "item", label: "环境检查…", onSelect: openEnvironment },
      ],
    },
  ];

  if (showWelcome) {
    return (
      <div className="app-shell">
        <header className="topbar is-welcome">
          <div className="brand-lockup">
            <img className="brand-mark" src={brandIcon} alt="" />
            <div>
              <strong>D&D模组编辑器</strong>
              <span>D&D Module Studio</span>
            </div>
          </div>
          <MenuBar menus={menus} />
        </header>
        <WelcomeScreen
          desktop={isDesktop()}
          environmentLabel={environmentState === "unsupported" ? "浏览器模式：不编译 PDF" : environmentState === "checking" ? "正在检查编译环境…" : environmentState === "ready" ? "编译环境就绪（XeLaTeX + latexmk）" : environmentState === "missing" || environmentState === "error" ? "编译环境不完整，可先编辑后安装" : "尚未检查编译环境"}
          environmentReady={environmentState === "ready" || environmentState === "unsupported"}
          environmentTone={environmentState === "ready" ? "ready" : environmentState === "checking" ? "checking" : environmentState === "missing" || environmentState === "error" ? "warning" : "unknown"}
          lastProjectTitle={lastLocalProject?.title ?? null}
          onNewProject={() => void handleNewProject()}
          onOpenProject={() => void handleOpenFromDisk()}
          onOpenStarter={handleOpenStarter}
          onResumeLast={handleResumeLast}
          onOpenEnvironment={openEnvironment}
        />
        <input ref={fileInput} className="hidden-input" type="file" accept=".dndproj,.zip,.json" onChange={(event) => void handleImport(event.target.files?.[0])} />
        {notice && <div className="app-notice" role="status"><CircleAlert size={14} />{notice}<button type="button" className="icon-button" aria-label="关闭提示" onClick={() => setNotice("")}><X size={13} /></button></div>}
        {renderDialogs()}      </div>
    );
  }

  return (
    <RichTextToolbarProvider>
      <div className="app-shell">
      <header className="topbar">
        <div className="brand-lockup">
          <img className="brand-mark" src={brandIcon} alt="" />
          <div>
            <strong>D&D模组编辑器</strong>
            <span>D&D Module Studio</span>
          </div>
        </div>
        <MenuBar menus={menus} />
        <div className="topbar-center">
          <span className="project-name">{project.title}</span>
          <span className={`save-indicator ${savedLocally ? "" : "session-only"}`} title={autosaveError || undefined}><Save size={13} /> {saving ? "保存中…" : autosaveError ? `自动保存失败：${autosaveError}` : savedLocally ? `已自动保存 ${lastSavedAt?.toLocaleTimeString() ?? ""}` : "有未保存更改"}</span>
        </div>
        <div className="topbar-actions">
          <IconButton icon={Undo2} label="撤销" onClick={undo} disabled={history.past.length === 0} />
          <IconButton icon={Redo2} label="重做" onClick={redo} disabled={history.future.length === 0} />
          <span className="topbar-divider" />
          <button className={`secondary-button validation-button ${validationErrors.length ? "has-errors" : "is-valid"}`} onClick={checkProject}><Check size={15} /> {validationErrors.length ? `检查项目（${validationErrors.length}）` : "项目正常"}</button>
          <button className="primary-button" onClick={() => void compile()} disabled={compileStatus === "working"}><MonitorDown size={16} /> {compileStatus === "working" ? "编译中…" : "编译预览"}</button>
        </div>
        <input ref={fileInput} className="hidden-input" type="file" accept=".dndproj,.zip,.json" onChange={(event) => void handleImport(event.target.files?.[0])} />
      </header>

      <div className="workspace" onPointerDown={(event) => {
        if (!inspectorPinned && !(event.target as HTMLElement).closest('.inspector-shell, .content-block, .editor-toolbar')) setInspectorOpen(false);
      }}>
        <aside className={`sidebar ${sidebarCollapsed ? "is-collapsed" : ""}`}>
          <div className="sidebar-head">
            {!sidebarCollapsed && <><span className="eyebrow">项目结构</span><IconButton icon={PanelLeftClose} label="收起导航" onClick={() => setSidebarCollapsed(true)} /></>}
            {sidebarCollapsed && <IconButton icon={PanelLeftOpen} label="展开导航" onClick={() => setSidebarCollapsed(false)} />}
          </div>
          {!sidebarCollapsed && <>
            <div className="project-tree">
              <div className="tree-root"><ChevronDown size={14} /><BookOpen size={15} /><span>{project.title}</span></div>
              <div className="chapter-list">
                {project.chapters.map((candidate) => {
                  const kind = chapterKind(candidate);
                  const fixedFirst = kind === "frontMatter";
                  const chapterHeadings = candidate.blocks.filter((block): block is HeadingBlock => block.type === "heading");
                  const tree = buildHeadingTree(chapterHeadings);
                  const expanded = expandedChapters.has(candidate.id);
                  return (
                    <div key={candidate.id} data-chapter-kind={kind} data-chapter-locked={candidate.locked ? "true" : undefined} data-chapter-delete-protected={candidate.deleteProtected ? "true" : undefined} className={`chapter-entry ${candidate.id === chapter?.id ? "is-selected" : ""} ${validationIssues.some((error) => validationTarget(project, error)?.chapterId === candidate.id) ? "has-validation-error" : ""}`}>
                      <div className="chapter-row">
                        {tree.length > 0 ? <button type="button" className="tree-toggle" aria-label={expanded ? "收起本章标题" : "展开本章标题"} aria-expanded={expanded} onClick={(event) => { event.stopPropagation(); setExpandedChapters((current) => { const next = new Set(current); if (next.has(candidate.id)) next.delete(candidate.id); else next.add(candidate.id); return next; }); }}>{expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button> : <span className="tree-toggle-spacer" />}
                        <button className="chapter-button" title={fixedFirst ? "“序”固定位于全文最前，不能删除、复制或移动" : undefined} onClick={() => navigateToChapter(candidate.id)}>
                          <span className="chapter-label"><span>{validationIssues.some((error) => validationTarget(project, error)?.chapterId === candidate.id) && <b className="chapter-validation-mark" aria-label="本章存在校验问题">⚠</b>}{candidate.title}</span>{candidate.english && <small>{candidate.english}</small>}</span>
                          {candidate.locked && <span className="chapter-flag chapter-flag-locked" title="已锁定" aria-hidden="true"><Lock size={11} /></span>}
                          {candidate.deleteProtected && <span className="chapter-flag chapter-flag-protected" title="删除保护" aria-hidden="true"><Ban size={11} /></span>}
                        </button>
                      </div>
                      {expanded && tree.length > 0 && <HeadingTreeView items={tree} expanded={expandedHeadings} toggle={(id) => setExpandedHeadings((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; })} activeId={selectedBlockId} onSelect={(heading) => navigateToHeading(candidate.id, heading.id)} />}
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="sidebar-bottom">
              <button className="sidebar-action" onClick={() => setChapterCreatorOpen(true)}><Plus size={15} /> 新建章节</button>
              <button className="sidebar-action" onClick={copyChapter} disabled={!chapter || chapterKind(chapter) === "frontMatter"}><Copy size={14} /> 复制当前章节</button>
              <button className="sidebar-action" onClick={() => reorderChapter(-1)} disabled={!chapter || !canMoveChapter(project.chapters, chapter.id, -1)}><ArrowUp size={14} /> 上移当前章节</button>
              <button className="sidebar-action" onClick={() => reorderChapter(1)} disabled={!chapter || !canMoveChapter(project.chapters, chapter.id, 1)}><ArrowDown size={14} /> 下移当前章节</button>
              <button className="sidebar-action muted" onClick={removeChapter} disabled={project.chapters.length <= 1 || !chapter || !canDeleteChapter(chapter)} title={chapter && !canDeleteChapter(chapter) ? "该章节已开启删除保护" : undefined}><Trash2 size={14} /> 删除当前章节</button>
            </div>
          </>}
        </aside>

        <main className="main-column">
          <div className="editor-toolbar">
            <div className="toolbar-group">
              <span className="toolbar-label">插入</span>
              <IconButton icon={FileText} label="插入正文段落" disabled={locked} onClick={() => insertBlock({ id: createId("paragraph"), type: "paragraph", text: "" })} />
              <IconButton icon={HeadingIcon} label="插入标题" disabled={locked} onClick={() => insertBlock({ id: createId("heading"), type: "heading", level: 2, text: "新标题" })} />
              <IconButton icon={LayoutTemplate} label="插入提示框" disabled={locked} onClick={() => insertBlock({ id: createId("callout"), type: "callout", variant: "readAloud", title: "朗读文本", text: "", span: "column", placement: "here" })} />
              <IconButton icon={Table2} label="插入表格" disabled={locked} onClick={() => insertBlock(emptyTable())} />
              <IconButton icon={List} label="插入列表块" title="插入独立的结构化列表块；在文字中创建列表请使用下方的文本列表格式" disabled={locked} onClick={() => insertBlock({ id: createId("list"), type: "list", ordered: false, items: ["输入列表项目"] })} />
              <IconButton icon={Swords} label="插入生物资料块" disabled={locked} onClick={() => insertBlock(newCreature())} />
              <IconButton icon={ImagePlus} label="插入图片" disabled={locked} onClick={() => imageInput.current?.click()} />
              <IconButton icon={Minus} label="插入分隔线" disabled={locked} onClick={() => insertBlock({ id: createId("divider"), type: "divider" })} />
              <IconButton icon={FilePlus2} label="插入分页" disabled={locked} onClick={() => insertBlock({ id: createId("page"), type: "pageBreak" })} />
              <input ref={imageInput} className="hidden-input" type="file" accept="image/png,image/jpeg,image/jpg,application/pdf" onChange={(event) => handleImage(event.target.files?.[0])} />
            </div>
            <div className="toolbar-group toolbar-right">
              <button className={`view-toggle ${showPreview ? "is-active" : ""}`} onClick={() => setShowPreview((current) => !current)}><MonitorDown size={15} /> 预览</button>
              <button className={`view-toggle ${showLatex ? "is-active" : ""}`} onClick={() => setShowLatex((current) => !current)}><Braces size={15} /> LaTeX</button>
              <span className={`compile-pill ${compileStatus}`}><span className="status-dot" />{compileStatus === "working" ? "编译中" : compileStatus === "ready" ? "已生成" : compileStatus === "error" ? "需要检查" : "未编译"}</span>
            </div>
          </div>
          <RichTextToolbar disabled={locked} />

          <div className={`content-stage ${showPreview ? "with-preview" : ""}`}>
            <section className="editor-pane">
              <div className="editor-heading-row">
                <fieldset className="editor-heading-fields chapter-edit-fieldset" disabled={locked}>
                  <span className="eyebrow">{chapter ? chapterKindLabels[chapterKind(chapter)] : "当前章节"}</span>
                  <AutoGrowTextarea className="chapter-title-input" ariaLabel="章节标题" value={chapter?.title ?? ""} onChange={(value) => updateChapter((current) => ({ ...current, title: value }))} />
                  <AutoGrowTextarea className="chapter-english-input" ariaLabel="章节英文副标题" value={chapter?.english ?? ""} placeholder="English chapter subtitle（可选）" onChange={(value) => updateChapter((current) => ({ ...current, english: value }))} />
                  {chapter && chapterKind(chapter) !== "frontMatter" && <AutoGrowTextarea className="chapter-toc-input" ariaLabel="目录显示标题" value={chapter.tocTitle ?? ""} placeholder="目录显示标题（可选，留空使用章节标题）" onChange={(value) => updateChapter((current) => ({ ...current, tocTitle: value || undefined }))} />}
                </fieldset>
                <button className="settings-button" onClick={() => setShowChapterSettings(true)}><Settings2 size={15} /> 章节设置</button>
              </div>
              {locked && <p className="chapter-locked-note" role="status"><Lock size={13} /> 当前章节已锁定，编辑区只读；可在“章节设置”中解锁。</p>}
              <fieldset className="chapter-edit-fieldset" disabled={locked}>
                {chapter && chapterKind(chapter) === "chapter" && <ImageAssetField className="chapter-header-image" label="章节大图" description="显示在章节标题下方，作为本章的开场插图；默认无图。" assets={project.assets} value={chapter.openingImageAssetId} onChange={setChapterImage} onUpload={uploadChapterImage} previewAlt="章节大图预览" />}
                {chapter && chapterKind(chapter) === "frontMatter" && <FrontMatterMetadata project={project} update={updateProjectMetadata} updateCover={(assetId) => commit({ ...project, coverImageAssetId: assetId })} uploadCover={uploadCover} inlineEnglish={project.settings.titleInlineEnglish === true} updateInlineEnglish={(value) => commit({ ...project, settings: { ...project.settings, titleInlineEnglish: value } })} showAuthor={project.settings.showTitleAuthor !== false} updateShowAuthor={(value) => commit({ ...project, settings: { ...project.settings, showTitleAuthor: value } })} showVersion={project.settings.showTitleVersion !== false} updateShowVersion={(value) => commit({ ...project, settings: { ...project.settings, showTitleVersion: value } })} />}
                <div className="block-editor">
                  {chapter?.blocks.map((block) => <BlockEditor key={block.id} block={block} selected={block.id === selectedBlockId} project={project} locked={locked}
                    drag={{
                      dragActive: Boolean(draggedBlockId) && !locked,
                      dragging: draggedBlockId === block.id,
                      dropHint: blockDropTarget?.id === block.id ? (blockDropTarget.after ? "after" : "before") : null,
                      canDrag: block.type !== "toc" && !locked,
                      onDragStart: () => { setSelectedBlockId(block.id); setDraggedBlockId(block.id); setBlockDropTarget(null); },
                      onDragOver: (after) => setBlockDropTarget((current) => current && current.id === block.id && current.after === after ? current : { id: block.id, after }),
                      onDrop: () => { if (draggedBlockId && draggedBlockId !== block.id) moveBlockTo(draggedBlockId, block.id, blockDropTarget?.after ?? false); setDraggedBlockId(null); setBlockDropTarget(null); },
                      onDragEnd: () => { setDraggedBlockId(null); setBlockDropTarget(null); },
                      onPointerDragStart: (event) => beginPointerDrag(block.id, event),
                    }}
                    select={() => revealBlockInPreview(block.id)} update={(mutator) => updateBlock(block.id, mutator)} />)}
                  <button className="add-block-hint" onClick={() => insertBlock({ id: createId("paragraph"), type: "paragraph", text: "" })}><Plus size={15} /> {chapter && chapterKind(chapter) === "frontMatter" ? "在目录前添加内容" : "在章节末尾添加内容"}</button>
                </div>
              </fieldset>
            </section>
            {showPreview && <ResizablePreview><PreviewPane chapter={chapter} close={() => setShowPreview(false)} selectChapter={(id, blockId) => { setChapterId(id); setSelectedBlockId(blockId ?? null); if (blockId) window.requestAnimationFrame(() => { const target = [...document.querySelectorAll<HTMLElement>(".editor-pane [data-block-id]")].find((node) => node.dataset.blockId === blockId); target?.scrollIntoView?.({ block: "center" }); }); }} project={project} latexSource={latexSource} pdfPreviewUrl={pdfPreviewUrl} compileLog={compileLog} showLatex={showLatex} documentPlan={documentPlan} documentPlanProject={documentPlanProject} documentPlanDiagnostics={documentPlanDiagnostics} /></ResizablePreview>}
          </div>
        </main>

        {inspectorOpen && (selectedBlock || inspectorPinned) && <div className={`inspector-shell ${inspectorPinned ? "is-pinned" : "is-floating"}`} role="complementary" aria-label="内容块属性">
          <div className="inspector-controls"><button type="button" aria-pressed={inspectorPinned} onClick={() => setInspectorPinned(!inspectorPinned)}>{inspectorPinned ? "取消钉住" : "钉住属性面板"}</button><button type="button" aria-label="关闭属性面板" onClick={() => setInspectorOpen(false)}><X size={16} /></button></div>
        <p className="inspector-compact-note">窗口较窄，钉住面板暂以浮层显示；关闭后可查看完整预览。</p><Inspector block={selectedBlock} project={project} locked={locked} update={(mutator) => selectedBlock && updateBlock(selectedBlock.id, mutator)} move={(direction) => selectedBlock && moveBlock(selectedBlock.id, direction)} duplicate={() => selectedBlock && duplicateBlock(selectedBlock.id)} remove={() => selectedBlock && deleteBlock(selectedBlock.id)} canMoveUp={Boolean(selectedBlock && chapter && chapter.blocks.findIndex((block) => block.id === selectedBlock.id) > 0)} canMoveDown={Boolean(selectedBlock && chapter && chapter.blocks.findIndex((block) => block.id === selectedBlock.id) < (chapter.blocks.length - 1))} /></div>}
      </div>
      {renderDialogs()}
      {notice && <div className="app-notice" role="status">{notice}<button type="button" aria-label="关闭提示" onClick={() => setNotice("")}>×</button></div>}
      </div>
    </RichTextToolbarProvider>
  );
}

interface BlockDragProps {
  /** Any card is being dragged in the current chapter. */
  dragActive: boolean;
  /** This card is the drag source. */
  dragging: boolean;
  /** Where this card would receive the dragged block. */
  dropHint: "before" | "after" | null;
  /** False for the generated contents block and locked chapters. */
  canDrag: boolean;
  onDragStart: () => void;
  onDragOver: (after: boolean) => void;
  onDrop: () => void;
  onDragEnd: () => void;
  /** Begin pointer/mouse dragging from the handle (WebView2-safe path). */
  onPointerDragStart: (event: ReactPointerEvent<HTMLElement>) => void;
}

/** One editable block card; dragging reorders it inside the current chapter. */
function BlockEditor({ block, selected, project, locked, select, update, drag }: { block: Block; selected: boolean; project: Project; locked: boolean; select: () => void; update: (mutator: (block: Block) => Block) => void; drag: BlockDragProps }) {
  const classes = `content-block ${selected ? "is-selected" : ""} block-${block.type}${drag.dragging ? " is-dragging" : ""}${drag.dropHint ? ` drop-${drag.dropHint}` : ""}`;
  const a11y = blockEditorA11y(block, select);
  let content: ReactNode;
  let extraClass = "";
  if (block.type === "paragraph") {
    content = <RichTextField block={block} field="text" update={update} placeholder="输入正文……" collapsible formattingOverlay />;
  } else if (block.type === "heading") {
    const level = safeHeadingLevel(block.level);
    content = <><div className="heading-level">H{level}</div><div className="heading-editor-fields"><RichTextField block={block} field="text" update={update} className={`heading-input level-${level}`} /><RichTextField block={block} field="english" update={update} className="heading-english-input" ariaLabel="标题英文副标题" placeholder="English heading subtitle（可选）" /></div></>;
  } else if (block.type === "callout") {
    extraClass = ` callout-preview ${block.variant}`;
    content = <><CalloutMarkers marker={resolveCalloutMarker(block)} /><RichTextField block={block} field="title" update={update} className="callout-title-input" /><RichTextField block={block} field="text" update={update} defaultBold={block.variant === "readAloud" && projectTheme(project) === "storm-isle"} placeholder="输入提示框内容……" collapsible formattingOverlay /><span className="block-chip">{block.span === "full" ? "跨栏" : "单栏"}</span></>;
  } else if (block.type === "list") {
    extraClass = " list-block-editor";
    content = <><ol>{block.items.map((item, index) => <li key={index}><RichTextField block={block} field={`items[${index}]`} update={update} /><button type="button" className="inline-remove" aria-label="删除列表项目" onClick={(event) => { event.stopPropagation(); update(() => ({ ...block, items: block.items.filter((_, itemIndex) => itemIndex !== index) })); }}><X size={12} /></button></li>)}</ol><div className="list-actions"><button type="button" onClick={(event) => { event.stopPropagation(); update(() => ({ ...block, items: [...block.items, "新的列表项目"] })); }}><Plus size={13} /> 添加项目</button></div></>;
  } else if (block.type === "table") {
    extraClass = " table-block";
    content = <TableEditor block={block} update={update} />;
  } else if (block.type === "statBlock") {
    extraClass = " stat-block-editor";
    if (block.sheet) {
      content = <CreatureEditor block={block} update={update} locked={locked} />;
    } else {
      content = <><button type="button" className="sidebar-action" onClick={() => update(current => current.type === "statBlock" ? convertCreature(current) : current)}>使用结构化模板</button>
      <div className="stat-editor-title"><RichTextField block={block} field="name" update={update} /><RichTextField block={block} field="english" update={update} placeholder="English name" /></div>
      <RichTextField block={block} field="creatureType" update={update} className="stat-creature-input" placeholder="生物类型、阵营" />
      <div className="stat-section-label">资料行 <button type="button" onClick={(event) => { event.stopPropagation(); update(() => ({ ...block, lines: [...block.lines, { label: "新资料", value: "" }] })); }}><Plus size={12} /> 添加</button></div>
      {block.lines.map((_line, index) => <div className="stat-editor-line" key={index}><RichTextField block={block} field={`lines[${index}].label`} update={update} ariaLabel="资料标签" /><RichTextField block={block} field={`lines[${index}].value`} update={update} ariaLabel="资料值" /><button type="button" className="stat-remove" aria-label="删除资料行" onClick={(event) => { event.stopPropagation(); update(() => ({ ...block, lines: block.lines.filter((_, lineIndex) => lineIndex !== index) })); }}><X size={12} /></button></div>)}
      <div className="stat-section-label">能力值（固定六维）</div>
      <table className="stat-ability-table">
        <thead><tr>{statAbilities(block).map((ability) => <th key={ability.label}>{ability.label}</th>)}</tr></thead>
        <tbody><tr>{statAbilities(block).map((ability, index) => <td key={ability.label}><input aria-label={`${ability.label}数值`} value={ability.value} onChange={(event) => {
          const value = event.target.value;
          update((current) => current.type === "statBlock" ? {
            ...current,
            abilities: statAbilities(current).map((entry, abilityIndex) => abilityIndex === index ? { ...entry, value } : entry),
          } : current);
        }} /></td>)}</tr></tbody>
      </table>
      <div className="stat-section-label">动作 <button type="button" onClick={(event) => { event.stopPropagation(); update(() => ({ ...block, actions: [...block.actions, { name: "新动作", text: "" }] })); }}><Plus size={12} /> 添加</button></div>
      {block.actions.map((action, index) => <div className="stat-action-editor" key={index}><select aria-label="动作类别" value={action.kind ?? "action"} onChange={(event) => update(() => ({ ...block, actions: block.actions.map((current, actionIndex) => actionIndex === index ? { ...current, kind: event.target.value as StatActionKind } : current) }))}><option value="trait">特性</option><option value="action">动作</option><option value="reaction">反应</option><option value="legendary">传奇动作</option></select><RichTextField block={block} field={`actions[${index}].name`} update={update} /><RichTextField block={block} field={`actions[${index}].text`} update={update} placeholder="动作说明" collapsible /><button type="button" className="stat-remove" aria-label="删除动作" onClick={(event) => { event.stopPropagation(); update(() => ({ ...block, actions: block.actions.filter((_, actionIndex) => actionIndex !== index) })); }}><X size={12} /></button></div>)}
    </>;
    }
  } else if (block.type === "image") {
    const asset = project.assets.find((candidate) => candidate.id === block.assetId);
    const settings = resolveImageLayout(block);
    const isPdf = asset?.mimeType === "application/pdf";
    extraClass = ` image-block-editor ${settings.positionMode === "absolute" ? "is-page-positioned" : ""}`;
    content = <>{asset ? isPdf ? <div className="pdf-asset-placeholder"><FileImage size={24} /><span>PDF 图片资源</span></div> : <img src={asset.dataUrl} alt={block.altText} /> : <div className="missing-image"><ImagePlus size={20} />图片资源缺失</div>}<div className="image-meta"><span>{imageLayoutLabel(block.layout)}</span><span>{settings.positionMode === "absolute" ? `页面 ${settings.pageXmm}×${settings.pageYmm} mm` : `${settings.scalePercent}% · ${settings.offsetXmm}/${settings.offsetYmm} mm`}</span>{block.caption && <span>{block.caption}</span>}</div></>;
  } else if (block.type === "toc") {
    extraClass = " toc-block-editor";
    content = <><div className="toc-block-head"><BookOpen size={15} /><strong>目录</strong><span className="block-chip">自动生成</span></div><p className="form-help">目录由“序”自动生成并固定在本章末尾，条目随正文章节与附录更新，无需手动填写。</p></>;
  } else if (block.type === "pageBreak") {
    content = <div className="page-break-line"><span>分页</span></div>;
  } else {
    const divider = resolveDivider(block);
    content = <><DividerPreview block={block} /><span className="divider-caption">{dividerColors[divider.color]?.label ?? dividerColors.gold.label} · {divider.thicknessPt}pt · {dividerStyles[divider.style]?.label ?? dividerStyles.solid.label}</span></>;
  }
  return <div className={`${classes}${extraClass}`} {...a11y} data-block-id={block.id}
    onDragOver={(event) => {
      if (!drag.dragActive || !drag.canDrag) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      const rect = event.currentTarget.getBoundingClientRect();
      drag.onDragOver(event.clientY > rect.top + rect.height / 2);
    }}
    onDrop={(event) => {
      if (!drag.dragActive || !drag.canDrag) return;
      event.preventDefault();
      drag.onDrop();
    }}
  >
    {/* The handle is the only drag source: textareas/inputs keep normal text selection. */}
    <span
      className="block-drag-handle"
      data-drag-handle=""
      role="button"
      aria-label="拖动排序"
      aria-disabled={!drag.canDrag}
      title={drag.canDrag ? "按住手柄拖动排序" : "目录或锁定章节不可拖动"}
      onMouseDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => drag.onPointerDragStart(event)}
      onClick={(event) => event.stopPropagation()}
    ><GripVertical size={14} /></span>
    {content}
  </div>;
}

/**
 * Editor representation of a divider.
 *
 * The editing surface deliberately does not fake the fade: it draws a flat rule in
 * the chosen colour and weight and states the chosen style as text, so what is
 * shown is never a different style from what will be exported. The paper preview
 * below renders the real fade.
 */
function DividerPreview({ block }: { block: DividerBlock }) {
  const { color, thicknessPt } = resolveDivider(block);
  const hex = cssDividerHex(color);
  return <div className="divider-line" style={{ height: `${Math.max(1, thicknessPt * 2)}px`, background: hex }} />;
}

/** Screen approximations of the theme's divider colour tokens. */
function cssDividerHex(color: DividerColor): string {
  const colors: Readonly<Record<DividerColor, string>> = { gold: "#b79c61", wine: "#80122f", blue: "#1e4d78", ink: "#000000", sand: "#efcfb6" };
  return colors[color] ?? colors.gold;
}

/** CSS background reproducing a divider's fade for the paper preview. */
function dividerPreviewBackground(color: DividerColor, style: DividerStyle): string {
  const hex = cssDividerHex(color);
  switch (style) {
    case "fade-right": return `linear-gradient(90deg, ${hex} 0%, ${hex}22 100%)`;
    case "fade-left": return `linear-gradient(90deg, ${hex}22 0%, ${hex} 100%)`;
    // fade-both is "solid through the middle, fading towards both ends".
    case "fade-both": return `linear-gradient(90deg, ${hex}22 0%, ${hex} 30%, ${hex} 70%, ${hex}22 100%)`;
    default: return hex;
  }
}

function blockEditorA11y(block: Block, select: () => void): { tabIndex: number; role: "group"; "aria-label": string; onClick: () => void; onFocus: () => void } {
  return { tabIndex: 0, role: "group", "aria-label": `编辑${labelForBlock(block)}`, onClick: select, onFocus: select };
}

function TableEditor({ block, update }: { block: TableBlock; update: (mutator: (block: Block) => Block) => void }) {
  function removeColumn(column: number): void {
    if (block.headers.length <= 1) return;
    update(() => ({ ...block, headers: block.headers.filter((_, index) => index !== column), rows: block.rows.map((row) => row.filter((_, index) => index !== column)) }));
  }
  return <><div className="table-caption"><Table2 size={15} /><RichTextField block={block} field="caption" update={update} className="table-caption-input" ariaLabel="表格表题" placeholder="表题（可选，留空则不显示）" /><label className="table-span-control"><span>宽度</span><select aria-label="表格宽度" value={block.span} onChange={(event) => update(() => ({ ...block, span: event.target.value as TableBlock["span"] }))}><option value="column">单栏</option><option value="full">跨栏</option></select></label></div><table><thead><tr>{block.headers.map((header, index) => <th key={index}><div className="table-header-editor"><RichTextField block={block} field={`headers[${index}]`} update={update} /><button type="button" className="inline-remove" aria-label="删除表格列" disabled={block.headers.length <= 1} onClick={(event) => { event.stopPropagation(); removeColumn(index); }}><X size={11} /></button></div></th>)}</tr></thead><tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, columnIndex) => <td key={columnIndex}><RichTextField block={block} field={`rows[${rowIndex}][${columnIndex}]`} update={update} /></td>)}</tr>)}</tbody></table><div className="table-actions"><button className="table-add-row" onClick={(event) => { event.stopPropagation(); update(() => ({ ...block, rows: [...block.rows, block.headers.map(() => "新条目")] })); }}><Plus size={13} /> 添加一行</button><button className="table-add-row" onClick={(event) => { event.stopPropagation(); update(() => ({ ...block, headers: [...block.headers, "新列"], rows: block.rows.map((row) => [...row, "新条目"]) })); }}><Plus size={13} /> 添加一列</button></div></>;
}

/**
 * Document-wide settings: paper, theme, layout, language and contents options.
 *
 * Chapter-scoped options (lock and deletion protection) live in the chapter
 * settings dialog; project metadata and the cover belong to the “序”. The
 * metadata block here is read-only and links to the “序” so the document has a
 * single editable source.
 */
function GlobalSettingsPanel({ project, close, update, updateMetadata, openFrontMatter }: { project: Project; close: () => void; update: (settings: Partial<Project["settings"]>) => void; updateMetadata: (field: RequiredProjectField, value: string) => void; openFrontMatter: () => void }) {
  const metadataFields: Array<[string, string | undefined]> = [
    ["项目标题", project.title],
    ["项目副标题", project.subtitle],
    ["作者或制作组", project.author],
    ["版本号", project.version],
  ];
  return <div className="settings-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
    <section className="settings-dialog global-settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <div className="settings-dialog-head"><div><span className="eyebrow">设置</span><h2 id="settings-title">全局设置</h2></div><button type="button" className="dialog-close" onClick={close} aria-label="关闭全局设置"><X size={17} /></button></div>
      <section className="settings-metadata" aria-label="项目信息">
        <div className="settings-metadata-head"><strong>项目信息</strong>{project.chapters.some((candidate) => chapterKind(candidate) === "frontMatter") ? <button type="button" className="text-button" onClick={openFrontMatter}>前往“序”编辑</button> : <span className="form-help">当前无“序”，可直接编辑</span>}</div>
        {project.settings.omitFrontMatter
          ? <div className="settings-metadata-fields">{(["title", "subtitle", "author", "version"] as RequiredProjectField[]).map((field, index) => <label key={field}>{metadataFields[index][0]}<input value={project[field] ?? ""} onChange={(event) => updateMetadata(field, event.target.value)} /></label>)}</div>
          : <dl>{metadataFields.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value?.trim() ? value : <em>未填写</em>}</dd></div>)}</dl>}
        <p className="form-help">标题、副标题、作者和版本号属于项目元数据。存在“序”时可在“序”顶部编辑；删除“序”后仍可在项目设置中查看和保存。</p>
      </section>
      <div className="settings-dialog-form">
        <label>纸张<select aria-label="纸张" value={project.settings.pageSize} onChange={(event) => update({ pageSize: event.target.value as Project["settings"]["pageSize"] })}><option value="A4">A4</option><option value="letter">Letter</option></select></label>
        <label>主题<select aria-label="主题" value={project.settings.theme} disabled={project.settings.layoutMode === "source-positioned"} onChange={(event) => update({ theme: event.target.value as Project["settings"]["theme"] })}>{themeDefinitions.map((theme) => <option key={theme.id} value={theme.id} title={theme.description}>{theme.name}</option>)}</select></label>
        {project.settings.theme === "official-5e" && <label>official 布局<select aria-label="official 布局" value={project.settings.officialLayout ?? "adapted"} onChange={(event) => update({ officialLayout: event.target.value as Project["settings"]["officialLayout"] })}><option value="adapted">适配（A4 / 8.5pt）</option><option value="strict">严格（模板 Letter / 10pt）</option></select></label>}
        <label>正文语言<select aria-label="正文语言" value={project.settings.language} onChange={(event) => update({ language: event.target.value as Project["settings"]["language"] })}><option value="zh-CN">中文</option><option value="en-US">English</option></select></label>
        <label>自动保存间隔<select aria-label="自动保存间隔" value={project.settings.autosaveIntervalSec ?? 10} onChange={(event) => update({ autosaveIntervalSec: Number(event.target.value) as 5 | 10 | 30 | 60 })}><option value={5}>5 秒</option><option value={10}>10 秒</option><option value={30}>30 秒</option><option value={60}>60 秒</option></select></label>
        <p className="form-help">{layoutBackendOptions.latex.description} 全宽/浮动/保持/分页等页面意图在块属性中设置。</p>
        <label className="settings-toggle"><input type="checkbox" checked={project.settings.twoColumn} onChange={(event) => update({ twoColumn: event.target.checked })} /><span><strong>双栏正文</strong><small>提示框、资料块和跨栏图片仍按组件设置浮动。</small></span></label>
        <label className="settings-toggle"><input type="checkbox" checked={Boolean(project.settings.includeHeadingEntries)} onChange={(event) => update({ includeHeadingEntries: event.target.checked })} /><span><strong>目录包含正文标题</strong><small>“序”末尾的自动目录除章节外，还列出章节内的 H1-H3 标题。</small></span></label>
      </div>
      <p className="form-help">这些设置作用于整个项目。章节锁定与删除保护在“章节设置”中，封面与项目信息在“序”顶部编辑。</p>
      <button type="button" className="primary-button settings-done" onClick={close}>完成</button>
    </section>
  </div>;
}

function EnvironmentPanel({ state, environment, error, installHint, check, close, openGuide, runtimeCatalog, selectedRuntimeId, selectRuntime, installRuntime, installProgress, installError, installing, extendedJob, startExtendedJob }: { state: EnvironmentCheckState; environment: LatexEnvironment | null; error: string; installHint: string; check: () => Promise<void>; close: () => void; openGuide: () => void; runtimeCatalog: RuntimeCatalogEntry[]; selectedRuntimeId: RuntimeId; selectRuntime: (id: RuntimeId) => void; installRuntime: (entry: RuntimeCatalogEntry) => Promise<void>; installProgress: RuntimeInstallProgress | null; installError: string; installing: boolean; extendedJob: ExtendedJobStatus; startExtendedJob: () => Promise<void> }) {
  const desktop = state !== "unsupported";
  const statusTitle = state === "checking" ? "正在检查编译环境" : state === "ready" ? "编译环境已就绪" : state === "missing" ? "需要补齐编译环境" : state === "unsupported" ? "当前为浏览器模式" : state === "error" ? "环境检查失败" : "尚未检查";
  const statusText = state === "ready"
    ? "XeLaTeX 和 latexmk 均可用，可以直接生成 PDF。"
    : state === "missing"
      ? "当前运行时尚不能编译 PDF。请选择可用的运行时，或在下方安装。"
      : state === "unsupported"
        ? "浏览器模式可以编辑、导入导出并生成 LaTeX 源码，但不会在本机编译 PDF。安装桌面版后可使用完整预览。"
        : state === "error"
          ? `无法读取桌面编译环境${error ? `：${error}` : "。请稍后重试。"}`
          : "打开面板时会检查当前设备是否满足桌面 PDF 编译要求。";
  return <div className="settings-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}><section className="settings-dialog environment-dialog" role="dialog" aria-modal="true" aria-labelledby="environment-title">
    <div className="settings-dialog-head"><div><span className="eyebrow">运行环境</span><h2 id="environment-title">编译环境检查</h2></div><button type="button" className="dialog-close" onClick={close} aria-label="关闭环境检查"><X size={17} /></button></div>
    <div className={`environment-status environment-status-${state}`} role="status"><span className="environment-status-dot" /> <strong>{statusTitle}</strong><p>{statusText}</p></div>
    {desktop && <div className="environment-checklist" aria-label="LaTeX 组件状态"><EnvironmentCheckRow label="XeLaTeX" tool={environment?.xelatex} checked={state !== "idle" && state !== "checking"} missing={!environment?.xelatex.available} openGuide={openGuide} /><EnvironmentCheckRow label="latexmk" tool={environment?.latexmk} checked={state !== "idle" && state !== "checking"} missing={!environment?.latexmk.available} openGuide={openGuide} /></div>}
    {desktop && <fieldset className="environment-runtime-selector" aria-label="LaTeX 运行时选择" disabled={installing}><legend>编译运行时</legend>
      <div className="environment-runtime-option"><label><input type="radio" name="dnd-runtime" checked={selectedRuntimeId === "system-tex"} onChange={() => selectRuntime("system-tex")} />系统 TeX（跟随 PATH）</label><small>使用电脑上已安装的 XeLaTeX 和 latexmk。</small></div>
      {(["bundled-minimal-texlive-2025", "bundled-extended-texlive-2025"] as const).map((id) => {
        const entry = runtimeCatalog.find((item) => item.runtimeId === id);
        const minimal = id === "bundled-minimal-texlive-2025";
        const label = minimal ? "内置精简 TeX Live 2025" : "增强 TeX Live 2025（官方下载）";
        const installed = selectedRuntimeId === id && state === "ready";
        return <div className="environment-runtime-option" key={id}>
          <label><input type="radio" name="dnd-runtime" checked={selectedRuntimeId === id} onChange={() => selectRuntime(id)} />{label}</label>
          <small>{minimal ? "随精简安装包提供，适合日常模组编译。" : "从 TeX Live 2025 年度最终仓库下载安装，安装期间需要联网。"}</small>
          {installed && <span>已安装并通过检测</span>}
          {id === "bundled-extended-texlive-2025" ? <>
            {extendedJob.stage === "ready" && selectedRuntimeId !== id && <button type="button" className="text-button" onClick={() => selectRuntime(id)}>切换到增强版</button>}
            {(extendedJob.stage === "idle" || extendedJob.stage === "failed") && <button type="button" className="text-button" onClick={() => void startExtendedJob()} disabled={installing}>{extendedJob.stage === "failed" ? "重试安装" : "安装增强版"}</button>}
            {extendedJobActive(extendedJob.stage) && <span role="status">{extendedJob.detail || `正在${extendedJob.stage}…`}</span>}
          </> : entry?.available && <button type="button" className="text-button" onClick={() => void installRuntime(entry)} disabled={installing}>安装/更新</button>}
        </div>;
      })}
    </fieldset>}
    {extendedJob.stage === "ready" && selectedRuntimeId !== "bundled-extended-texlive-2025" && <p className="environment-install-hint" role="status">增强运行时已准备就绪。点击“切换到增强版”后才会用于编译。</p>}
    {extendedJob.stage === "failed" && <p className="environment-install-hint" role="alert">增强运行时安装失败：{extendedJob.detail || "请重试。"}</p>}
    {installProgress && <p className="environment-install-progress" role="status">运行时安装：{installProgress.stage}{installProgress.downloadedBytes > 0 ? `（${Math.round(installProgress.downloadedBytes / 1024 / 1024)} MB）` : ""}</p>}
    {installError && <p className="environment-install-hint" role="alert">{installError}</p>}
    <p className="form-help">安装完成后，助手会试编译一份中英文文档；增强版通过验证后可手动切换。</p>
    {installHint && state === "missing" && <p className="environment-install-hint">{installHint}</p>}
    {desktop && state !== "ready" && <button type="button" className="environment-guide-button" onClick={openGuide}><BookOpen size={14} /> 查看完整安装说明</button>}
    <div className="confirm-actions"><button type="button" className="secondary-button" onClick={() => void check()} disabled={state === "checking" || installing}><RefreshCw size={14} className={state === "checking" ? "is-spinning" : ""} /> 重新检测</button><button type="button" className="primary-button" onClick={close}>完成</button></div>
  </section></div>;
}

function EnvironmentCheckRow({ label, tool, checked, missing, openGuide }: { label: string; tool?: LatexTool; checked: boolean; missing: boolean; openGuide: () => void }) {
  const available = Boolean(tool?.available);
  const detail = tool?.version || tool?.path || tool?.message;
  return <div className={`environment-check-row ${checked ? available ? "is-available" : "is-missing" : "is-pending"}`}><span>{label}{detail && <small title={tool.path || tool.message}>{detail}</small>}</span><strong>{!checked ? "未检测" : available ? "已找到" : "未找到"}</strong>{checked && missing && <div className="environment-row-actions"><button type="button" className="text-button" onClick={openGuide}>安装说明</button></div>}</div>;
}

function EnvironmentGuide({ close, openExternal }: { close: () => void; openExternal: (url: string) => Promise<void> }) {
  return <div className="settings-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}><section className="settings-dialog environment-guide-dialog" role="dialog" aria-modal="true" aria-labelledby="environment-guide-title">
    <div className="settings-dialog-head"><div><span className="eyebrow">安装助手</span><h2 id="environment-guide-title">配置 PDF 编译环境</h2></div><button type="button" className="dialog-close" onClick={close} aria-label="关闭安装说明"><X size={17} /></button></div>
    <div className="environment-guide-content">
      <div className="environment-guide-option"><div><strong>精简内置运行时</strong><p>在安装向导中选择精简版即可使用随包组件。</p></div></div>
      <div className="environment-guide-option"><div><strong>增强 TeX Live 2025</strong><p>在安装向导中选择增强版，或返回编译环境面板点击“安装增强版”。后台会从官方历史仓库下载、安装并试编译；完成后手动切换。</p></div></div>
      <div className="environment-guide-option"><div><strong>系统 TeX</strong><p>选择“系统 TeX”后，程序使用当前用户 PATH 中的 XeLaTeX 与 latexmk，不会自动安装或修改系统环境。</p></div></div>
      <div className="environment-guide-section"><strong>安装失败时</strong><p>当前运行时会保留，临时下载文件和失败目录会清理；重新安装前无需手动删除旧版本。</p></div>
    </div>
    <div className="confirm-actions"><button type="button" className="secondary-button" onClick={close}>返回环境检查</button><button type="button" className="primary-button" onClick={close}>完成</button></div>
  </section></div>;
}

function Inspector({ block, project, update, move, duplicate, remove, canMoveUp, canMoveDown, locked }: { block: Block | null; project: Project; update: (mutator: (block: Block) => Block) => void; move: (direction: -1 | 1) => void; duplicate: () => void; remove: () => void; canMoveUp: boolean; canMoveDown: boolean; locked: boolean }) {
  if (!block) return <aside className="inspector empty-inspector"><Settings2 size={23} /><strong>选择一个内容块</strong><span>在编辑区选择文本块、表格或图片，调整它的版式属性。</span></aside>;
  if (block.type === "statBlock") return <aside className="inspector">
    <div className="inspector-title"><div><span className="eyebrow">块属性</span><strong>生物资料块</strong></div><Settings2 size={17} /></div>
    <fieldset className="inspector-fieldset chapter-edit-fieldset" disabled={locked}>
      {locked && <p className="chapter-locked-note" role="status"><Lock size={13} /> 当前章节已锁定，块属性只读。</p>}
      <div className="inspector-form"><label>宽度<select aria-label="生物资料块宽度" value={block.span} onChange={(event) => update((current) => current.type === "statBlock" ? { ...current, span: event.target.value as StatBlock["span"] } : current)}><option value="column">单栏</option><option value="full">跨栏</option></select></label></div>
    </fieldset>
  </aside>;
  const tocStructural = block.type === "toc";
  return <aside className="inspector">
    <div className="inspector-title"><div><span className="eyebrow">块属性</span><strong>{labelForBlock(block)}</strong></div><Settings2 size={17} /></div>
    <fieldset className="inspector-fieldset chapter-edit-fieldset" disabled={locked}>
      {locked && <p className="chapter-locked-note" role="status"><Lock size={13} /> 当前章节已锁定，块属性只读。</p>}
      <div className="block-actions"><button type="button" onClick={() => move(-1)} disabled={tocStructural || !canMoveUp} title="上移" aria-label="上移"><ArrowUp size={14} /></button><button type="button" onClick={() => move(1)} disabled={tocStructural || !canMoveDown} title="下移" aria-label="下移"><ArrowDown size={14} /></button><button type="button" onClick={duplicate} disabled={tocStructural} title="复制" aria-label="复制"><Copy size={14} /></button><button type="button" onClick={remove} disabled={locked} title="删除" aria-label="删除"><Trash2 size={14} /></button></div>
      {block.type === "heading" && <HeadingInspector block={block} update={update} />}
      {block.type === "paragraph" && <ParagraphInspector block={block} update={update} />}
      {block.type === "list" && <ListInspector block={block} update={update} />}
      {block.type === "image" && <ImageInspector block={block} project={project} update={update} />}
      {block.type === "callout" && <CalloutInspector block={block} update={update} />}
      {block.type === "table" && <TableInspector block={block} update={update} />}
      {(block.type === "pageBreak" || block.type === "divider") && <FlowMarkerInspector block={block} update={update} />}
      {block.type === "toc" && <div className="inspector-form"><p className="form-help">目录由系统自动生成并固定在“序”的末尾。可删除目录，删除后不会自动恢复，条目内容来自正文章节与附录。</p></div>}
      <div className="inspector-note"><CircleAlert size={14} />版式由主题统一控制，导出 PDF 时会保持一致。</div>
      <div className="inspector-shortcuts" aria-label="内容块快捷键">{tocStructural ? <><span>目录不可移动或复制</span><span>Delete 删除</span></> : <><span>⌘/Ctrl+D 复制</span><span>Delete 删除</span><span>Alt+↑/↓ 移动</span></>}</div>
    </fieldset>
  </aside>;
}

function HeadingInspector({ block, update }: { block: HeadingBlock; update: (mutator: (block: Block) => Block) => void }) {
  const level = safeHeadingLevel(block.level);
  const underline = safeHeadingUnderline(block);
  const defaults = headingUnderlineDefaults[level] ?? headingUnderlineDefaults[4];
  const setUnderline = (patch: Partial<HeadingUnderline>) => update((current) => current.type === "heading" ? { ...current, underline: { ...(current.underline ?? {}), ...patch } } : current);
  return <div className="inspector-form">
    <label>层级<select aria-label="标题层级" value={String(level)} onChange={(event) => update((current) => current.type === "heading" ? { ...current, level: Number(event.target.value) as HeadingLevel } : current)}>{([0, 1, 2, 3, 4] as HeadingLevel[]).map((optionLevel) => <option key={optionLevel} value={optionLevel}>{headingLevelLabels[optionLevel]}</option>)}</select></label>
    <div className="inspector-section-heading"><span>标题下划线</span><button type="button" className="text-button" onClick={() => update((current) => current.type === "heading" ? { ...current, underline: undefined } : current)} disabled={!hasCustomHeadingUnderline(block)}>恢复默认</button></div>
    <label className="settings-toggle inspector-toggle"><input type="checkbox" aria-label="长下划线" checked={underline.enabled} onChange={(event) => setUnderline({ enabled: event.target.checked })} /><span><strong>长下划线</strong><small>{defaults.enabled ? "该层级默认显示" : "该层级默认不显示"}；可在此单独覆盖。</small></span></label>
    {underline.enabled && <>
      <label>线粗（pt）<input aria-label="下划线粗细" type="number" min={0.1} max={3} step={0.1} value={underline.thicknessPt} onChange={(event) => { const value = Number.parseFloat(event.target.value); if (Number.isFinite(value)) setUnderline({ thicknessPt: Math.min(3, Math.max(0.1, value)) }); }} /></label>
      <label>颜色<select aria-label="下划线颜色" value={underline.color} onChange={(event) => setUnderline({ color: event.target.value as HeadingUnderline["color"] })}>{Object.entries(inlineColors).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}</select></label>
      <label>线型<select aria-label="下划线线型" value={underline.style} onChange={(event) => setUnderline({ style: event.target.value as UnderlineStyle })}><option value="solid">实线</option><option value="dashed">虚线</option><option value="dotted">点线</option></select></label>
    </>}
    <p className="form-help">层级含义：模组标题 / 章 / 节 / 条 / 款；条与款默认带金色长下划线。标题默认无缩进。</p>
  </div>;
}

function ParagraphInspector({ block, update }: { block: ParagraphBlock; update: (mutator: (block: Block) => Block) => void }) {
  return <div className="inspector-form"><p className="form-help">正文默认随内容流动；分页与位置由版式规则自动安排。</p></div>;
}

function ListInspector({ block, update }: { block: ListBlock; update: (mutator: (block: Block) => Block) => void }) {
  return <div className="inspector-form"><label>列表类型<select value={block.ordered ? "ordered" : "unordered"} onChange={(event) => update(() => ({ ...block, ordered: event.target.value === "ordered" }))}><option value="unordered">无序列表</option><option value="ordered">有序列表</option></select></label><p className="form-help">列表项目在编辑区直接编辑，缩进和行距由主题统一控制。</p></div>;
}

function FlowMarkerInspector({ block, update }: { block: Extract<Block, { type: "pageBreak" | "divider" }>; update: (mutator: (block: Block) => Block) => void }) {
  if (block.type === "pageBreak") {
    return <div className="inspector-form"><p className="form-help">这是流式文档中的结构标记，不包含页码坐标。导出时由主题处理分页。</p><span className="block-property-chip">强制开始新页</span></div>;
  }
  const divider = resolveDivider(block);
  return (
    <div className="inspector-form">
      <label>颜色
        <select value={divider.color} onChange={(event) => update(() => ({ ...block, color: event.target.value as DividerColor }))}>
          {Object.entries(dividerColors).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}
        </select>
      </label>
      <label>粗细（pt）
        <input type="number" min={0.2} max={4} step={0.1} value={divider.thicknessPt} onChange={(event) => update(() => ({ ...block, thicknessPt: Number(event.target.value) }))} />
      </label>
      <label>风格
        <select value={divider.style} onChange={(event) => update(() => ({ ...block, style: event.target.value as DividerStyle }))}>
          {Object.entries(dividerStyles).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}
        </select>
      </label>
      <p className="form-help">分隔线只描述“此处有一条分隔线”，具体颜色、粗细与渐变由上述语义属性决定，PDF 与预览使用同一套规则。</p>
    </div>
  );
}

function ImageInspector({ block, project, update }: { block: ImageBlock; project: Project; update: (mutator: (block: Block) => Block) => void }) {
  const asset = project.assets.find((candidate) => candidate.id === block.assetId);
  const settings = imageRenderSettings(block, project.settings.pageSize);
  const page = pageDimensions(project.settings.pageSize);
  const intrinsic = asset ? imageDataUrlSize(asset.dataUrl) : undefined;
  const aspect = intrinsic && intrinsic.height > 0 ? intrinsic.width / intrinsic.height : 1.5;
  const baseWidthMm = imageSpansColumns(block.layout) ? 171.9 : 82.2;
  const round = (value: number) => Math.round(value * 100) / 100;
  const scale = settings.scalePercent;
  const widthMm = round(block.widthMm ?? baseWidthMm * scale / 100);
  const heightMm = round(block.heightMm ?? widthMm / aspect);
  const locked = block.bleed === true;
  const updateNumber = (field: keyof Pick<ImageBlock, "offsetXmm" | "offsetYmm" | "pageXmm" | "pageYmm">, value: string) => {
    const numeric = Number.parseFloat(value);
    if (!Number.isFinite(numeric)) return;
    update(() => ({ ...block, [field]: numeric }));
  };
  const setScale = (value: string) => {
    const next = Number.parseFloat(value);
    if (!Number.isFinite(next) || next <= 0) return;
    const width = round(baseWidthMm * next / 100);
    update(() => ({ ...block, scalePercent: next, widthMm: width, heightMm: round(width / aspect) }));
  };
  const setWidth = (value: string) => {
    const next = Number.parseFloat(value);
    if (!Number.isFinite(next) || next <= 0) return;
    update(() => ({ ...block, widthMm: next, heightMm: round(next / aspect), scalePercent: round(next / baseWidthMm * 100) }));
  };
  const setHeight = (value: string) => {
    const next = Number.parseFloat(value);
    if (!Number.isFinite(next) || next <= 0) return;
    const width = round(next * aspect);
    update(() => ({ ...block, heightMm: next, widthMm: width, scalePercent: round(width / baseWidthMm * 100) }));
  };
  // A bleed image is a page-top cover-style band; its geometry is fixed and the
  // rest of the image controls are intentionally locked.
  const setBleed = (checked: boolean) => update((current) => current.type !== "image" ? current : {
    ...current,
    bleed: checked ? true : undefined,
    ...(checked ? { layout: "span-top" as const, width: "full" as const, positionMode: "flow" as const, fit: "contain" as const, alignment: "center" as const, edgeStyle: "none" as const, heightMm: undefined, maxHeight: 190 } : {}),
  });
  const applyPreset = (layout: ImageBlock["layout"]) => update((current) => {
    if (current.type !== "image") return current;
    const hints = { ...(current.layoutHints ?? {}) };
    delete hints.span;
    delete hints.float;
    return applyImageLayoutPreset({ ...current, layoutHints: Object.keys(hints).length ? hints : undefined }, layout);
  });
  return <div className="inspector-form">
    <div className="asset-card">{asset?.mimeType !== "application/pdf" && asset && <img src={asset.dataUrl} alt="" />}{asset?.mimeType === "application/pdf" && <FileImage size={25} />}<div><strong>{asset?.name ?? "未命名图片"}</strong><small>{asset?.mimeType ?? "未知类型"}</small></div></div>
    {imageSpansColumns(block.layout) && <label className="settings-toggle inspector-toggle"><input type="checkbox" aria-label="跨栏出血" checked={block.bleed === true} onChange={(event) => setBleed(event.target.checked)} /><span><strong>跨栏出血</strong><small>页顶纸宽出血，等同封面/章节大图；选中后其余图片属性锁定。</small></span></label>}
    <fieldset className="image-settings-fieldset" disabled={locked}>
      <div className="inspector-section-heading"><span>风格预设</span><button className="reset-image-button" onClick={() => applyPreset(block.layout)} title="恢复当前预设的默认值"><RotateCcw size={13} />恢复默认</button></div>
      <label>版式预设<select value={block.layout} onChange={(event) => applyPreset(event.target.value as ImageBlock["layout"])}><option value="column-inline">单栏原地</option><option value="column-top">单栏页顶</option><option value="span-inline">跨栏原地</option><option value="span-wide">跨栏放大（不出血）</option><option value="span-top">跨栏页顶</option><option value="half-page">半页图</option><option value="page-top">页面主图</option><option value="character-inline">透明插图</option></select></label>
      <p className="form-help">单栏/跨栏 × 随文/页顶；半页图适合占半页的大图，页面主图用于新页主视觉，透明插图用于无边框角色图。</p>
      <label>定位方式<select value={settings.positionMode} onChange={(event) => update(() => ({ ...block, positionMode: event.target.value as ImageBlock["positionMode"] }))}><option value="flow">随正文流动</option><option value="absolute">页面定位</option></select></label>
      <label>图文顺序<select value={settings.reflow} onChange={(event) => update(() => ({ ...block, reflow: event.target.value as ImageBlock["reflow"] }))}><option value="strict">严格按编辑顺序（默认）</option><option value="allow">允许本小节回填</option></select></label>
      <p className="form-help">默认允许当前小节后文回填图片前的栏空白，以提高正文密度。选择严格按编辑顺序后，图片不会跨越后续地点、章节或显式分页。</p>
      {settings.positionMode === "flow" ? <>
        <div className="number-grid"><label>缩放比例（%）<input aria-label="缩放比例" type="number" min="10" max="300" step="1" value={scale} onChange={(event) => setScale(event.target.value)} /></label><label>宽度（mm）<input aria-label="宽度" type="number" min="10" max={page.width - 20} step="0.5" value={widthMm} onChange={(event) => setWidth(event.target.value)} /></label><label>高度（mm）<input aria-label="高度" type="number" min="5" max={page.height - 20} step="0.5" value={heightMm} onChange={(event) => setHeight(event.target.value)} /></label><label>横向偏移（mm）<input type="number" min="-50" max="50" step="0.5" value={settings.offsetXmm} onChange={(event) => updateNumber("offsetXmm", event.target.value)} /></label><label>纵向偏移（mm）<input type="number" min="-50" max="50" step="0.5" value={settings.offsetYmm} onChange={(event) => updateNumber("offsetYmm", event.target.value)} /></label></div>
        <p className="form-help">比例、宽度、高度三值联动，保持原始宽高比；修改任意一项会自动重算另外两项。</p>
      </> : <>
        <div className="page-position-map" style={{ aspectRatio: `${page.width} / ${page.height}` }} aria-label="图片页面坐标示意">{asset?.mimeType === "application/pdf" ? <span className="page-map-pdf" style={pageMapStyle(settings, page)}>PDF</span> : asset && <img src={asset.dataUrl} alt="" style={pageMapStyle(settings, page)} />}</div>
        <div className="number-grid"><label>横坐标（mm）<input type="number" min="0" max={page.width - 10} step="0.5" value={settings.pageXmm} onChange={(event) => updateNumber("pageXmm", event.target.value)} /></label><label>纵坐标（mm）<input type="number" min="0" max={page.height - 10} step="0.5" value={settings.pageYmm} onChange={(event) => updateNumber("pageYmm", event.target.value)} /></label></div>
      </>}
      <label>对齐<select value={settings.alignment} onChange={(event) => update(() => ({ ...block, alignment: event.target.value as ImageBlock["alignment"] }))}><option value="left">左对齐</option><option value="center">居中</option><option value="right">右对齐</option></select></label>
      <label>适配方式<select value={settings.fit} onChange={(event) => update(() => ({ ...block, fit: event.target.value as ImageBlock["fit"] }))}><option value="contain">完整显示</option><option value="cover">填充裁切</option></select></label>
      <label>边缘效果<select value={settings.edgeStyle} onChange={(event) => update(() => ({ ...block, edgeStyle: event.target.value as ImageBlock["edgeStyle"] }))}><option value="line">直线边缘</option><option value="shadow">柔和阴影</option><option value="none">无边缘</option></select></label>
      <label>图片说明<RichTextField block={block} field="caption" update={update} ariaLabel="图片说明" placeholder="可选" /></label>
      <label>替代文本<input value={block.altText ?? ""} onChange={(event) => update(() => ({ ...block, altText: event.target.value }))} /></label>
    </fieldset>
    {locked && <p className="form-help">已启用跨栏出血：版式固定为页顶纸宽出血，其余图片属性锁定；取消勾选后可编辑。</p>}
  </div>;
}

function CalloutInspector({ block, update }: { block: CalloutBlock; update: (mutator: (block: Block) => Block) => void }) {
  return <div className="inspector-form"><label>主题<select value={block.variant} onChange={(event) => update(() => ({ ...block, variant: event.target.value as CalloutBlock["variant"] }))}><option value="readAloud">朗读文本</option><option value="dmNote">DM 提示</option><option value="important">重要信息</option><option value="warning">警告</option><option value="story">故事旁白</option></select></label><label>角标<select value={block.marker ?? ""} onChange={(event) => update(() => ({ ...block, marker: (event.target.value || undefined) as CalloutMarker | undefined }))}><option value="">主题默认（{markerLabel(resolveCalloutMarker(block))}）</option><option value="none">无角标</option><option value="circle-filled">圆形 · 实心</option><option value="circle-outline">圆形 · 空心</option><option value="square-filled">方形 · 实心</option><option value="square-outline">方形 · 空心</option><option value="triangle-filled">三角形 · 实心</option><option value="triangle-outline">三角形 · 空心</option></select></label></div>;
}

function TableInspector({ block, update }: { block: TableBlock; update: (mutator: (block: Block) => Block) => void }) {
  return <div className="inspector-form"><label>表题<RichTextField block={block} field="caption" update={update} ariaLabel="表题" placeholder="可选，留空则不显示" /></label><p className="form-help">表题可留空；栏宽与分页由版式规则自动决定。</p></div>;
}

function StatBlockInspector({ block, theme, update }: { block: StatBlock; theme: Project["settings"]["theme"]; update: (mutator: (block: Block) => Block) => void }) {
  return <div className="inspector-form"><p className="form-help">选择每条资料字段所在分区。自动分区保留主题默认顺序。</p>
    {block.lines.map((line, index) => <label key={index}>{line.label || `资料行 ${index + 1}`}<select aria-label={`资料行 ${index + 1} 分区`} value={line.group ?? "auto"} onChange={(event) => {
      const value = event.target.value;
      update((current) => current.type === "statBlock" ? { ...current, lines: current.lines.map((entry, entryIndex) => entryIndex === index ? { ...entry, group: value === "auto" ? undefined : value as StatFieldGroup } : entry) } : current);
    }}><option value="auto">自动（{resolveStatFieldGroup(line, theme) === "core" ? "属性行之前" : "属性行之后"}）</option><option value="core">属性行之前</option><option value="other">属性行之后</option></select></label>)}
  </div>;
}

function diagnosticChapter(project: Project, diagnostic: LayoutDiagnostic): Chapter | undefined {
  return project.chapters.find((entry) => entry.blocks.some((block) => block.id === diagnostic.blockId));
}

function PreviewPane({ chapter, close, selectChapter, project, latexSource, pdfPreviewUrl, compileLog, showLatex, documentPlan, documentPlanProject, documentPlanDiagnostics }: { chapter?: Chapter; close: () => void; selectChapter: (id: string, blockId?: string) => void; project: Project; latexSource: string; pdfPreviewUrl: string; compileLog: string; showLatex: boolean; documentPlan?: PagePlan | null; documentPlanProject?: Project | null; documentPlanDiagnostics?: readonly LayoutDiagnostic[] }) {
  const [preferContent, setPreferContent] = useState(false);
  // A fresh compile means the PDF is the layout truth again; if the user had
  // switched to the content preview, selecting "PDF 排版" is one click away.
  useEffect(() => {
    if (pdfPreviewUrl) setPreferContent(false);
  }, [pdfPreviewUrl]);
  const pdfReady = Boolean(pdfPreviewUrl);
  const mode = showLatex ? "latex" : pdfReady && !preferContent ? "pdf" : "content";
  const backendLabel = layoutBackendOptions[resolveLayoutBackend(project)].label;
  const planMode = Boolean(documentPlan);
  const planDiagnostics = visiblePlanDiagnostics(project, documentPlanDiagnostics ?? []);
  const meta = showLatex ? "完整项目 LaTeX 源码"
    : mode === "pdf" ? `真实编译 PDF · 与页面计划同一次生成 · 分页与断行以它为准 · 后端：${backendLabel}`
      : planMode ? `内容预览 · 编译同次页面计划切片（测量：mock 估算 · 全项目诊断 ${planDiagnostics.length}） · 后端：${backendLabel}`
        : `内容预览 · 页面计划（前端近似） · 后端：${backendLabel}`;
  return (
    <section className="preview-pane">
      <div className="preview-toolbar">
        <div className="preview-toolbar-main">
          <span className="preview-title"><span className="preview-dot" />排版预览</span>
          {!showLatex && (
            <div className="preview-modes" role="group" aria-label="预览模式">
              <button type="button" className={`preview-mode ${mode === "content" ? "is-active" : ""}`} aria-pressed={mode === "content"} onClick={() => setPreferContent(true)}>内容预览</button>
              <button type="button" className={`preview-mode ${mode === "pdf" ? "is-active" : ""}`} aria-pressed={mode === "pdf"} disabled={!pdfReady} onClick={() => setPreferContent(false)}>PDF 排版</button>
            </div>
          )}
          <button className="icon-button preview-close" aria-label="关闭排版预览" onClick={close}><X size={16} /></button>
        </div>
        <div className="preview-meta">{meta}</div>
      </div>
      {mode === "latex" ? <pre className="latex-preview">{latexSource || "% 点击“编译预览”生成 LaTeX"}</pre>
        : mode === "pdf" ? <iframe className="pdf-preview" src={pdfPreviewUrl} title="PDF 排版预览" />
          : <>
            <div className="preview-note" role="status">{pdfReady ? `内容预览按共享页面计划分页${planMode ? "（与本次编译同一次生成，测量为 mock 估算；PDF 采用 structural/legacy flow，页号以 PDF 为准）" : ""}；分页、断行、组件拆分与字体细节以“PDF 排版”为准。` : planMode ? "已生成含页面计划的 LaTeX 源码；浏览器模式不编译 PDF。下面是当前章节按编译同次计划切片的内容预览（PDF structural 页号以实际 PDF 为准）。" : "尚未编译 PDF：下面是当前章节按共享页面计划分页的内容预览；分页为前端近似，实际分页以“PDF 排版”为准。"}</div>
            {planMode && <script type="application/json" className="document-plan-json">{JSON.stringify(documentPlan)}</script>}
            {planMode && <LayoutDiagnostics diagnostics={planDiagnostics} title="全项目页面计划诊断" className="preview-plan-diagnostics" canNavigate={(diagnostic) => Boolean(diagnosticChapter(project, diagnostic))} onNavigate={(diagnostic) => { const target = diagnosticChapter(project, diagnostic); if (target) selectChapter(target.id, diagnostic.blockId); }} />}
            <PreviewDocument chapter={chapter} project={project} selectChapter={selectChapter} documentPlan={documentPlan} planProject={documentPlanProject} />
          </>}
      {compileLog && <details className="compile-log"><summary>编译日志</summary><pre>{compileLog}</pre></details>}
    </section>
  );
}

/**
 * Content preview for the chapter selected in the project tree.
 *
 * The preview no longer keeps a project cover page or table of contents above
 * the chapters: the front matter chapter is a normal selectable chapter and owns
 * the cover, title metadata and automatic contents. One paper sheet grows with
 * the selected chapter so the preview pane is the only scroll container.
 */
/**
 * Which paper span a block occupies in the content preview.
 *
 * Full-width components leave the two-column flow (the same components the
 * renderer moves out of multicols), so pagination gives them a full-width
 * segment. Images follow their layout preset.
 */
function previewSpan(block: Block): "column" | "full" {
  if (block.type === "callout" || block.type === "table" || block.type === "statBlock") return block.span === "full" ? "full" : "column";
  if (block.type === "image") return imageSpansColumns(block.layout) ? "full" : "column";
  return "column";
}

/** Turn chapter blocks into paginated preview items; page breaks become sheet boundaries. */
function paperItems(blocks: Block[], project: Project): PaperFlowItem[] {
  return blocks.filter((block) => block.type !== "toc").map((block) => block.type === "pageBreak"
    ? { id: block.id, span: "full" as const, breakBefore: true, node: null }
    : { id: block.id, span: previewSpan(block), heading: block.type === "heading", node: <PreviewBlock block={block} project={project} blockId={block.id} /> });
}

/** The authored chapter title as rendered at the top of a body/appendix chapter. */
function ChapterPaperTitle({ chapter }: { chapter: Chapter }) {
  // WYSIWYG: the paper heading is the authored title, with no ordinal prefix.
  return <div className="paper-chapter"><h2>{chapter.title}{chapter.english && <small className="paper-chapter-english">{chapter.english}</small>}</h2></div>;
}

/** The optional chapter opening image (full-width, below the chapter title). */
function ChapterOpeningImage({ chapter, project }: { chapter: Chapter; project: Project }) {
  const openingAsset = chapter.openingImageAssetId ? project.assets.find((asset) => asset.id === chapter.openingImageAssetId) : undefined;
  const openingImageMaxHeight = `${(chapterOpeningImageMaxHeightMm * 72 / 25.4).toFixed(2)}px`;
  if (!openingAsset?.mimeType.startsWith("image/")) return null;
  return <img className="paper-opening-preview" src={openingAsset.dataUrl} alt="章节大图" style={{ width: "auto", maxWidth: "100%", height: "auto", maxHeight: openingImageMaxHeight, objectFit: "contain" }} />;
}

/** Paper header for a body/appendix chapter: authored title plus the optional opening image. */
function ChapterPaperHeader({ chapter, project }: { chapter: Chapter; project: Project }) {
  return <div className="paper-chapter"><ChapterPaperTitle chapter={chapter} /><ChapterOpeningImage chapter={chapter} project={project} /></div>;
}

/** Paper header for the “序”: cover/title metadata, then the chapter title. */
function FrontMatterPaperHeader({ chapter, project }: { chapter: Chapter; project: Project }) {
  const cover = project.coverImageAssetId ? project.assets.find((asset) => asset.id === project.coverImageAssetId) : undefined;
  const inlineEnglish = project.settings.titleInlineEnglish === true;
  const subtitle = project.subtitle?.trim() ? project.subtitle : "";
  // M7-1: mirror the native cover geometry: the image is pinned to the page top at
  // full paper width (bleeds through the margins), its height follows the intrinsic
  // aspect ratio and is capped at 62% of the page height, and the title follows below.
  const coverMaxHeightPx = pageDimensions(project.settings.pageSize).height / 25.4 * 72 * 0.62;
  return <div className="paper-front-matter">
    <header className="paper-front-matter-head">{cover?.mimeType.startsWith("image/") && (
      <div className="paper-cover-bleed" data-cover-bleed="true" style={{ maxHeight: `${coverMaxHeightPx.toFixed(2)}px` }}>
        <img className="paper-cover-preview" src={cover.dataUrl} alt="项目封面" />
      </div>
    )}
      <h1 className="paper-module-title">{project.title}{inlineEnglish && subtitle && <span className="paper-module-title-english">{subtitle}</span>}</h1>
      {!inlineEnglish && subtitle && <div className="paper-subtitle">{subtitle}</div>}
      {project.settings.showTitleAuthor !== false && project.author && <div className="paper-author">{project.author}</div>}
      {project.settings.showTitleVersion !== false && project.version && <div className="paper-version">{project.version}</div>}
    </header>
    <h2 className="paper-front-matter-title">{chapter.title}{chapter.english && <small className="paper-chapter-english">{chapter.english}</small>}</h2>
  </div>;
}

/**
 * Content preview for the chapter selected in the project tree.
 *
 * The preview renders the shared `PagePlan` (composer + DOM measurements) as
 * measured A4/Letter sheets: it scrolls continuously, every sheet has its own
 * paper boundary, gap and page number, and the plan summary above the paper
 * reports pages, full-width placements and composer diagnostics. The compiled
 * PDF remains the layout authority and may paginate differently.
 */
export function PreviewDocument({ chapter, project, selectChapter, documentPlan, planProject }: { chapter?: Chapter; project: Project; selectChapter: (id: string, blockId?: string) => void; documentPlan?: PagePlan | null; planProject?: Project | null }) {
  if (!chapter) return <div className="preview-document" data-theme={projectTheme(project)} />;
  return <PreviewDocumentBody chapter={chapter} project={project} selectChapter={selectChapter} documentPlan={documentPlan} planProject={planProject} />;
}

function PreviewDocumentBody({ chapter, project, selectChapter, documentPlan, planProject }: { chapter: Chapter; project: Project; selectChapter: (id: string, blockId?: string) => void; documentPlan?: PagePlan | null; planProject?: Project | null }) {
  const kind = chapterKind(chapter);
  const kindClass = kind === "frontMatter" ? "front-matter" : kind;
  const chapterPlan = useMemo(() => documentPlan ? sliceChapterPlan(documentPlan, chapter.id) : null, [documentPlan, chapter.id]);
  const planMode = chapterPlan !== null;
  // With a compiled plan, render the density-adjusted project copy so converted
  // stat blocks show their column span exactly like the PDF content view.
  const contentProject = planMode ? (planProject ?? project) : project;
  const contentChapter = contentProject.chapters.find((entry) => entry.id === chapter.id) ?? chapter;
  // The page plan needs the same header/items the sheets render. The header is a
  // synthetic full-width layout block; items keep document reading order.
  const { header, items } = useMemo(() => {
    if (kind !== "frontMatter") return { header: <ChapterPaperHeader chapter={contentChapter} project={contentProject} />, items: paperItems(contentChapter.blocks, contentProject) };
    const contentBlocks = contentChapter.blocks.filter((block) => block.type !== "toc");
    const toc = contentChapter.blocks.find((block) => block.type === "toc");
    const entries: PaperFlowItem[] = paperItems(contentBlocks, contentProject);
    if (toc) entries.push({ id: toc.id, span: "full", breakBefore: true, node: <PaperToc project={contentProject} selectChapter={selectChapter} /> });
    return { header: <FrontMatterPaperHeader chapter={contentChapter} project={contentProject} />, items: entries };
  }, [contentChapter, contentProject, kind, selectChapter]);
  const contentKey = `${contentProject.updatedAt}:${chapter.id}`;
  // DOM measurement remains the fallback whenever no compiled project plan exists
  // (before the first compile or after an edit invalidated it).
  const preview = usePaperPlan({ project: contentProject, chapter: contentChapter, header, items, contentKey });
  const shownPlan = chapterPlan ?? preview.plan;
  const shownMeta = chapterPlan ? documentPlanPreviewMeta(project, chapter.id) : preview.meta;
  // The project adapter injects synthetic chapter-heading/opening-image blocks so
  // pagination reserves their space; render the real nodes at those placements.
  const syntheticNodes = useMemo(() => {
    if (!chapterPlan) return undefined;
    const placements = new Set(chapterPlan.placements.map((placement) => placement.blockId));
    const nodes: Record<string, ReactNode> = {};
    const headingId = syntheticBlockId(chapter.id, "chapter-heading");
    if (placements.has(headingId)) nodes[headingId] = <ChapterPaperTitle chapter={chapter} />;
    const openingId = syntheticBlockId(chapter.id, "opening-image");
    if (placements.has(openingId)) nodes[openingId] = <ChapterOpeningImage chapter={chapter} project={project} />;
    return Object.keys(nodes).length > 0 ? nodes : undefined;
  }, [chapterPlan, chapter, project]);
  const planHeaderBanner = planMode && !syntheticNodes;
  return <div className="preview-document" data-theme={projectTheme(project)} data-chapter-kind={kind} data-plan-source={planMode ? "document-plan" : "editor-dom-approximation"}>
    <PagePlanSummary project={project} plan={shownPlan} meta={shownMeta} backend={resolveLayoutBackend(project)} planSource={planMode ? "document-plan" : "editor-dom-approximation"} canNavigate={(diagnostic) => Boolean(diagnosticChapter(project, diagnostic))} onNavigate={(diagnostic) => { const target = diagnosticChapter(project, diagnostic); if (target) selectChapter(target.id, diagnostic.blockId); }} />
    <ScaledPaper pageSize={project.settings.pageSize} fitContent paginated>
      <div className={`paper-page-content paper-chapter-${kindClass}`}>
        {planHeaderBanner && <div className="paper-plan-header-banner">{header}</div>}
        <PaginatedPaper
          project={project}
          header={planMode ? undefined : header}
          items={items}
          plan={shownPlan}
          measureElement={planMode ? null : (preview.needsMeasurement ? preview.measureElement : null)}
          extraNodes={syntheticNodes}
          label={`${chapter.title} 内容预览`}
        />
      </div>
    </ScaledPaper>
  </div>;
}

/** Generated contents inside the “序”; entries are the body chapters and appendices in document order. */
function PaperToc({ project, selectChapter }: { project: Project; selectChapter: (id: string, blockId?: string) => void }) {
  const entries = project.chapters.filter((entry) => chapterKind(entry) !== "frontMatter");
  return <nav className="paper-toc paper-toc-block" aria-label="目录"><strong>目录</strong>{entries.map((entry) => {
    const headings = project.settings.includeHeadingEntries
      ? entry.blocks.filter((block): block is HeadingBlock => block.type === "heading")
      : [];
    // WYSIWYG: no index column, and the label is the authored title or tocTitle.
    return <div key={entry.id}>
      <button type="button" className="paper-toc-entry" onClick={() => selectChapter(entry.id)}>{chapterTocEntryTitle(project.chapters, entry)}{entry.english && <small>{entry.english}</small>}</button>
      {headings.map((block) => <button type="button" className="paper-toc-heading" key={block.id} aria-label={`目录正文标题：${block.text}`} onClick={() => selectChapter(entry.id, block.id)}>{block.text}{block.english && <small>{block.english}</small>}</button>)}
    </div>;
  })}</nav>;
}

function PreviewBlock({ block, project, blockId }: { block: Block; project: Project; blockId?: string }) {
  const indentStyle = blockIndentStyle(block);
  const blockData = blockId ? { "data-block-id": blockId } : {};
  if (block.type === "heading") {
    const level = safeHeadingLevel(block.level);
    const underline = safeHeadingUnderline(block);
    const underlineStyle: React.CSSProperties = underline.enabled ? {
      borderBottom: `${Math.max(1, underline.thicknessPt)}px ${underline.style} ${inlineColors[underline.color].hex}`,
      paddingBottom: `${headingUnderlineRuleGapPt}px`,
    } : {};
    return <h3 {...blockData} className={`paper-heading paper-level-${level}`} style={{ ...underlineStyle, ...indentStyle }}><InlineRuns block={block} field="text" value={block.text} />{block.english && <small className="paper-heading-english"><InlineRuns block={block} field="english" value={block.english} /></small>}</h3>;
  }
  if (block.type === "paragraph") {
    const flow = richFlowLines(block, "text", block.text);
    const hanging = block.hangingIndent ? " paper-hanging" : "";
    return richFlowIsSingleParagraph(flow)
      ? <p {...blockData} className={`paper-paragraph${hanging}`} style={indentStyle}><InlineRuns block={block} field="text" value={block.text} /></p>
      : <div {...blockData} className={`paper-flow-body${hanging}`} style={indentStyle}><RichTextFlow block={block} field="text" value={block.text} /></div>;
  }
  if (block.type === "list") {
    const items = block.items.map((item, index) => <li key={index}><InlineRuns block={block} field={`items[${index}]`} value={item} /></li>);
    return block.ordered ? <ol {...blockData} style={indentStyle}>{items}</ol> : <ul {...blockData} style={indentStyle}>{items}</ul>;
  }
  if (block.type === "callout") return <div {...blockData} className={`paper-callout ${block.variant} ${block.span === "full" ? "paper-full" : ""}${block.hangingIndent ? " paper-hanging" : ""}`} style={indentStyle} role="note" aria-label={`${calloutVariantLabel(block.variant)}：${block.title}`}><CalloutMarkers marker={resolveCalloutMarker(block)} /><span className="callout-kind">{calloutVariantLabel(block.variant)}</span><strong><InlineRuns block={block} field="title" value={block.title} /></strong><div className="callout-text-flow"><RichTextFlow block={block} field="text" value={block.text} /></div></div>;
  if (block.type === "table") return <table {...blockData} className={`paper-table ${block.span === "full" ? "paper-full" : ""}`} style={indentStyle}>{block.caption?.trim() && <caption className="paper-table-caption"><RichTextFlow block={block} field="caption" value={block.caption} /></caption>}<thead><tr>{block.headers.map((header, index) => <th key={index}><RichTextFlow block={block} field={`headers[${index}]`} value={header} /></th>)}</tr></thead><tbody>{block.rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex}><RichTextFlow block={block} field={`rows[${rowIndex}][${cellIndex}]`} value={cell} /></td>)}</tr>)}</tbody></table>;
  if (block.type === "statBlock") { const fields = (group: StatFieldGroup) => block.lines.map((line, index) => resolveStatFieldGroup(line, project.settings.theme) === group ? <div className="stat-line" key={index}><b><InlineRuns block={block} field={`lines[${index}].label`} value={line.label} /></b> <RichTextFlow block={block} field={`lines[${index}].value`} value={line.value} /></div> : null); return <div {...blockData} className={`paper-stat ${block.span === "full" ? "paper-full" : ""}`} style={indentStyle}><h4><InlineRuns block={block} field="name" value={block.name} /> <small><InlineRuns block={block} field="english" value={block.english ?? ""} /></small></h4>{block.creatureType && <p className="stat-creature-type"><InlineRuns block={block} field="creatureType" value={block.creatureType} /></p>}{fields("core")}<div className="stat-abilities">{statAbilities(block).map((ability, index) => <span key={ability.label}><b>{ability.label}</b> <InlineRuns block={block} field={`abilities[${index}].value`} value={ability.value} /></span>)}</div>{fields("other")}{block.actions.map((action, index) => <div className={`stat-action stat-action-${action.kind ?? "action"}`} key={index}>{action.kind && action.kind !== "action" && <span className="stat-action-kind">{({ trait: "特性", reaction: "反应", legendary: "传奇动作", action: "动作" } as const)[action.kind]}</span>}<b><InlineRuns block={block} field={`actions[${index}].name`} value={action.name} /></b> <RichTextFlow block={block} field={`actions[${index}].text`} value={action.text} /></div>)}</div>; }
  if (block.type === "image") return <ImagePreview block={block} project={project} blockId={blockId} />;
  if (block.type === "divider") {
    const { color, thicknessPt, style } = resolveDivider(block);
    // The paper preview mirrors the exported rule, including the chosen fade.
    return <div {...blockData} className="paper-divider" style={{ height: `${Math.max(1, thicknessPt * 1.6)}px`, background: dividerPreviewBackground(color, style) }} />;
  }
  if (block.type === "toc") return null;
  return <div {...blockData} className="paper-page-break">分页</div>;
}

function labelForBlock(block: Block): string {
  if (block.type === "heading") return safeHeadingLevelLabel(block.level);
  if (block.type === "callout") return "提示框";
  if (block.type === "list") return "列表";
  if (block.type === "table") return "表格";
  if (block.type === "statBlock") return "生物资料块";
  if (block.type === "image") return "图片";
  if (block.type === "pageBreak") return "分页";
  if (block.type === "divider") return "分隔线";
  if (block.type === "toc") return "目录";
  return "正文段落";
}

function CalloutMarkers({ marker }: { marker: CalloutMarker }) {
  if (marker === "none") return null;
  return <span className={`callout-markers marker-${marker}`} aria-hidden="true"><i /><i /><i /><i /></span>;
}

function markerLabel(marker: CalloutMarker): string {
  const labels: Readonly<Record<CalloutMarker, string>> = {
    none: "无角标",
    "circle-filled": "实心圆",
    "circle-outline": "空心圆",
    "square-filled": "实心方",
    "square-outline": "空心方",
    "triangle-filled": "实心三角",
    "triangle-outline": "空心三角",
  };
  // Legacy or hand-edited blocks can carry an unknown marker; never crash a label map.
  return labels[marker] ?? "无角标";
}

function calloutVariantLabel(variant: CalloutBlock["variant"]): string {
  const labels: Readonly<Record<CalloutBlock["variant"], string>> = { readAloud: "朗读文本", dmNote: "DM 提示", important: "重要信息", warning: "警告", story: "故事旁白" };
  return labels[variant] ?? "提示框";
}

function supportedImageMimeType(file: File): "image/png" | "image/jpeg" | "application/pdf" | null {
  const type = file.type.toLowerCase();
  if (type === "image/png" || type === "image/jpeg" || type === "application/pdf") return type;
  const extension = file.name.split(".").pop()?.toLowerCase();
  if (extension === "png") return "image/png";
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg";
  if (extension === "pdf") return "application/pdf";
  return null;
}

function imageLayoutLabel(layout: ImageBlock["layout"]): string {
  const labels: Readonly<Record<ImageBlock["layout"], string>> = { "column-inline": "单栏原地", "column-top": "单栏页顶", "span-inline": "跨栏原地", "span-wide": "跨栏放大（不出血）", "span-top": "跨栏页顶", "half-page": "半页图", "page-top": "页面主图", "character-inline": "透明插图" };
  return labels[layout] ?? "单栏原地";
}

function pageMapStyle(settings: ReturnType<typeof resolveImageLayout>, page: { width: number; height: number }): React.CSSProperties {
  return {
    left: `${Math.max(0, Math.min(100, settings.pageXmm / page.width * 100))}%`,
    top: `${Math.max(0, Math.min(100, settings.pageYmm / page.height * 100))}%`,
    width: `${Math.max(4, Math.min(100, settings.widthMm / page.width * 100))}%`,
    height: settings.heightMm ? `${Math.max(4, Math.min(100, settings.heightMm / page.height * 100))}%` : undefined,
  };
}

