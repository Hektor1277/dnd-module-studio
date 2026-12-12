// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PreviewDocument } from "../App";
import { LayoutDiagnostics } from "../components/PaperPagination";
import { visiblePlanDiagnostics } from "../components/planDiagnostics";
import { buildProjectPagePlan, planSummaryLines } from "../components/projectPagePlan";
import { createBlankProject } from "../model";
import type { PagePlan } from "../layout/types";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("automatic contents page plans", () => {
  it("measures the rendered contents at full width in chapter preview", () => {
    vi.spyOn(window.HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(80);
    const project = createBlankProject();
    const chapter = project.chapters[0];
    const tocId = chapter.blocks.find((block) => block.type === "toc")!.id;
    render(<PreviewDocument project={project} chapter={chapter} selectChapter={() => undefined} />);
    const plan = JSON.parse(document.querySelector(".page-plan-json")!.textContent!) as PagePlan;
    const placement = plan.placements.find((item) => item.blockId === tocId)!;
    expect(placement).toBeTruthy();
    expect(plan.pages[placement.page - 1][placement.frame].kind).toBe("full");
    expect(placement.endYPt - placement.startYPt).toBe(80);
    expect(plan.diagnostics.filter((item) => item.blockId === tocId && item.code === "measurement-missing")).toEqual([]);
    expect(plan.diagnostics.some((item) => item.blockId === tocId && item.code === "explicit-page-break")).toBe(true);
    const visible = visiblePlanDiagnostics(project, plan.diagnostics);
    expect(document.querySelector(".page-plan-strip")?.getAttribute("data-page-plan-diagnostics")).toBe(String(visible.length));
    expect(document.querySelector(".page-plan-stats")?.textContent).toContain(`诊断 ${visible.length}`);
    const list = document.querySelector(".page-plan-diagnostics");
    if (list) {
      fireEvent.click(screen.getByRole("button", { name: `全部（${visible.length}）` }));
      expect(list.textContent).not.toContain(`块“${tocId}”请求页前分页`);
    }
  });

  it("keeps project-wide contents measurements complete", () => {
    const project = createBlankProject();
    const tocId = project.chapters[0].blocks.find((block) => block.type === "toc")!.id;
    const result = buildProjectPagePlan(project);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.measurements[tocId].columnHeightPt).toBeGreaterThan(0);
    expect(result.value.measurements[tocId].fullHeightPt).toBeGreaterThan(0);
    expect(result.value.diagnostics.filter((item) => item.blockId === tocId && item.code === "measurement-missing")).toEqual([]);
    const raw = result.value.diagnostics;
    expect(raw.some((item) => item.blockId === tocId && item.code === "explicit-page-break")).toBe(true);
    const visible = visiblePlanDiagnostics(project, raw);
    expect(visible.length).toBeLessThan(raw.length);
    expect(visible.some((item) => item.blockId === tocId && item.code === "explicit-page-break")).toBe(false);
    const summary = planSummaryLines(result.value.plan, "全项目页面计划", project);
    expect(summary).toContain(`诊断 ${visible.length}`);
    expect(summary).not.toContain(`块“${tocId}”请求页`);
    render(<LayoutDiagnostics diagnostics={visible} title="全项目页面计划诊断" className="preview-plan-diagnostics" />);
    const panel = document.querySelector(".preview-plan-diagnostics");
    if (panel) {
      expect(panel.querySelector("summary")?.textContent).toContain(`全部 ${visible.length}`);
      fireEvent.click(screen.getByRole("button", { name: `全部（${visible.length}）` }));
      expect(panel.textContent).not.toContain(`块“${tocId}”请求页`);
    }
  });

  it("reports a genuinely unavailable contents measurement", () => {
    vi.spyOn(window.HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(0);
    const project = createBlankProject();
    const chapter = project.chapters[0];
    const tocId = chapter.blocks.find((block) => block.type === "toc")!.id;
    render(<PreviewDocument project={project} chapter={chapter} selectChapter={() => undefined} />);
    const plan = JSON.parse(document.querySelector(".page-plan-json")!.textContent!) as PagePlan;
    expect(plan.diagnostics.some((item) => item.blockId === tocId && item.code === "measurement-missing")).toBe(true);
    expect(document.querySelector(".page-plan-diagnostics")?.textContent).toContain(`块“${tocId}”缺少`);
  });

  it("keeps authored breaks and other contents faults visible", () => {
    const project = createBlankProject();
    const chapter = project.chapters[0];
    const tocId = chapter.blocks.find((block) => block.type === "toc")!.id;
    const diagnostics = [
      { code: "explicit-page-break" as const, severity: "info" as const, blockId: tocId, sectionId: chapter.id, message: "目录自动分页" },
      { code: "explicit-page-break" as const, severity: "info" as const, blockId: "authored-break", sectionId: chapter.id, message: "用户分页" },
      { code: "measurement-missing" as const, severity: "warning" as const, blockId: tocId, sectionId: chapter.id, message: "目录缺少测量" },
      { code: "block-overflow" as const, severity: "error" as const, blockId: tocId, sectionId: chapter.id, message: "目录溢出" },
    ];
    expect(visiblePlanDiagnostics(project, diagnostics).map((item) => item.message)).toEqual(["用户分页", "目录缺少测量", "目录溢出"]);
  });
});
