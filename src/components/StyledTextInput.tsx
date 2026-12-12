import { useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, MutableRefObject } from "react";
import type { RichText } from "../model";
import { inlineRunStyle } from "./InlineRuns";

export interface TextInputHandle {
  range(): { start: number; end: number };
  select(start: number, end: number): void;
  focus(): void;
  focused(): boolean;
}

/** The visible glyphs and the native selection share one DOM line layout. */
export function StyledTextInput({ runs, value, inputRef, label, placeholder, bold, collapsible = false, className, onFocus, onSelect, onKeyDown, onChange }: {
  runs: RichText; value: string; inputRef: MutableRefObject<TextInputHandle | null>;
  label?: string; placeholder?: string; bold: boolean; collapsible?: boolean; className?: string; onFocus(): void; onSelect(): void;
  onKeyDown(event: KeyboardEvent<HTMLElement>): void; onChange(value: string): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const saved = useRef({ start: 0, end: 0 });
  const [collapsed, setCollapsed] = useState(false);
  function range() {
    const root = ref.current;
    const selection = window.getSelection();
    if (root && selection?.rangeCount && root.contains(selection.anchorNode) && root.contains(selection.focusNode)) {
      const selected = selection.getRangeAt(0);
      const prefix = selected.cloneRange();
      prefix.selectNodeContents(root);
      prefix.setEnd(selected.startContainer, selected.startOffset);
      const start = prefix.toString().length;
      saved.current = { start, end: start + selected.toString().length };
    }
    return saved.current;
  }
  function select(start: number, end: number) {
    const root = ref.current;
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const r = document.createRange();
    r.selectNodeContents(root);
    let offset = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const limit = offset + (node.textContent?.length ?? 0);
      if (start >= offset && start <= limit) r.setStart(node, start - offset);
      if (end >= offset && end <= limit) { r.setEnd(node, end - offset); break; }
      offset = limit;
    }
    const s = window.getSelection();
    s?.removeAllRanges();
    s?.addRange(r);
    saved.current = { start, end };
  }
  useLayoutEffect(() => {
    const root = ref.current!;
    inputRef.current = { range, select, focus: () => root.focus(), focused: () => root === document.activeElement };
    return () => { inputRef.current = null; };
  }, [inputRef]);
  const signature = JSON.stringify(runs);
  useLayoutEffect(() => {
    if (composing.current) return;
    const root = ref.current!;
    const fragment = document.createDocumentFragment();
    for (const run of runs) {
      const span = document.createElement("span");
      Object.assign(span.style, inlineRunStyle(run));
      span.textContent = run.text;
      if (run.text) fragment.append(span);
    }
    root.replaceChildren(fragment);
    if (document.activeElement === root) select(Math.min(value.length, saved.current.start), Math.min(value.length, saved.current.end));
  }, [signature, value]);
  function replaceSelection(text: string) {
    const { start, end } = range();
    const pos = start + text.length;
    saved.current = { start: pos, end: pos };
    onChange(value.slice(0, start) + text + value.slice(end));
  }
  function changed() {
    if (composing.current) return;
    range();
    onChange(ref.current?.textContent ?? "");
  }
  return <div className={`auto-grow styled-field${collapsed ? " is-collapsed" : ""}`}>
    <div ref={ref} role="textbox" aria-multiline="true" aria-label={label ?? placeholder}
      data-placeholder={placeholder} className={[
        "styled-field-body",
        className,
      ].filter(Boolean).join(" ")} style={bold ? { fontWeight: 700 } : undefined}
      contentEditable="plaintext-only" suppressContentEditableWarning
      onFocus={onFocus} onBlur={range} onMouseUp={onSelect} onKeyUp={onSelect} onSelect={onSelect}
      onInput={changed} onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; changed(); }}
      onPaste={event => { event.preventDefault(); replaceSelection(event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n")); }}
      onKeyDown={event => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); replaceSelection("\n"); }
        else onKeyDown(event);
      }} />
    {collapsible && <button type="button" className="auto-grow-toggle" aria-expanded={!collapsed}
      aria-label={collapsed ? "展开内容" : "折叠内容"} onClick={event => { event.stopPropagation(); setCollapsed(!collapsed); }}>{collapsed ? "展开" : "折叠"}</button>}
  </div>;
}
