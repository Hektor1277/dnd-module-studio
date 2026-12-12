// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LayoutDiagnostics } from "../components/PaperPagination";
import type { LayoutDiagnostic } from "../layout/types";

afterEach(cleanup);

describe("LayoutDiagnostics", () => {
  it("defaults to actionable results and still exposes every automatic result", () => {
    const diagnostics: LayoutDiagnostic[] = Array.from({ length: 25 }, (_, index) => ({
      code: "full-width-moved", severity: index % 2 ? "info" : "warning", message: `诊断 ${index + 1}`,
      blockId: `block-${index}`, sectionId: "chapter-1", page: index + 1,
    }));
    render(<LayoutDiagnostics diagnostics={diagnostics} title="全项目页面计划诊断" className="preview-plan-diagnostics" />);
    expect(screen.getByText(/当前没有需要处理的诊断/)).toBeTruthy();
    expect(screen.queryByText(/诊断 25（计划第 25 页）/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "自动信息（25）" }));
    expect(screen.getByText(/诊断 25（计划第 25 页）/)).toBeTruthy();
    expect(screen.getAllByText(/预览估算影响/)).toHaveLength(25);
    fireEvent.click(screen.getByRole("button", { name: "全部（25）" }));
    fireEvent.click(screen.getByRole("button", { name: "警告（13）" }));
    expect(screen.getAllByText(/预览估算影响/)).toHaveLength(13);
    expect(screen.queryByText(/诊断 24（计划第 24 页）/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "全部级别（25）" }));
    expect(screen.getByText(/诊断 25（计划第 25 页）/)).toBeTruthy();
  });

  it("navigates only when a diagnostic points to a real block", () => {
    const onNavigate = vi.fn();
    const real: LayoutDiagnostic = { code: "block-overflow", severity: "error", message: "超出", blockId: "real", sectionId: "chapter-2" };
    const synthetic: LayoutDiagnostic = { code: "chapter-start", severity: "info", message: "起始", blockId: "synthetic" };
    render(<LayoutDiagnostics diagnostics={[real, synthetic]} title="页面计划诊断" className="page-plan-diagnostics" canNavigate={(item) => item.blockId === "real"} onNavigate={onNavigate} />);
    const actionable = screen.getAllByRole("listitem");
    expect(actionable).toHaveLength(1);
    fireEvent.click(within(actionable[0]).getByRole("button", { name: "定位到内容块" }));
    expect(onNavigate).toHaveBeenCalledWith(real);
    fireEvent.click(screen.getByRole("button", { name: "全部（2）" }));
    const items = screen.getAllByRole("listitem");
    expect(within(items[1]).queryByRole("button", { name: "定位到内容块" })).toBeNull();
    expect(screen.getAllByText("预览估算影响")).toHaveLength(2);
  });

  it("keeps attention separate from the technical severity", () => {
    const actionableInfo: LayoutDiagnostic = { code: "full-width-columnized", severity: "info", message: "需核对资料块" };
    const automaticWarning: LayoutDiagnostic = { code: "full-width-moved", severity: "warning", message: "已自动移位" };
    render(<LayoutDiagnostics diagnostics={[actionableInfo, automaticWarning]} title="页面计划诊断" className="page-plan-diagnostics" />);
    expect(screen.getByText("需核对资料块")).toBeTruthy();
    expect(screen.queryByText("已自动移位")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "自动信息（1）" }));
    expect(screen.getByText("已自动移位")).toBeTruthy();
    expect(screen.queryByText("需核对资料块")).toBeNull();
  });
});
