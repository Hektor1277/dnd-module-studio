import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { InlineFormatPatch, InlineFormatting } from "../model";

/** Imperative handle the toolbar uses to format the focused text field's selection. */
export interface RichFieldHandle {
  /** Apply a formatting patch to the current selection, or queue it for the caret. */
  apply(patch: InlineFormatPatch): void;
  /** Put the caret back into the field after a toolbar action. */
  focus(): void;
  /** Toggle a line prefix (`- ` / `1. `) on the selected lines for in-block lists. */
  toggleList(kind: "unordered" | "ordered"): void;
}

/** The text field that currently owns the text selection. */
export interface RichTextSelection {
  blockId: string;
  field: string;
  formatting: InlineFormatting;
}

/** Colour/size/formatting reported by the focused field, consumed by the toolbar. */
export interface RichTextToolbarContextValue {
  selection: RichTextSelection | null;
  /** Register the focused field; `null` unregisters it. */
  registerField(handle: RichFieldHandle | null): void;
  /** Report the current selection formatting, or `null` when nothing is focused. */
  reportSelection(selection: RichTextSelection | null): void;
  /** Stable ref to the most recently focused field, used by toolbar actions. */
  activeField: React.MutableRefObject<RichFieldHandle | null>;
}

const RichTextToolbarContext = createContext<RichTextToolbarContextValue | null>(null);

/**
 * Shares the focused rich-text field between the editor and the top toolbar.
 *
 * The provider lives above the editing surface so the toolbar and every text
 * field see the same selection. Selection state is reported by the fields; the
 * active handle is a ref so toolbar clicks can format text even after the
 * textarea briefly lost focus to the toolbar button.
 *
 * @param props Children that contain the toolbar and the text fields.
 * @returns Provider wrapping the editor surface.
 */
export function RichTextToolbarProvider({ children }: { children: ReactNode }) {
  const [selection, setSelection] = useState<RichTextSelection | null>(null);
  const activeField = useRef<RichFieldHandle | null>(null);
  const registerField = useCallback((handle: RichFieldHandle | null) => {
    activeField.current = handle;
  }, []);
  const reportSelection = useCallback((next: RichTextSelection | null) => {
    setSelection(next);
  }, []);
  const value = useMemo<RichTextToolbarContextValue>(() => ({ selection, registerField, reportSelection, activeField }), [selection, registerField, reportSelection]);
  return <RichTextToolbarContext.Provider value={value}>{children}</RichTextToolbarContext.Provider>;
}

/**
 * Access the shared rich-text toolbar state.
 *
 * @returns Selection context; throws when used outside `RichTextToolbarProvider`.
 */
export function useRichTextToolbar(): RichTextToolbarContextValue {
  const value = useContext(RichTextToolbarContext);
  if (!value) throw new Error("useRichTextToolbar must be used inside RichTextToolbarProvider");
  return value;
}
