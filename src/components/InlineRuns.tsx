import type { CSSProperties, ReactNode } from "react";
import type { Block, InlineRun, RichFlowLine, RichText } from "../model";
import { blockIndentMm, inlineColors, inlineSizes, richFieldRuns, richFlowIsSingleParagraph, richFlowLines, runsArePlain } from "../model";

/** CSS for one inline run, mirroring the LaTeX inline commands used by the renderer. */
export function inlineRunStyle(run: InlineRun): CSSProperties {
  const style: CSSProperties = {};
  const marks = run.marks ?? [];
  if (marks.includes("bold")) style.fontWeight = 700;
  if (marks.includes("regular")) style.fontWeight = 400;
  if (marks.includes("italic")) style.fontStyle = "italic";
  const decorations: string[] = [];
  if (marks.includes("underline")) decorations.push("underline");
  if (marks.includes("strike")) decorations.push("line-through");
  if (decorations.length) style.textDecoration = decorations.join(" ");
  const color = run.color ? inlineColors[run.color]?.hex : undefined;
  if (color) style.color = color;
  const size = run.size && run.size !== "md" ? inlineSizes[run.size] : undefined;
  if (size) style.fontSize = `${size.em}em`;
  return style;
}

/** Render an explicit run list; used by flow lines whose formatting was sliced. */
export function RenderRuns({ runs }: { runs: RichText }) {
  if (runsArePlain(runs) || runs.length <= 1) {
    const run = runs[0];
    return run && !runsArePlain([run]) ? <span style={inlineRunStyle(run)}>{run.text}</span> : <>{runs.map((entry) => entry.text).join("")}</>;
  }
  return <>{runs.map((run, index) => <span key={index} style={inlineRunStyle(run)}>{run.text}</span>)}</>;
}

/**
 * Render one authored field through its structured inline runs.
 *
 * Plain fields return their text verbatim (no extra DOM), so previews and tests
 * that only use unformatted text keep the same markup as before.
 *
 * @param props Block owning the text, field path and the plain field value.
 * @returns Formatted text spans or the plain string.
 */
export function InlineRuns({ block, field, value }: { block: Block; field: string; value: string }) {
  const runs = richFieldRuns(block, field, value);
  if (runsArePlain(runs) || runs.length <= 1) {
    const run = runs[0];
    return run && !runsArePlain([run]) ? <span style={inlineRunStyle(run)}>{run.text}</span> : <>{value}</>;
  }
  return <RenderRuns runs={runs} />;
}

/** Preview-only left indent for a block, expressed in paper millimetres. */
export function blockIndentStyle(block: Block): CSSProperties | undefined {
  const indentMm = blockIndentMm(block);
  return indentMm > 0 ? { marginLeft: `${indentMm}mm` } : undefined;
}

/**
 * Render a text field as natural paragraphs, blank lines and lists.
 *
 * Single-line plain fields keep the historic inline markup; only multi-line or
 * list-bearing values add flow elements, so existing previews/tests stay stable.
 *
 * @param props Block owning the field, field path and current plain value.
 * @returns Inline runs for simple values, otherwise paragraph/list nodes.
 */
export function RichTextFlow({ block, field, value }: { block: Block; field: string; value: string }) {
  const lines: RichFlowLine[] = richFlowLines(block, field, value);
  if (richFlowIsSingleParagraph(lines)) return <InlineRuns block={block} field={field} value={value} />;
  const nodes: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (line.kind === "blank") {
      nodes.push(<div className="paper-flow-blank" key={`blank-${index}`} aria-hidden="true" />);
      index += 1;
      continue;
    }
    if (line.kind === "paragraph") {
      nodes.push(<p className="paper-flow-paragraph" key={`p-${index}`}><RenderRuns runs={line.runs} /></p>);
      index += 1;
      continue;
    }
    const kind = line.kind;
    const items: RichFlowLine[] = [];
    while (index < lines.length && lines[index].kind === kind) {
      items.push(lines[index]);
      index += 1;
    }
    const List = kind === "ordered" ? "ol" : "ul";
    nodes.push(<List className="paper-inline-list" key={`list-${index}`}>{items.map((item, itemIndex) => <li key={itemIndex}><RenderRuns runs={item.runs} /></li>)}</List>);
  }
  return <>{nodes}</>;
}
