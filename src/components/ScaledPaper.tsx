import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { pageDimensions } from "../model";
import type { Project } from "../model";

/**
 * Lay out once at paper size; shrinking the pane must not reflow the document.
 *
 * `fitContent` grows the sheet vertically to hold its content instead of
 * clipping it to one page. The preview uses that mode so the only scroll
 * container is the preview pane itself: the sheet's own box always matches its
 * content, so it never introduces a nested scrollbar.
 *
 * With `paginated` the sheet becomes a transparent canvas for several white page
 * sheets with gaps between them (see PaperPagination); the frame still reserves
 * the scaled footprint of the whole stack, so it remains the only scroll layer.
 *
 * @param pageSize Physical page size of the project.
 * @param children Sheet content, laid out at A4/Letter logical width.
 * @param fitContent Grow the sheet with its content instead of a fixed page height.
 * @param paginated Render a transparent multi-sheet canvas instead of one white sheet.
 * @returns The scaled sheet inside a frame that reserves its scaled footprint.
 */
export function ScaledPaper({ pageSize, children, fitContent = false, paginated = false }: { pageSize: Project["settings"]["pageSize"]; children: ReactNode; fitContent?: boolean; paginated?: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [availableWidth, setAvailableWidth] = useState<number>();
  const [contentHeight, setContentHeight] = useState<number>();
  const page = pageDimensions(pageSize);
  const width = page.width / 25.4 * 72;
  const height = page.height / 25.4 * 72;
  const scale = (availableWidth ?? width) / width;
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const update = (value: number) => { if (value > 0) setAvailableWidth(value); };
    update(element.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(entries => update(entries[0].contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!fitContent) { setContentHeight(undefined); return; }
    const element = sheet.current;
    if (!element) return;
    const update = () => { if (element.offsetHeight > 0) setContentHeight(element.offsetHeight); };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [fitContent]);
  const logicalHeight = fitContent ? Math.max(height, contentHeight ?? 0) : height;
  return <div className="paper-frame" ref={frame} style={{ height: logicalHeight * scale }}>
    <div
      className={`paper-preview${paginated ? " is-paginated" : ""}`}
      ref={sheet}
      style={{
        width,
        ...(fitContent ? { height: "auto", minHeight: height } : { height, aspectRatio: `${page.width} / ${page.height}` }),
        transform: `scale(${scale})`,
      }}
    >
      <div className={`paper-content${paginated ? " paper-paginated" : ""}`}>{children}</div>
    </div>
  </div>;
}
