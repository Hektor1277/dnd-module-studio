import { describe, expect, it, vi } from "vitest";
import { pdfDataUrlToBytes } from "../desktop";

// desktop.ts imports the Tauri bridge; decoding itself is pure and must not call it.
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

describe("PDF data URL decoding", () => {
  it("decodes the native compiler's base64 PDF payload into bytes", () => {
    const bytes = pdfDataUrlToBytes("data:application/pdf;base64,JVBERi0xLjQK");
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(bytes!).toString("utf8")).toBe("%PDF-1.4\n");
  });

  it("decodes an empty PDF stream without failing", () => {
    const bytes = pdfDataUrlToBytes("data:application/pdf;base64,");
    // An empty payload cannot describe a PDF, so the caller gets a clear null.
    expect(bytes).toBeNull();
  });

  it("rejects non-PDF and malformed payloads", () => {
    expect(pdfDataUrlToBytes("")).toBeNull();
    expect(pdfDataUrlToBytes("data:image/png;base64,AAAA")).toBeNull();
    expect(pdfDataUrlToBytes("data:application/pdf;base64,not base64!")).toBeNull();
    expect(pdfDataUrlToBytes("data:application/pdf,JVBERi0xLjQK")).toBeNull();
  });
});
