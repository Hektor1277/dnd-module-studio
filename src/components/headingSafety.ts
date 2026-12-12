import { headingLevelLabels, headingUnderlineDefaults, inlineColors } from "../model";
import type { HeadingBlock, HeadingLevel, HeadingUnderline, InlineColor, UnderlineStyle } from "../model";

/** Level used when a legacy or corrupted block has no usable heading level. */
export const fallbackHeadingLevel: HeadingLevel = 4;

/**
 * Coerce any stored heading level into a supported heading level.
 *
 * Source-positioned imports predate the 0..4 heading scheme: they carry
 * `headingLevel` and sometimes no `level` at all, and hand-edited project files
 * may carry anything. Model migration normalizes those blocks, but the editor
 * and preview also tolerate raw values here so a single legacy title can never
 * crash the inspector or the paper.
 *
 * @param level Value read from a heading block.
 * @returns A heading level in the 0..4 range.
 */
export function safeHeadingLevel(level: unknown): HeadingLevel {
  if (typeof level !== "number" || !Number.isFinite(level)) return fallbackHeadingLevel;
  const rounded = Math.round(level);
  return (rounded >= 0 && rounded <= 4 ? rounded : fallbackHeadingLevel) as HeadingLevel;
}

/**
 * Resolve a heading's underline even when its stored level or override is
 * incomplete.
 *
 * `resolveHeadingUnderline` merges the level default and the block override; for
 * a legacy block without a level the level default is undefined, which leaves
 * fields such as `color` undefined. The preview then indexes `inlineColors` with
 * that undefined colour and crashes. This wrapper always returns every field.
 *
 * @param block Heading block whose level/underline may be partial.
 * @returns A complete underline style.
 */
export function safeHeadingUnderline(block: Pick<HeadingBlock, "level" | "underline">): HeadingUnderline {
  const level = safeHeadingLevel(block.level);
  const defaults = headingUnderlineDefaults[level] ?? headingUnderlineDefaults[fallbackHeadingLevel];
  const merged = { ...defaults, ...(block.underline ?? {}) };
  const color: InlineColor = merged.color && Object.prototype.hasOwnProperty.call(inlineColors, merged.color) ? merged.color : defaults.color;
  const style: UnderlineStyle = merged.style === "dashed" || merged.style === "dotted" || merged.style === "solid" ? merged.style : defaults.style;
  const thicknessPt = Number.isFinite(merged.thicknessPt) ? merged.thicknessPt : defaults.thicknessPt;
  return { enabled: Boolean(merged.enabled), thicknessPt, color, style };
}

/** Localized label for any stored heading level, with a safe fallback. */
export function safeHeadingLevelLabel(level: unknown): string {
  return headingLevelLabels[safeHeadingLevel(level)];
}
