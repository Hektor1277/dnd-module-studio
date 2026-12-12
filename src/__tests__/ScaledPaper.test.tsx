// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ScaledPaper } from "../components/ScaledPaper";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it("scales the sheet without changing logical layout and disconnects on close", () => {
  let resize!: ResizeObserverCallback;
  const disconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) { resize = callback; }
    observe() {}
    disconnect = disconnect;
  });
  const view = render(<ScaledPaper pageSize="A4"><p>正文</p></ScaledPaper>);
  const paper = view.container.querySelector(".paper-preview") as HTMLElement;
  const frame = view.container.querySelector(".paper-frame") as HTMLElement;
  const logicalWidth = paper.style.width;
  const logicalHeight = paper.style.height;
  for (const available of [450, 280, 700]) {
    act(() => resize([{ contentRect: { width: available } } as ResizeObserverEntry], {} as ResizeObserver));
    expect(paper.style.width).toBe(logicalWidth);
    expect(paper.style.height).toBe(logicalHeight);
    expect(parseFloat(frame.style.height)).toBeCloseTo(available * 297 / 210);
  }
  view.unmount();
  expect(disconnect).toHaveBeenCalledOnce();
});
it("updates the physical paper size when the user switches to Letter", () => {
  const view = render(<ScaledPaper pageSize="A4">内容</ScaledPaper>);
  view.rerender(<ScaledPaper pageSize="letter">内容</ScaledPaper>);
  const paper = view.container.querySelector(".paper-preview") as HTMLElement;
  expect(parseFloat(paper.style.width)).toBeCloseTo(612);
  expect(parseFloat(paper.style.height)).toBeCloseTo(792);
});
it("grows a fitContent sheet with its content instead of scrolling inside the page", () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(window.HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(1600);
  const view = render(<ScaledPaper pageSize="A4" fitContent><p>较长的章节正文</p></ScaledPaper>);
  const paper = view.container.querySelector(".paper-preview") as HTMLElement;
  const frame = view.container.querySelector(".paper-frame") as HTMLElement;
  // No fixed page height: the sheet owns exactly its content height, so the
  // preview pane is the only scroll container.
  expect(paper.style.height).toBe("auto");
  expect(parseFloat(paper.style.minHeight)).toBeCloseTo(841.89, 1);
  expect(parseFloat(frame.style.height)).toBeCloseTo(1600, 3);
});
it("updates the physical paper size when the user switches to Letter", () => {
  const view = render(<ScaledPaper pageSize="A4">内容</ScaledPaper>);
  view.rerender(<ScaledPaper pageSize="letter">内容</ScaledPaper>);
  const paper = view.container.querySelector(".paper-preview") as HTMLElement;
  expect(parseFloat(paper.style.width)).toBeCloseTo(612);
  expect(parseFloat(paper.style.height)).toBeCloseTo(792);
});

it("renders paginated sheets on a transparent canvas without scrolling inside the paper", () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(window.HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(1800);
  const view = render(<ScaledPaper pageSize="A4" fitContent paginated><section className="paper-page">第一页</section></ScaledPaper>);
  expect(view.container.querySelector(".paper-preview.is-paginated")).toBeTruthy();
  expect(view.container.querySelector(".paper-content.paper-paginated")).toBeTruthy();
  const paper = view.container.querySelector(".paper-preview") as HTMLElement;
  expect(paper.style.height).toBe("auto");
  // The frame still reserves the scaled footprint, so the pane is the only scroll layer.
  expect(parseFloat((view.container.querySelector(".paper-frame") as HTMLElement).style.height)).toBeCloseTo(1800, 3);
});
