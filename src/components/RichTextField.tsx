import { useCallback, useEffect, useMemo, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MutableRefObject } from "react";
import { AutoGrowTextarea } from "./AutoGrowTextarea";
import { useRichTextToolbar } from "./RichTextContext";
import type { RichFieldHandle } from "./RichTextContext";
import { applyInlineFormatting, formattingAt, formattingInRange, inlineMarkOrder, richFieldPlain, richFieldRuns, runsAfterTextEdit, setRichField } from "../model";
import { InlineRuns } from "./InlineRuns";
import { StyledTextInput, type TextInputHandle } from "./StyledTextInput";
import type { Block, InlineColor, InlineFormatPatch, InlineFormatting, InlineMark, InlineSize, RichText } from "../model";

/** Style the caret keeps while typing after a collapsed-selection toolbar action. */
interface PendingStyle {
  marks: Set<InlineMark>;
  color?: InlineColor;
  size: InlineSize;
}

function pendingFromFormatting(formatting: InlineFormatting): PendingStyle {
  const marks = new Set<InlineMark>();
  if (formatting.bold) marks.add("bold");
  if (formatting.italic) marks.add("italic");
  if (formatting.underline) marks.add("underline");
  if (formatting.strike) marks.add("strike");
  return { marks, color: formatting.color, size: formatting.size };
}

function formattingFromPending(pending: PendingStyle): InlineFormatting {
  return {
    bold: pending.marks.has("bold"),
    italic: pending.marks.has("italic"),
    underline: pending.marks.has("underline"),
    strike: pending.marks.has("strike"),
    color: pending.color,
    size: pending.size,
  };
}

function applyPatchToPending(pending: PendingStyle, patch: InlineFormatPatch): PendingStyle {
  const next: PendingStyle = { marks: new Set(pending.marks), color: pending.color, size: pending.size };
  if (patch.mark) {
    if (next.marks.has(patch.mark)) next.marks.delete(patch.mark);
    else next.marks.add(patch.mark);
  }
  if (patch.color !== undefined) next.color = patch.color ?? undefined;
  if (patch.size !== undefined) next.size = patch.size;
  return next;
}

/** Force an explicit style over a freshly inserted range (used for pending typing style). */
function applyStyleToRange(runs: RichText, start: number, end: number, target: PendingStyle, defaultBold: boolean): RichText {
  let next = runs;
  for (const mark of inlineMarkOrder) {
    if (formattingAt(next, start, defaultBold)[mark] !== target.marks.has(mark)) next = applyInlineFormatting(next, start, end, { mark }, defaultBold);
  }
  const current = formattingAt(next, start);
  if ((current.color ?? undefined) !== (target.color ?? undefined)) next = applyInlineFormatting(next, start, end, { color: target.color ?? null });
  if (current.size !== target.size) next = applyInlineFormatting(next, start, end, { size: target.size });
  return next;
}

export interface RichTextFieldProps {
  /** Block that owns the text field. */
  block: Block;
  /** Field path, e.g. `text`, `items[0]`, `rows[1][2]`, `actions[0].text`. */
  field: string;
  /** Block update callback; the field writes plain text and runs together. */
  update: (mutator: (block: Block) => Block) => void;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
  collapsible?: boolean;
  collapsedRows?: number;
  textareaRef?: MutableRefObject<HTMLTextAreaElement | null>;
  /** Show the styled mirror for multiline body fields; title-like fields stay plain. */
  formattingOverlay?: boolean;
  defaultBold?: boolean;
}

/**
 * Textarea with selection-based rich formatting.
 *
 * The plain text is the editable value; formatted runs are stored next to it in
 * the block's `rich` map. Focusing a field publishes the current selection
 * formatting to the top toolbar, which then applies marks/colours/sizes to the
 * selected range. With a collapsed caret the toolbar toggles the style the next
 * typed characters inherit, matching ordinary word-processor behaviour.
 *
 * @param props Block, field path and presentation options.
 * @returns The auto-growing textarea wired to the rich-text toolbar context.
 */
export function RichTextField({ block, field, update, ariaLabel, placeholder, className, collapsible, collapsedRows, textareaRef, formattingOverlay = false, defaultBold = false }: RichTextFieldProps) {
  const toolbar = useRichTextToolbar();
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const elementRef = textareaRef ?? localRef;
  const styledRef = useRef<TextInputHandle | null>(null);
  const plain = richFieldPlain(block, field) ?? "";
  const runs = richFieldRuns(block, field, plain);
  const plainRef = useRef(plain);
  const runsRef = useRef(runs);
  const blockRef = useRef(block);
  const rangeRef = useRef({ start: plain.length, end: plain.length });
  const pendingRef = useRef<PendingStyle | null>(null);
  plainRef.current = plain;
  runsRef.current = runs;
  blockRef.current = block;

  const readRange = useCallback(() => {
    if (styledRef.current) return rangeRef.current = styledRef.current.range();
    const element = elementRef.current;
    if (!element) return rangeRef.current;
    const start = element.selectionStart ?? 0;
    const end = element.selectionEnd ?? start;
    rangeRef.current = { start, end };
    return rangeRef.current;
  }, [elementRef]);

  const report = useCallback(() => {
    const element = elementRef.current;
    if (!styledRef.current?.focused() && (!element || document.activeElement !== element)) return;
    const { start, end } = readRange();
    const formatting = start === end
      ? (pendingRef.current ? formattingFromPending(pendingRef.current) : formattingAt(runsRef.current, Math.max(0, start - 1), defaultBold))
      : formattingInRange(runsRef.current, start, end, defaultBold);
    toolbar.reportSelection({ blockId: blockRef.current.id, field, formatting });
  }, [elementRef, field, readRange, toolbar, defaultBold]);

  const commit = useCallback((nextPlain: string, nextRuns: RichText) => {
    update((current) => setRichField(current, field, nextPlain, nextRuns));
  }, [field, update]);

  const apply = useCallback((patch: InlineFormatPatch) => {
    // Read the selection from the DOM at click time: the native `select` event is
    // not guaranteed (some hosts dispatch it without bubbling, and a toolbar
    // click can blur the field before the cached range updates).
    const { start, end } = readRange();
    const currentPlain = plainRef.current;
    if (start !== end) {
      const nextRuns = applyInlineFormatting(runsRef.current, start, end, patch, defaultBold);
      commit(currentPlain, nextRuns);
      toolbar.reportSelection({ blockId: blockRef.current.id, field, formatting: formattingInRange(nextRuns, start, end, defaultBold) });
    } else {
      const base = pendingRef.current ? formattingFromPending(pendingRef.current) : formattingAt(runsRef.current, Math.max(0, start - 1), defaultBold);
      const pending = applyPatchToPending(pendingFromFormatting(base), patch);
      pendingRef.current = pending;
      toolbar.reportSelection({ blockId: blockRef.current.id, field, formatting: formattingFromPending(pending) });
    }
    elementRef.current?.focus();
    styledRef.current?.focus();
  }, [commit, readRange, elementRef, field, toolbar, defaultBold]);

  // Ctrl/Cmd+B/I/U and Ctrl/Cmd+Shift+X format the selection or arm the caret.
  const onKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    const mark = event.shiftKey && key === "x" ? "strike" : key === "b" ? "bold" : key === "i" ? "italic" : key === "u" ? "underline" : null;
    if (!mark) return;
    event.preventDefault();
    toolbar.registerField(handleRef.current);
    apply({ mark });
    reportRef.current();
  }, [apply, toolbar]);

  const toggleList = useCallback((kind: "unordered" | "ordered") => {
    const element = elementRef.current;
    if (!element && !styledRef.current) return;
    const { start, end } = readRange();
    const current = plainRef.current;
    const lineStart = current.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
    const lineEndIndex = current.indexOf("\n", end);
    const lineEnd = lineEndIndex < 0 ? current.length : lineEndIndex;
    const prefix = kind === "ordered" ? "1. " : "- ";
    const selected = current.slice(lineStart, lineEnd);
    const lines = selected.split("\n");
    const listPattern = /^\s*(?:[-*•]|\d+[.)])\s+/;
    const sameKindPattern = kind === "ordered" ? /^\s*\d+[.)]\s+/ : /^\s*[-*•]\s+/;
    const allPrefixed = lines.every((line) => sameKindPattern.test(line));
    const nextLines = lines.map((line) => {
      if (allPrefixed) return line.replace(listPattern, "");
      return listPattern.test(line) ? line.replace(listPattern, prefix) : `${prefix}${line}`;
    });
    const nextPlain = `${current.slice(0, lineStart)}${nextLines.join("\n")}${current.slice(lineEnd)}`;
    const result = runsAfterTextEdit(runsRef.current, current, nextPlain);
    commit(nextPlain, result.runs);
    requestAnimationFrame(() => {
      (element ?? styledRef.current)?.focus();
      const end = lineStart + nextLines.join("\n").length;
      element?.setSelectionRange(lineStart, end);
      styledRef.current?.select(lineStart, end);
    });
  }, [commit, elementRef, readRange]);

  const handle = useMemo<RichFieldHandle>(() => ({ apply, focus: () => (elementRef.current ?? styledRef.current)?.focus(), toggleList }), [apply, elementRef, toggleList]);
  const reportRef = useRef(report);
  reportRef.current = report;
  const handleRef = useRef(handle);
  handleRef.current = handle;

  // The toolbar formats the field that last owned focus. Registering every
  // mounted field would let the last block in the document win, so registration
  // happens on focus; unmounting the focused field clears it. The active-field
  // ref object is stable, so this cleanup only runs on unmount.
  const activeFieldRef = toolbar.activeField;
  const registerFieldRef = useRef(toolbar.registerField);
  registerFieldRef.current = toolbar.registerField;
  useEffect(() => () => {
    if (activeFieldRef.current === handleRef.current) registerFieldRef.current(null);
  }, [activeFieldRef]);

  useEffect(() => {
    if (document.activeElement === elementRef.current) reportRef.current();
  }, [block, plain, elementRef]);

  function change(nextPlain: string) {
    const result = runsAfterTextEdit(runsRef.current, plainRef.current, nextPlain);
    let nextRuns = result.runs;
    if (pendingRef.current && result.insertedEnd > result.insertedStart) {
      nextRuns = applyStyleToRange(nextRuns, result.insertedStart, result.insertedEnd, pendingRef.current, defaultBold);
    }
    commit(nextPlain, nextRuns);
  }
  if (formattingOverlay && (block.type === "callout" || block.type === "statBlock")) return <StyledTextInput
    value={plain} runs={runs} inputRef={styledRef} label={ariaLabel} placeholder={placeholder} bold={defaultBold} collapsible={collapsible} className={className}
    onFocus={() => { toolbar.registerField(handle); report(); }} onSelect={report} onKeyDown={onKeyDown} onChange={change} />;
  return <AutoGrowTextarea
    value={plain}
    className={defaultBold ? [className, "read-body-bold"].filter(Boolean).join(" ") : className}
    ariaLabel={ariaLabel}
    placeholder={placeholder}
    collapsible={collapsible}
    collapsedRows={collapsedRows}
    textareaRef={elementRef}
    onFocus={() => { toolbar.registerField(handle); report(); }}
    onBlur={() => { readRange(); }}
    onSelect={() => report()}
    overlay={formattingOverlay ? <div style={defaultBold ? { fontWeight: 700 } : undefined} className="rich-text-format-overlay" aria-hidden="true"><InlineRuns block={block} field={field} value={plain} /></div> : undefined}
    onKeyDown={onKeyDown}
    onChange={change}
  />;
}
