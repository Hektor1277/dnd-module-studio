import { describe, expect, it } from "vitest";
import { runtimeOptionUsable, unverifiedBundledRuntime, type RuntimeOption } from "../runtime-contract";

describe("installer runtime contract", () => {
  it("keeps bundled candidates unverified and without an executable path", () => {
    const option = unverifiedBundledRuntime("bundled-minimal-texlive-2025");
    expect(option.availability).toBe("unverified");
    expect(option.usable).toBe(false);
    expect(option.location).toEqual({ kind: "none", path: null });
    expect(option.version.display).toBeNull();
    expect(option.size.known).toBe(false);
    expect(runtimeOptionUsable(option)).toBe(false);
  });

  it("requires verified evidence and both probes before allowing compilation", () => {
    const option: RuntimeOption = {
      ...unverifiedBundledRuntime("bundled-extended-texlive-2025"),
      availability: "ready",
      usable: true,
      verification: { state: "verified", evidenceId: "fixture", checkedAt: "2026-11-15T00:00:00Z" },
      tools: {
        xelatex: { executable: "xelatex", available: true, path: "C:/app/runtime/xelatex.exe", version: "fixture", exitCode: 0, message: null },
        latexmk: { executable: "latexmk", available: true, path: "C:/app/runtime/latexmk.exe", version: "fixture", exitCode: 0, message: null },
      },
    };
    expect(runtimeOptionUsable(option)).toBe(true);
    expect(runtimeOptionUsable({ ...option, verification: { ...option.verification, evidenceId: null } })).toBe(false);
    expect(runtimeOptionUsable({ ...option, tools: { ...option.tools, latexmk: null } })).toBe(false);
  });
});
