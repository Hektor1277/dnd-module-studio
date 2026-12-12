import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MutableRefObject, ReactNode } from "react";

export interface AutoGrowTextareaProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** Accessible name; the editor's labelled fields keep their previous names. */
  ariaLabel?: string;
  /** Class applied to the textarea itself, so existing field styles keep working. */
  className?: string;
  /** Mark the field invalid without hiding its content. */
  invalid?: boolean;
  /**
   * Offer a collapse control. Paragraph-like text shows its whole content by
   * default and can be folded to a fixed number of scrollable rows; titles never
   * collapse because a clipped title is exactly what this component prevents.
   */
  collapsible?: boolean;
  /** Visible rows when collapsed; the field scrolls internally while collapsed. */
  collapsedRows?: number;
  /** Expose the underlying textarea, e.g. to read the selection for rich text. */
  textareaRef?: MutableRefObject<HTMLTextAreaElement | null>;
  /** Selection/caret change notification, including focus and arrow-key moves. */
  onSelect?: (element: HTMLTextAreaElement) => void;
  onFocus?: (element: HTMLTextAreaElement) => void;
  onBlur?: (element: HTMLTextAreaElement) => void;
  /** Keyboard handler used for rich-text shortcuts (Ctrl+B/I/U, Ctrl+Shift+X). */
  onKeyDown?: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
  /** Styled mirror of the textarea content, shown behind a transparent textarea. */
  overlay?: ReactNode;
}

/**
 * Textarea that grows with its content and optionally folds.
 *
 * Every single-line input in the left editing surface previously clipped long
 * text. This field renders the full authored value: the DOM height follows
 * `scrollHeight` after each change, so what the user typed is what they see.
 * When `collapsible` is set the user can fold it to a fixed, internally
 * scrollable height and expand it again; the folded state is local UI state and
 * is not written to the project model.
 *
 * @param props Field value, change handler and presentation options.
 * @returns Wrapper with the growing textarea and optional fold control.
 */
export function AutoGrowTextarea({ value, onChange, placeholder, ariaLabel, className, invalid = false, collapsible = false, collapsedRows = 3, textareaRef, onSelect, onFocus, onBlur, onKeyDown, overlay }: AutoGrowTextareaProps) {
  const textarea = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const input = textarea.current;
    const mirror = input?.nextElementSibling;
    if (!overlay || !input || !(mirror instanceof HTMLElement)) return;
    const sync = () => {
      mirror.style.width = input.clientWidth + "px";
      mirror.style.height = input.clientHeight + "px";
      mirror.scrollTop = input.scrollTop;
    };
    sync();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(sync);
    observer?.observe(input);
    input.addEventListener("scroll", sync);
    return () => { observer?.disconnect(); input.removeEventListener("scroll", sync); };
  }, [Boolean(overlay)]);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    const element = textarea.current;
    if (!element) return;
    if (collapsed || globalThis.CSS?.supports?.("field-sizing", "content")) {
      element.style.height = "";
      return;
    }
    element.style.height = "auto";
    // jsdom and other non-layout environments report 0; leaving the CSS height
    // in place keeps the field usable there without inventing a size.
    if (element.scrollHeight > 0) element.style.height = `${element.scrollHeight}px`;
  }, [value, collapsed]);
  const wrapperClass = ["auto-grow", collapsed ? "is-collapsed" : "", overlay ? "has-rich-overlay" : ""].filter(Boolean).join(" ");
  return <div className={wrapperClass}>
    <textarea
      ref={(element) => {
        textarea.current = element;
        if (textareaRef) textareaRef.current = element;
      }}
      className={className}
      rows={collapsed ? collapsedRows : 1}
      value={value}
      placeholder={placeholder}
      aria-label={ariaLabel}
      aria-invalid={invalid || undefined}
      onChange={(event) => onChange(event.target.value)}
      onSelect={(event) => onSelect?.(event.currentTarget)}
      onFocus={(event) => onFocus?.(event.currentTarget)}
      onBlur={(event) => onBlur?.(event.currentTarget)}
      onKeyDown={onKeyDown}
    />
    {overlay}
    {collapsible && <button type="button" className="auto-grow-toggle" aria-expanded={!collapsed} aria-label={collapsed ? "展开内容" : "折叠内容"} onClick={(event) => { event.stopPropagation(); setCollapsed((current) => !current); }}>{collapsed ? "展开" : "折叠"}</button>}
  </div>;
}
