import JSZip from "jszip";
import { invoke } from "@tauri-apps/api/core";
import { isDesktop } from "./desktop";
import { assetFileName, createId, ensureRequiredMetadata, normalizeChapters, starterProject } from "./model";
import type { Project } from "./model";
import { defaultTheme, isThemeName } from "./themes";

const STORAGE_KEY = "dnd-module-studio-project-v1";
const BACKUP_KEY = "dnd-module-studio-project-backup-v1";
const LARGE_PROJECT_DB = "dnd-module-studio-projects";
const LARGE_PROJECT_STORE = "autosave";
const AUTOSAVE_KEY = "current";
const AUTOSAVE_BACKUP_KEY = "backup";

export interface AutosaveResult { ok: boolean; error?: string }

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function desktopAutosave(action: "read" | "write" | "read_backup" | "clear_backup", data?: string, backup?: boolean): Promise<string | null> {
  return invoke<string | null>("autosave_project", { action, data, backup });
}

async function browserRead(key: string): Promise<string | null> {
  if (typeof indexedDB === "undefined") return localStorage.getItem(key === AUTOSAVE_KEY ? STORAGE_KEY : BACKUP_KEY);
  const db = await openAutosaveDb();
  try {
    return await new Promise<string | null>((resolve, reject) => {
      const store = db.transaction(LARGE_PROJECT_STORE, "readonly").objectStore(LARGE_PROJECT_STORE);
      const request = store.get(key);
      request.onsuccess = () => {
        if (typeof request.result === "string") { resolve(request.result); return; }
        if (key !== AUTOSAVE_KEY) { resolve(null); return; }
        const legacy = store.get(STORAGE_KEY);
        legacy.onsuccess = () => resolve(typeof legacy.result === "string" ? legacy.result : null);
        legacy.onerror = () => reject(legacy.error);
      };
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

async function browserWrite(serialized: string, backup: boolean): Promise<void> {
  if (typeof indexedDB === "undefined") {
    if (!saveProject(JSON.parse(serialized), { backup })) throw new Error("浏览器本地存储空间不足");
    return;
  }
  const db = await openAutosaveDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(LARGE_PROJECT_STORE, "readwrite");
      const store = transaction.objectStore(LARGE_PROJECT_STORE);
      const request = store.get(AUTOSAVE_KEY);
      request.onsuccess = () => {
        const previous = request.result as string | undefined;
        if (previous && backup && !sameProjectContent(previous, serialized)) store.put(previous, AUTOSAVE_BACKUP_KEY);
        store.put(serialized, AUTOSAVE_KEY);
      };
      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("自动保存写入失败"));
      transaction.onabort = () => reject(transaction.error ?? new Error("自动保存写入被取消"));
    });
  } finally { db.close(); }
}

export function loadProject(): Project | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? migrateProject(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function loadProjectBackup(): Project | null {
  try {
    const raw = localStorage.getItem(BACKUP_KEY);
    if (raw && sameProjectContent(raw, localStorage.getItem(STORAGE_KEY))) return null;
    return raw ? migrateProject(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function clearProjectBackup(): void {
  try { localStorage.removeItem(BACKUP_KEY); } catch { /* storage may be unavailable */ }
}

function sameProjectContent(left: string, right: string | null): boolean {
  if (!right) return false;
  try {
    const { updatedAt: _leftTime, ...a } = JSON.parse(left);
    const { updatedAt: _rightTime, ...b } = JSON.parse(right);
    return JSON.stringify(a) === JSON.stringify(b);
  } catch { return false; }
}

export function saveProject(project: Project, options: { backup?: boolean } = {}): boolean {
  const serialized = JSON.stringify(project);
  if (serialized.length > 4_000_000) return false;
  try {
    const previous = localStorage.getItem(STORAGE_KEY);
    if (previous && options.backup !== false && !sameProjectContent(previous, serialized)) localStorage.setItem(BACKUP_KEY, previous);
    localStorage.setItem(STORAGE_KEY, serialized);
    return true;
  } catch {
    return false;
  }
}

export async function saveProjectAsync(project: Project, options: { backup?: boolean } = {}): Promise<AutosaveResult> {
  try {
    const serialized = JSON.stringify(project);
    if (isDesktop()) await desktopAutosave("write", serialized, options.backup !== false);
    else await browserWrite(serialized, options.backup !== false);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

export async function loadProjectAsync(): Promise<Project | null> {
  try {
    const raw = isDesktop() ? await desktopAutosave("read") : await browserRead(AUTOSAVE_KEY);
    if (raw) return migrateProject(JSON.parse(raw));
  } catch {
    // A damaged primary snapshot can still leave a usable recovery copy.
  }
  return loadProject();
}

export async function loadProjectBackupAsync(): Promise<Project | null> {
  try {
    const raw = isDesktop() ? await desktopAutosave("read_backup") : await browserRead(AUTOSAVE_BACKUP_KEY);
    const primary = isDesktop() ? await desktopAutosave("read") : await browserRead(AUTOSAVE_KEY);
    if (raw && !sameProjectContent(raw, primary)) return migrateProject(JSON.parse(raw));
  } catch { /* Legacy backup may still be available. */ }
  return loadProjectBackup();
}

export async function clearProjectBackupAsync(): Promise<void> {
  if (isDesktop()) { await desktopAutosave("clear_backup"); clearProjectBackup(); return; }
  if (typeof indexedDB === "undefined") { clearProjectBackup(); return; }
  const db = await openAutosaveDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(LARGE_PROJECT_STORE, "readwrite");
      transaction.objectStore(LARGE_PROJECT_STORE).delete(AUTOSAVE_BACKUP_KEY);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  } finally { db.close(); }
  clearProjectBackup();
}

function openAutosaveDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(LARGE_PROJECT_DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(LARGE_PROJECT_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("无法打开自动保存存储"));
    request.onblocked = () => reject(new Error("自动保存存储被占用"));
  });
}

export async function exportProject(project: Project): Promise<Blob> {
  if (new Set(project.assets.map(asset => asset.id)).size !== project.assets.length) throw new Error("项目包含重复图片资源 ID");
  const zip = new JSZip();
  // IDs are references, not filenames. Keep metadata even when a filename is sanitized.
  const assetManifest = project.assets.map((asset, index) => ({
    id: asset.id, name: asset.name, mimeType: asset.mimeType,
    path: `assets/${assetFileName(asset, index)}`,
  }));
  zip.file("project.json", JSON.stringify({ ...project, chapters: undefined, assets: undefined, assetManifest }, null, 2));
  project.chapters.forEach((chapter, index) => {
    const number = String(index + 1).padStart(Math.max(3, String(project.chapters.length).length), "0");
    zip.file(`chapters/${number}-${slugify(chapter.title)}.json`, JSON.stringify(chapter, null, 2));
  });
  project.assets.forEach((asset, index) => {
    const [header, body] = asset.dataUrl.split(",");
    if (header && body) {
      zip.file(assetManifest[index].path, body, { base64: true });
    }
  });
  zip.file("README.txt", "D&D Module Studio project package. Open with the editor.");
  return zip.generateAsync({ type: "blob" });
}

export async function importProject(file: File): Promise<Project> {
  return importProjectData(file.name, new Uint8Array(await file.arrayBuffer()));
}

/**
 * Import a project from raw bytes. The desktop build reads the chosen file
 * through the native filesystem plugin, so it has bytes and a filename rather
 * than a `File` object.
 */
export async function importProjectData(name: string, bytes: Uint8Array): Promise<Project> {
  if (name.toLowerCase().endsWith(".json")) {
    return migrateProject(JSON.parse(new TextDecoder().decode(bytes)));
  }
  const zip = await JSZip.loadAsync(bytes);
  const projectJson = await zip.file("project.json")?.async("string");
  if (!projectJson) throw new Error("项目包缺少 project.json");
  const { assetManifest, ...metadata } = JSON.parse(projectJson);
  const base = migrateProject(metadata);
  const chapterFiles = Object.keys(zip.files).filter((name) => name.startsWith("chapters/") && name.endsWith(".json"));
  base.chapters = normalizeChapters(await Promise.all(
    chapterFiles.sort((left, right) => {
      const leftNumber = Number(/^chapters\/(\d+)/.exec(left)?.[1]);
      const rightNumber = Number(/^chapters\/(\d+)/.exec(right)?.[1]);
      return leftNumber - rightNumber || left.localeCompare(right);
    }).map(async (name) => JSON.parse(await zip.files[name].async("string"))),
  ), base.settings);
  base.assets = [];
  if (assetManifest !== undefined) {
    if (!Array.isArray(assetManifest)) throw new Error("项目包资源清单格式无效");
    for (const entry of assetManifest) {
      if (!entry || typeof entry.id !== "string" || typeof entry.name !== "string" || typeof entry.mimeType !== "string" || typeof entry.path !== "string" || !entry.path.startsWith("assets/") || entry.path.includes("..") || entry.path.includes("\\")) {
        throw new Error("项目包资源清单格式无效");
      }
      const resource = zip.file(entry.path);
      if (!resource) throw new Error(`项目包缺少图片资源：${entry.name}`);
      const data = await resource.async("base64");
      base.assets.push({ id: entry.id, name: entry.name, mimeType: entry.mimeType, dataUrl: `data:${entry.mimeType};base64,${data}` });
    }
    return base;
  }
  for (const name of Object.keys(zip.files).filter((candidate) => candidate.startsWith("assets/") && !zip.files[candidate].dir)) {
    const data = await zip.files[name].async("base64");
    const extension = name.split(".").pop()?.toLowerCase() || "png";
    const mimeType = extension === "jpg" || extension === "jpeg" ? "image/jpeg" : extension === "pdf" ? "application/pdf" : `image/${extension}`;
    base.assets.push({
      id: name.split("/").pop()!.split(".")[0],
      name: name.split("/").pop()!,
      mimeType,
      dataUrl: `data:${mimeType};base64,${data}`,
    });
  }
  return base;
}

/**
 * Read a project written by any editor version into the current document model.
 *
 * Compatibility policy: the mandatory “序” is added (with the default template)
 * when a legacy document has none, blank title/subtitle/author/version fields
 * receive non-empty defaults, and the automatic contents block is repaired. The
 * project therefore stays openable and save/compile-valid without manual edits,
 * while every chapter and block keeps its identity and content.
 *
 * @param input Parsed project JSON from a file, package, or local autosave.
 * @returns A project in the current model, with a “序” first.
 */
export function migrateProject(input: unknown): Project {
  if (!input || typeof input !== "object") throw new Error("项目文件格式无效");
  const raw = input as Partial<Project> & { schemaVersion?: unknown };
  const version = Number(raw.schemaVersion ?? 1);
  if (!Number.isFinite(version) || version > 1) throw new Error(`项目版本 ${String(raw.schemaVersion)} 高于当前编辑器支持的版本`);
  const base = structuredClone(starterProject);
  // The starter example's title/subtitle/author/version are its own identity;
  // a migrated project must not inherit them. Required metadata defaults come
  // from `ensureRequiredMetadata` below instead.
  const { title: _baseTitle, subtitle: _baseSubtitle, author: _baseAuthor, version: _baseVersion, id: _baseId, ...baseTemplate } = base;
  const rawSettings = (raw.settings ?? {}) as Record<string, unknown>;
  const theme = rawSettings.theme;
  if (theme !== undefined && !isThemeName(theme)) throw new Error(`项目主题不受支持：${String(theme)}`);
  const officialLayout = rawSettings.officialLayout;
  if (officialLayout !== undefined && officialLayout !== "adapted" && officialLayout !== "strict") throw new Error(`项目主题布局不受支持：${String(officialLayout)}`);
  return ensureRequiredMetadata({
    ...baseTemplate,
    ...raw,
    schemaVersion: 1,
    id: typeof raw.id === "string" && raw.id ? raw.id : createId("project"),
    settings: {
      ...base.settings,
      ...rawSettings,
      // `tallComponentPlacement` was retired once the over-tall rule became
      // unconditional; drop any value a project still carries so it does not look
      // like an active option.
      ...(() => {
        const { tallComponentPlacement: _retired, ...rest } = rawSettings as { tallComponentPlacement?: unknown };
        return rest;
      })(),
      // Projects written before themes were selectable keep the reference style.
      theme: isThemeName(theme) ? theme : defaultTheme,
    },
    // A project without a “序” receives the default template with fresh ids, so
    // migration never shares a chapter identity with the starter example.
    chapters: normalizeChapters(Array.isArray(raw.chapters) ? raw.chapters.map((chapter) => ({
      ...chapter,
      blocks: Array.isArray(chapter.blocks) ? chapter.blocks : [],
    })) : base.chapters, raw.settings),
    assets: Array.isArray(raw.assets) ? raw.assets : [],
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
  } as Project);
}

export function projectNeedsMigration(input: unknown): boolean {
  return Boolean(input && typeof input === "object" && !("schemaVersion" in input));
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-").replace(/^-|-$/g, "") || "chapter";
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
