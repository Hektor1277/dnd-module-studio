// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { starterProject } from "../model";
import { clearProjectBackup, loadProject, loadProjectAsync, loadProjectBackup, saveProject, saveProjectAsync } from "../storage";
import { invoke } from "@tauri-apps/api/core";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
afterEach(() => { delete (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__; vi.clearAllMocks(); });

beforeEach(() => localStorage.clear());
it("does not create a recovery prompt merely from reopening an unchanged project", () => {
  saveProject(starterProject);
  saveProject({ ...starterProject, updatedAt: "2030-01-01T00:00:00Z" });
  expect(loadProjectBackup()).toBeNull();
});
it("preserves the last distinct version across repeated saves", () => {
  saveProject(starterProject);
  const edited = { ...starterProject, title: "修改后的标题" };
  saveProject(edited);
  saveProject({ ...edited, updatedAt: "2030-01-01T00:00:00Z" });
  expect(loadProjectBackup()?.title).toBe(starterProject.title);
});
it("can persist a recovered project without recreating the discarded backup", () => {
  saveProject(starterProject);
  saveProject({ ...starterProject, title: "修改后的标题" });
  const recovered = loadProjectBackup()!;
  clearProjectBackup();
  saveProject(recovered, { backup: false });
  saveProject({ ...recovered, updatedAt: "2030-01-01T00:00:00Z" });
  expect(loadProject()?.title).toBe(starterProject.title);
  expect(loadProjectBackup()).toBeNull();
});
it("sends complete large asset snapshots to desktop private storage", async () => {
  (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  vi.mocked(invoke).mockResolvedValue(null);
  const project = structuredClone(starterProject);
  project.assets = [{ id: "large", name: "map.png", mimeType: "image/png", dataUrl: `data:image/png;base64,${"A".repeat(5_000_000)}` }];
  expect(await saveProjectAsync(project)).toEqual({ ok: true });
  expect(invoke).toHaveBeenCalledWith("autosave_project", { action: "write", data: JSON.stringify(project), backup: true });
});
it("reports native write errors and preserves legacy startup recovery", async () => {
  saveProject(starterProject);
  (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  vi.mocked(invoke).mockImplementation(async (_command, args) => {
    if ((args as { action?: string }).action === "write") throw new Error("disk full");
    return null;
  });
  expect(await loadProjectAsync()).toMatchObject({ id: starterProject.id });
  expect(await saveProjectAsync(starterProject)).toEqual({ ok: false, error: "disk full" });
});
