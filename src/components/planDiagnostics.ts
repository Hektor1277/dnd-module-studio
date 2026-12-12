import { chapterKind } from "../model";
import type { Project } from "../model";
import type { LayoutDiagnostic, LayoutDiagnosticCode } from "../layout/types";

const routineTocBreakCodes: ReadonlySet<LayoutDiagnosticCode> = new Set(["explicit-page-break", "redundant-break-after"]);

/** Hide only the automatic page boundaries around the fixed front-matter TOC in user-facing summaries. */
export function visiblePlanDiagnostics(project: Pick<Project, "chapters">, diagnostics: readonly LayoutDiagnostic[]): LayoutDiagnostic[] {
  const tocSections = new Map<string, string>();
  for (const chapter of project.chapters) {
    if (chapterKind(chapter) !== "frontMatter") continue;
    for (const block of chapter.blocks) if (block.type === "toc") tocSections.set(block.id, chapter.id);
  }
  return diagnostics.filter((diagnostic) => !(
    diagnostic.severity === "info"
    && routineTocBreakCodes.has(diagnostic.code)
    && diagnostic.blockId !== undefined
    && diagnostic.sectionId === tocSections.get(diagnostic.blockId)
  ));
}
