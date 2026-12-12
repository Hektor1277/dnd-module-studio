// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ResizablePreview } from "../components/ResizablePreview";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it("supports keyboard sizing, bounds, window changes and resetting the width", () => {
  let notify!: ResizeObserverCallback;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) { notify = callback; }
    observe() {}
    disconnect() {}
  });
  render(<div><ResizablePreview>预览</ResizablePreview></div>);
  const resize = (width: number) => act(() => notify([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver));
  resize(1000);
  const handle = screen.getByRole("separator", { name: "调整预览宽度" });
  expect(handle.getAttribute("aria-valuenow")).toBe("440");
  fireEvent.keyDown(handle, { key: "ArrowLeft" });
  expect(handle.getAttribute("aria-valuenow")).toBe("460");
  fireEvent.keyDown(handle, { key: "End" });
  expect(handle.getAttribute("aria-valuenow")).toBe("740");
  resize(800);
  expect(handle.getAttribute("aria-valuenow")).toBe("540");
  fireEvent.keyDown(handle, { key: "Home" });
  expect(handle.getAttribute("aria-valuenow")).toBe("240");
  fireEvent.doubleClick(handle);
  expect(handle.getAttribute("aria-valuenow")).toBe("352");
});
