import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

export function ResizablePreview({ children }: { children: ReactNode }) {
  const region = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; width: number }>();
  const [stageWidth, setStageWidth] = useState(0);
  const [preferredWidth, setPreferredWidth] = useState<number>();
  const maximum = stageWidth > 560 ? stageWidth - 260 : stageWidth;
  const minimum = Math.min(240, maximum);
  const clamp = (value: number) => Math.min(maximum, Math.max(minimum, value));
  const width = clamp(preferredWidth ?? (stageWidth > 560 ? stageWidth * .44 : stageWidth));
  useEffect(() => {
    const parent = region.current?.parentElement;
    if (!parent) return;
    setStageWidth(parent.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(entries => setStageWidth(entries[0].contentRect.width));
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);
  return <div className="preview-region" ref={region} style={{ width: stageWidth ? width : "44%" }}>
    <div className="preview-resizer" role="separator" aria-label="调整预览宽度" aria-orientation="vertical"
      aria-valuemin={Math.round(minimum)} aria-valuemax={Math.round(maximum)} aria-valuenow={Math.round(width)}
      aria-valuetext={`${Math.round(width)} 像素`} tabIndex={0} title="拖动调整预览宽度；左右方向键微调；双击恢复默认"
      onDoubleClick={() => setPreferredWidth(undefined)}
      onKeyDown={event => {
        const step = event.shiftKey ? 50 : 20;
        const next = event.key === "ArrowLeft" ? width + step : event.key === "ArrowRight" ? width - step : event.key === "Home" ? minimum : event.key === "End" ? maximum : undefined;
        if (next !== undefined) { event.preventDefault(); setPreferredWidth(clamp(next)); }
      }}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus();
        drag.current = { x: event.clientX, width };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        if (drag.current) setPreferredWidth(clamp(drag.current.width + drag.current.x - event.clientX));
      }}
      onPointerUp={event => {
        drag.current = undefined;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={() => { drag.current = undefined; }}
      onLostPointerCapture={() => { drag.current = undefined; }}
    />
    {children}
  </div>;
}
