/**
 * Desktop file access.
 *
 * A plain `<a download>` click is silently ignored inside the Tauri WebView,
 * which is why the export button previously looked dead. The desktop build
 * therefore goes through native dialogs. Those live in Rust rather than in the
 * frontend plugin layer because the `fs` plugin's default permission set only
 * grants read access to app-specific directories, so a frontend write to a
 * user-chosen path would be denied.
 *
 * The browser build has no native dialogs, so callers fall back to a download
 * and an `<input type="file">`.
 */
import { invoke } from "@tauri-apps/api/core";

export function isDesktop(): boolean {
  // Several fixtures server-render App in plain Node, where there is no window.
  if (typeof window === "undefined") return false;
  const internals = (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  return Boolean(internals && typeof internals === "object");
}

/** Strip characters that are invalid in a Windows filename. */
export function safeFileName(value: string, fallback = "dnd-project"): string {
  const cleaned = value
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 120);
  return cleaned || fallback;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export type SaveResult = { status: "saved"; path: string } | { status: "cancelled" } | { status: "unsupported" };

/**
 * Decode the native compiler's PDF data URL into bytes.
 *
 * Compile results arrive as `data:application/pdf;base64,...`. A large module
 * (the source-positioned replica reaches roughly 22 MB) is unreliable when a
 * WebView `<iframe>` loads that data URL directly, so the editor displays the
 * PDF through a Blob URL instead. Exporting needs the raw bytes, and a malformed
 * payload must fail before anything is written to disk.
 *
 * @param dataUrl Base64 PDF data URL returned by the native compiler.
 * @returns Decoded PDF bytes, or null when the payload is not a base64 PDF data URL.
 */
export function pdfDataUrlToBytes(dataUrl: string): Uint8Array<ArrayBuffer> | null {
  const prefix = "data:application/pdf;base64,";
  if (!dataUrl.startsWith(prefix)) return null;
  const payload = dataUrl.slice(prefix.length);
  if (!payload) return null;
  try {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    // atob rejects non-base64 payloads such as a truncated or plain-text result.
    return null;
  }
}

/**
 * Ask the user where to write `data` and write it there. `unsupported` means no
 * native dialog is available, so the caller falls back to a browser download.
 *
 * Pass `targetPath` to write straight to a file the user already chose, which is
 * what a plain "save" needs; omit it to prompt, which is what "save as" needs.
 *
 * The underlying native command is the project-package writer, so exported PDF
 * bytes are saved through the same dialog; its title and extension filter still
 * say "project package" until the backend exposes a dedicated file writer.
 */
export async function saveFileAs(
  data: Blob | Uint8Array,
  defaultName: string,
  targetPath?: string,
): Promise<SaveResult> {
  if (!isDesktop()) return { status: "unsupported" };
  const bytes = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data;
  const path = await invoke<string | null>("save_project_package", {
    defaultName,
    dataBase64: toBase64(bytes),
    targetPath: targetPath ?? null,
  });
  return path ? { status: "saved", path } : { status: "cancelled" };
}

export type OpenedFile = { path: string; name: string; bytes: Uint8Array };

/**
 * Ask the user for a project file. Returns `null` when the dialog was
 * cancelled, or `unsupported` when the caller should use an `<input type="file">`.
 */
export async function openProjectFile(): Promise<OpenedFile | null | "unsupported"> {
  if (!isDesktop()) return "unsupported";
  const picked = await invoke<{ path: string; name: string; dataBase64: string } | null>("open_project_package");
  if (!picked) return null;
  return { path: picked.path, name: picked.name, bytes: fromBase64(picked.dataBase64) };
}
