// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ImagePreview } from "../components/ImagePreview";
import { createImageBlock, starterProject } from "../model";
import { renderProject } from "../renderer";

afterEach(cleanup);
function fixture() {
  const project = structuredClone(starterProject);
  project.assets = [{ id: "image", name: "grid.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
  const block = createImageBlock("image", "grid");
  project.chapters = [{ id: "chapter", title: "Images", blocks: [block] }];
  return { project, block };
}
describe("image preview and PDF consistency", () => {
  it.each(["column-inline", "span-inline", "half-page", "page-top"] as const)("honors %s width, scale, offsets and alignment", layout => {
    const { project, block } = fixture();
    Object.assign(block, { layout, width: "full", scalePercent: 80, offsetXmm: 4, offsetYmm: -2, alignment: "right" });
    const { container } = render(<ImagePreview block={block} project={project} />);
    const figure = container.querySelector("figure")!;
    const wide = layout !== "column-inline";
    expect(figure.classList.contains("paper-full")).toBe(wide);
    expect(parseFloat(figure.style.width)).toBeCloseTo(wide ? 78.4 : 80);
    expect(figure.style.marginLeft).toBe("auto");
    const source = renderProject(project);
    expect(source).toContain(wide ? "{0.784\\textwidth}" : "{0.800\\columnwidth}");
    // M5-1: wide/page-top presets are flush to the text-area top: the alignment
    // and X offset still apply, but the flow Y offset and center topsep are gone.
    expect(source).toContain(wide ? "\\raggedleft" : "\\begin{flushright}");
    expect(source).toContain("\\hspace*{4.00mm}");
    if (wide) expect(source).not.toContain("\\vspace*{-2.00mm}");
    else expect(source).toContain("\\vspace*{-2.00mm}");
  });
  it("clips cover without stretching and preserves caption and border", () => {
    const { project, block } = fixture();
    Object.assign(block, { fit: "cover", maxHeight: 25, caption: "50% & detail" });
    const { container } = render(<ImagePreview block={block} project={project} />);
    expect(container.querySelector("img")!.style.objectFit).toBe("cover");
    expect(container.querySelector("figcaption")!.textContent).toBe(block.caption);
    const source = renderProject(project);
    expect(source).toContain("bounding box,clip");
    expect(source).toContain("\\adjustbox{min size=");
    expect(source).toContain("\\includegraphics[width=\\dndimagewidth]");
    expect(source).toContain("\\fcolorbox");
    expect(source).toContain("50\\% \\& detail");
    expect(source).not.toContain("keepaspectratio=false");
  });
  it("shrinks the contain frame with the image when height limits it", () => {
    const { project, block } = fixture();
    block.maxHeight = 25;
    const { container } = render(<ImagePreview block={block} project={project} />);
    const img = container.querySelector("img")!;
    Object.defineProperties(img, { naturalWidth: { value: 600 }, naturalHeight: { value: 360 } });
    fireEvent.load(img);
    expect(img.style.width).toContain("min(100%,");
    expect(img.style.height).toBe("auto");
    expect(renderProject(project)).toContain("height=25.00mm,keepaspectratio");
  });
  it.each(["A4", "letter"] as const)("bounds absolute coordinates to %s in preview and PDF", pageSize => {
    const { project, block } = fixture();
    project.settings.pageSize = pageSize;
    Object.assign(block, { positionMode: "absolute", pageXmm: 200, pageYmm: 260, widthMm: 80, heightMm: 96 });
    const { container } = render(<ImagePreview block={block} project={project} />);
    expect(container.querySelector("figure")!.style.position).toBe("absolute");
    const source = renderProject(project);
    expect(source).toContain(`\\begin{textblock*}{${pageSize === "A4" ? "10.00" : "15.90"}mm}(200.00mm,260.00mm)`);
    expect(source).toContain(`height=${pageSize === "A4" ? "37.00" : "19.40"}mm`);
  });
});
