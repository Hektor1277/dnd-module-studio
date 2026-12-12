import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { escapeLatex, renderProject } from "../renderer";
import { applySheet, newCreature } from "../creatureSheet";
import { assetFileName, chapterOpeningImageMaxHeightMm, createBlankProject, createImageBlock, imageLayoutDefaults, starterProject } from "../model";
import type { Block } from "../model";

describe("LaTeX renderer", () => {
  /**
   * The theme's chamfered corners.
   *
   * A chamfer puts the RIGHT ANGLE on the frame corner with the two legs running
   * along the frame rules, so the hypotenuse cuts inward. Writing the polygon as
   * `corner -- ++(a,0) -- ++(0,b) -- cycle` instead puts the right angle on the
   * middle vertex, which leaves the hypotenuse lying on the border and makes the
   * corner render mirrored. The user caught exactly that, so the vertex order is
   * asserted here rather than left to a screenshot.
   */
  describe("callout corner geometry", () => {
    const sty = readFileSync(resolve(process.cwd(), "themes/storm-isle/dnd-module.sty"), "utf8");
    const ruleFor = (name: string): string => {
      // Single-line rules (`{overlay={...}}`) and multi-line ones (`{%` + newline)
      // both occur in the theme, so the body is captured up to the closing braces.
      const match = new RegExp(`dnd-marker-${name}/\\.style=\\{overlay=\\{%?([\\s\\S]*?)\\}\\}`, "m").exec(sty);
      if (!match) throw new Error(`theme has no overlay for ${name}`);
      return match[1];
    };

    /**
     * The triangles follow the user's explicit vertex definition. With the origin at
     * the box's bottom-left and a leg length l, the top-left corner is
     *
     *     (0,n)  --  (l,n)  --  (0,n-l)  --  cycle
     *
     * so the right angle is on the box corner and the two legs run along the two
     * edges meeting there: BOTH legs lie on the border.
     *
     * The trap: `-- ++(l,0) -- ++(0,-l)` steps from the SECOND vertex and lands on
     * (l,n-l). That moves the right angle one leg to the side, so one leg lies on a
     * border while the other is merely parallel to it. The third vertex must be the
     * corner plus a y-shift, which is what these assertions pin.
     */
    it("draws each triangle with both legs on the two borders meeting at the corner", () => {
      const expected: Array<[string, number, number]> = [
        // corner, sign of the horizontal leg, sign of the vertical leg
        ["north west", +1, -1],
        ["south west", +1, +1],
        ["north east", -1, -1],
        ["south east", -1, +1],
      ];
      for (const variant of ["triangle-filled", "triangle-outline"]) {
        const body = ruleFor(variant);
        expect((body.match(/--\s*cycle/g) ?? []).length, `${variant} should draw four closed paths`).toBe(4);
        for (const [corner, dx, dy] of expected) {
          const path = new RegExp(
            `\\(frame\\.${corner}\\)\\s*--\\s*\\+\\+\\(([^)]*)\\)\\s*--\\s*\\(\\[yshift=([^\\]]*)\\]frame\\.${corner}\\)\\s*--\\s*cycle`,
          ).exec(body);
          expect(path, `${variant} ${corner} must end at the corner's own y-shift, not a relative step`).not.toBeNull();
          const [hx, hy] = path![1].split(",").map((v) => Number.parseFloat(v));
          const vy = Number.parseFloat(path![2]);
          expect(hy, `${variant} ${corner} horizontal leg must be axis aligned`).toBe(0);
          expect(Math.sign(hx), `${variant} ${corner} horizontal leg points the wrong way`).toBe(dx);
          expect(Math.sign(vy), `${variant} ${corner} vertical leg points the wrong way`).toBe(dy);
          expect(Math.abs(vy), `${variant} ${corner} legs must be the same length`).toBe(Math.abs(hx));
        }
      }
    });

    it("anchors every marker on the frame corner, never on a tuned offset", () => {
      for (const variant of ["circle-filled", "circle-outline", "square-filled", "square-outline", "triangle-filled", "triangle-outline"]) {
        const body = ruleFor(variant);
        // A y-shift of the corner itself is anchored, not tuned; a bare `xshift=` is not.
        expect(body, `${variant} should not tune its horizontal offset`).not.toMatch(/xshift/);
      }
    });
    /**
     * A square marker is the rectangle whose two outer edges lie on the frame rules.
     * Writing it as a three-point path (corner -- dx -- dy -- cycle) silently turns
     * it into a triangle; that regression was introduced once and is pinned here.
     */
    it("keeps the square markers square instead of collapsing them into triangles", () => {
      for (const variant of ["square-filled", "square-outline"]) {
        const body = ruleFor(variant);
        const rectangles = body.match(/rectangle/g) ?? [];
        expect(rectangles.length, `${variant} should draw four rectangles`).toBe(4);
        expect(body, `${variant} must not use a three-point closed path`).not.toMatch(/--\s*cycle/);
      }
    });
  });

  // A single-column stat block whose content exceeds the over-tall threshold.
  const tallColumnStat = (): Block => ({
    id: "tall-column-stat",
    type: "statBlock",
    name: "长篇潮汐守卫",
    english: "Extended Tide Warden",
    creatureType: "大型元素",
    lines: [{ label: "护甲等级", value: "17" }],
    abilities: [{ label: "力量", value: "20（+5）" }],
    actions: Array.from({ length: 9 }, (_, index) => ({ name: `动作 ${index + 1}`, text: "该动作会改变场景中的水位和能见度。".repeat(8) })),
    span: "column",
  });

  it("renders front matter as the opening owner of the contents page", () => {
    const project = createBlankProject();
    const source = renderProject(project);
    expect(source.match(/\\tableofcontents/g)).toHaveLength(1);
    // The 序 template's own guidance is rendered, and the 序 is not a numbered chapter.
    expect(source).toContain("概述");
    expect(source).toContain("冒险背景");
    expect(source).toContain("\\DNDChapter{未命名章节}");
    expect(source).not.toContain("\\DNDChapter{序}");
    expect(source.indexOf("\\tableofcontents")).toBeLessThan(source.indexOf("\\DNDChapter{未命名章节}"));
  });

  it("emits a table caption only when a caption is present and centers longtable rows", () => {
    const project = structuredClone(starterProject);
    const table = project.chapters[0].blocks.find(block => block.type === "table");
    if (!table || table.type !== "table") throw new Error("Missing table fixture");
    project.chapters[0].blocks = [table];
    table.caption = "线索表";
    let source = renderProject(project);
    expect(source).toContain("\\DNDTableCaption{线索表}");
    expect(source.indexOf("\\DNDTableCaption{线索表}")).toBeLessThan(source.indexOf("\\begin{tabularx}"));
    table.caption = "";
    source = renderProject(project);
    expect(source).not.toContain("\\DNDTableCaption");
    table.span = "full";
    table.caption = "全宽表";
    source = renderProject(project);
    expect(source).toContain("\\DNDTableCaption{全宽表}");
    expect(source).toContain(">{\\raggedright\\arraybackslash}m{");
  });

  it("honors a table width change in the same project", () => {
    const project = structuredClone(starterProject);
    const table = project.chapters[0].blocks.find(block => block.type === "table");
    if (!table || table.type !== "table") throw new Error("Missing table fixture");
    project.chapters = [{ ...project.chapters[0], blocks: [table] }];
    table.span = "column";
    const column = renderProject(project);
    expect(column).toContain("\\DNDTableSetup");
    expect(column).toContain("\\begin{tabularx}{\\linewidth}");
    expect(column).not.toContain("\\begin{longtable}");
    table.span = "full";
    const full = renderProject(project);
    expect(full).toContain("\\begin{longtable}");
    expect(full).toContain("\\typeout{DND-FULL-TABLE-ORDINARY}");
    expect(full.split("\\end{multicols}").length).toBe(column.split("\\end{multicols}").length + 1);
  });
  it("escapes LaTeX control characters", () => {
    expect(escapeLatex("5% & {map}" )).toBe("5\\% \\& \\{map\\}");
    expect(escapeLatex("a_b")).toBe("a\\_\\allowbreak{}b");
    expect(escapeLatex("\\")).toBe("\\textbackslash{}");
  });

  it("renders chapter structure and full-width callouts", () => {
    const source = renderProject(starterProject, { includeComments: true });
    expect(source).toContain("\\DNDChapter{第一章：灯塔下的潮声}");
    expect(source).toContain("% block:callout-1");
    expect(source).toContain("\\end{multicols}");
    expect(source).toContain("\\begin{multicols}{2}");
  });

  it("renders optional author and version metadata in the title block", () => {
    const project = structuredClone(starterProject);
    project.author = "潮汐工作室";
    project.version = "0.3-beta";
    const source = renderProject(project);
    expect(source).toContain("\\small\\mdseries 潮汐工作室");
    expect(source).toContain("\\scriptsize 0.3-beta");
  });

  it("ends the title page before contents or chapter content", () => {
    const withoutContents = renderProject(structuredClone(starterProject));
    const titleEnd = withoutContents.indexOf("\\end{center}\\vspace{8pt}");
    const chapterStart = withoutContents.indexOf("\\DNDChapter{");
    expect(titleEnd).toBeGreaterThan(-1);
    expect(withoutContents.slice(titleEnd, chapterStart)).toContain("\\clearpage");

    const withContents = structuredClone(starterProject);
    withContents.settings.includeTableOfContents = true;
    expect(renderProject(withContents)).toContain("\\end{center}\\vspace{8pt}\n\\clearpage\n\\tableofcontents\n\\clearpage");
  });

  it("renders a portable image path without leaking an absolute path", () => {
    const project = structuredClone(starterProject);
    project.assets = [{ id: "asset-1", name: "hero.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
    project.chapters[0].blocks.push({ id: "image-1", type: "image", assetId: "asset-1", layout: "half-page", placement: "here", width: "full", fit: "contain", alignment: "center", caption: "Hero", altText: "Hero", edgeStyle: "line" });
    const source = renderProject(project);
    expect(source).toContain(`assets/${assetFileName(project.assets[0], 0)}`);
    expect(source).not.toContain("data:image/png");
  });

  it("provides editable official-style image defaults without locking the preset", () => {
    const image = createImageBlock("asset-1", "角色立绘", "character-inline");
    expect(image.edgeStyle).toBe("none");
    expect(image.alignment).toBe("right");
    expect(imageLayoutDefaults["half-page"].maxHeight).toBe(124);
    expect(image.positionMode).toBe("flow");
  });

  it("renders flow image sizing and fine offsets", () => {
    const project = structuredClone(starterProject);
    project.assets = [{ id: "asset-1", name: "hero.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
    project.chapters[0].blocks.push({ ...createImageBlock("asset-1", "Hero"), scalePercent: 125, offsetXmm: 4.5, offsetYmm: -2, maxHeight: 72 });
    const source = renderProject(project);
    expect(source).toContain("width=\\dimexpr\\linewidth-2\\fboxrule\\relax,height=72.00mm,keepaspectratio");
    expect(source).toContain("\\hspace*{4.50mm}");
    expect(source).toContain("\\vspace*{-2.00mm}");
    expect(source).toContain("\\begin{minipage}[t]{1.250\\columnwidth}");
  });

  it("keeps normal-flow single-column images together without wrapping wide presets", () => {
    const project = structuredClone(starterProject);
    project.assets = [{ id: "asset-1", name: "hero.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
    const columnImage = createImageBlock("asset-1", "栏内图", "column-inline");
    project.chapters = [{ ...project.chapters[0], blocks: [columnImage] }];
    const columnSource = renderProject(project);
    expect(columnSource).toContain("\\DNDKeepIfFits{image}{\\par\\vspace*");

    const wideImage = createImageBlock("asset-1", "跨栏图", "half-page");
    project.chapters = [{ ...project.chapters[0], blocks: [wideImage] }];
    const wideSource = renderProject(project);
    expect(wideSource).not.toContain("\\DNDKeepIfFits{image}{\\par\\vspace*");

    const pageTopImage = createImageBlock("asset-1", "页顶图", "page-top");
    project.chapters = [{ ...project.chapters[0], blocks: [pageTopImage] }];
    const pageTopSource = renderProject(project);
    expect(pageTopSource).not.toContain("\\DNDKeepIfFits{image}{\\par\\vspace*");

    const nativeProject = structuredClone(project);
    nativeProject.settings.twoColumn = true;
    const columnTopImage = createImageBlock("asset-1", "单栏页顶图", "column-top");
    nativeProject.chapters = [{ ...nativeProject.chapters[0], blocks: [{ ...columnTopImage, scalePercent: 140 }, { id: "after-top-image", type: "paragraph", text: "栏内正文应继续填充。" }] }];
    const nativePageTop = renderProject(nativeProject, { columnFlow: "native" });
    expect(nativePageTop).toContain("\\begin{figure}[!t]");
    expect(nativePageTop).not.toContain("\\clearpage\\begin{figure}[t]");

    const absoluteImage = { ...createImageBlock("asset-1", "定位图", "column-inline"), positionMode: "absolute" as const };
    project.chapters = [{ ...project.chapters[0], blocks: [absoluteImage] }];
    const absoluteSource = renderProject(project);
    expect(absoluteSource).not.toContain("\\DNDKeepIfFits{");
  });

  it("renders page-positioned images with bounded millimetre coordinates", () => {
    const project = structuredClone(starterProject);
    project.assets = [{ id: "asset-1", name: "hero.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
    project.chapters[0].blocks.push({ ...createImageBlock("asset-1", "Hero"), positionMode: "absolute", pageXmm: 42.5, pageYmm: 84, widthMm: 68, heightMm: 96, caption: "定位示例" });
    const source = renderProject(project);
    expect(source).toContain("\\par\\begin{textblock*}{68.00mm}(42.50mm,84.00mm)");
    expect(source).toContain("height=96.00mm");
    expect(source).toContain("定位示例");
  });

  it("renders structured lists and creature stat blocks", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks.push(
      { id: "list-1", type: "list", ordered: false, items: ["第一条线索", "第二条线索"] },
      {
        id: "stat-1",
        type: "statBlock",
        name: "潮汐哨兵",
        english: "Tide Sentinel",
        creatureType: "大型构装体，无阵营",
        lines: [{ label: "护甲等级", value: "15" }, { label: "生命值", value: "27" }, { label: "速度", value: "30 尺" }, { label: "感官", value: "被动察觉 12" }],
        abilities: [{ label: "力量", value: "15 (+2)" }, { label: "敏捷", value: "12 (+1)" }, { label: "体质", value: "14 (+2)" }, { label: "智力", value: "8 (-1)" }, { label: "感知", value: "10 (+0)" }, { label: "魅力", value: "9 (-1)" }],
        actions: [{ name: "水陆两栖", text: "可以在水中和陆地呼吸。", kind: "trait" }, { name: "潮汐之击", text: "近战武器攻击，命中造成 1d8 + 3 伤害。", kind: "reaction" }],
        span: "full",
      },
    );
    const source = renderProject(project);
    expect(source).toContain("\\begin{itemize}");
    expect(source).toContain("\\DNDStatBegin{潮汐哨兵}");
    expect(source).toContain("\\DNDAbilityRow");
    expect(source).toContain("\\DNDStatSection{反应}");
    expect(source).toContain("\\DNDStatTraitBegin");
    expect(source).toContain("\\DNDStatActionBegin");
    expect(source.indexOf("\\DNDStatField{护甲等级}")).toBeLessThan(source.indexOf("\\DNDStatAbilitiesBegin"));
    expect(source.indexOf("\\DNDStatAbilitiesBegin")).toBeLessThan(source.indexOf("\\DNDStatField{感官}"));
    expect(source.indexOf("\\DNDStatField{感官}")).toBeLessThan(source.indexOf("\\DNDStatTraitBegin"));
    expect(source.indexOf("\\DNDStatTraitBegin")).toBeLessThan(source.indexOf("\\DNDStatActionBegin"));
    expect(source).toContain("\\usepackage{dnd-module}");
  });

  it("honors explicit stat field grouping while preserving automatic defaults", () => {
    const project = structuredClone(starterProject);
    project.chapters = [{ ...project.chapters[0], blocks: [{
      id: "grouped-stat", type: "statBlock", name: "分区生物", lines: [
        { label: "护甲等级", value: "15", group: "other" },
        { label: "感官", value: "黑暗视觉", group: "core" },
      ], actions: [], span: "column",
    }] }];
    const source = renderProject(project);
    expect(source.indexOf("\DNDStatField{护甲等级}")).toBeGreaterThan(source.indexOf("\DNDAbilityRow"));
    expect(source.indexOf("\DNDStatField{感官}")).toBeLessThan(source.indexOf("\DNDAbilityRow"));
  });

  it("prints structured storm-isle passive fields in reference order with CR and proficiency on one line", () => {
    const project = structuredClone(starterProject);
    project.settings.theme = "storm-isle";
    const card = newCreature();
    const sheet = { ...card.sheet!, saves: { 力量: "+5" }, skills: { 运动: "+7" }, resistances: ["火焰"], immunities: ["闪电"], conditionImmunities: ["魅惑"], vulnerabilities: ["寒冷"], senses: { 黑暗视觉: "60" }, languages: ["龙语"], cr: "2", proficiency: "+2" };
    const updated = applySheet(card, sheet);
    project.chapters = [{ ...project.chapters[0], blocks: [updated] }];
    const source = renderProject(project);
    const passiveLabels = ["豁免", "技能", "伤害抗性", "伤害免疫", "状态免疫", "伤害易伤", "感官", "语言"];
    const positions = passiveLabels.map((label) => source.indexOf(`\\DNDStatField{${label}}`));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(source.indexOf("熟练加值")).toBeGreaterThan(source.indexOf("挑战等级"));
    expect(source).toContain("DNDStatInlineField{挑战等级}");
    expect(source).toContain("DNDStatInlineField{熟练加值}");
  });

  it("keeps semantic callout variants and borderless table columns", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks.push(
      { id: "warning-1", type: "callout", variant: "warning", title: "警告", text: "注意", span: "column", placement: "here", marker: "square-filled" },
      { id: "story-1", type: "callout", variant: "story", title: "旁白", text: "故事", span: "column", placement: "here" },
      { id: "table-2", type: "table", headers: ["名称", "说明"], rows: [["条目", "内容"]], span: "column" },
    );
    const source = renderProject(project);
    expect(source).toContain("\\DNDCallout{dndwarningbox}");
    expect(source).toContain("\\DNDCallout{dndstorybox}");
    expect(source).toContain("{dnd-marker-square-filled}");
    expect(source).toContain("{dnd-marker-circle-outline}");
    // Column tables use content-proportional tabularx X columns (hsize factors)
    // instead of equal XX columns; see columnTableSpec.
    expect(source).toContain("\\begin{tabularx}{\\linewidth}{");
    expect(source).toContain("\\hsize=");
    expect(source).toContain("\\DNDTableHeaderStart");
    expect(source).toContain("\\DNDBodySetup");
    expect(source).not.toContain("{X|X}");
  });

  it("emits the official layout mode before the theme package loads", () => {
    const project = structuredClone(starterProject);
    project.settings.theme = "official-5e";
    project.settings.officialLayout = undefined;
    const adapted = renderProject(project);
    expect(adapted).toContain("\\def\\DNDOfficialScale{adapted}");
    expect(adapted.indexOf("\\def\\DNDOfficialScale")).toBeLessThan(adapted.indexOf("\\usepackage{dnd-module}"));
    project.settings.officialLayout = "strict";
    expect(renderProject(project)).toContain("\\def\\DNDOfficialScale{strict}");
    project.settings.theme = "storm-isle";
    expect(renderProject(project)).not.toContain("\\DNDOfficialScale");
  });

  it("uses only official-5e stat macros for official-5e projects", () => {
    const project = structuredClone(starterProject);
    project.settings.theme = "official-5e";
    project.chapters[0].blocks.push({
      id: "official-stat", type: "statBlock", name: "潮汐哨兵", english: "Tide Sentinel",
      creatureType: "大型构装体，无阵营", lines: [{ label: "护甲等级", value: "15" }, { label: "生命值", value: "27" }],
      abilities: [{ label: "力量", value: "15 (+2)" }], actions: [{ name: "潮汐之击", text: "命中造成伤害。", kind: "action" }], span: "column",
    });
    const source = renderProject(project);
    expect(source).toContain("\\DNDStatActionsBegin");
    expect(source).not.toContain("\\DNDStatAbilitiesBegin");
    expect(source).not.toContain("\\DNDStatPassiveBegin");
    expect(source).not.toContain("\\DNDStatActionBegin");
  });

  it("keeps single-column semantic blocks in the column flow and reserves wide tables for explicit full span", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks.push(
      { id: "column-callout", type: "callout", variant: "readAloud", title: "朗读", text: "内容", span: "column", placement: "here" },
      { id: "column-stat", type: "statBlock", name: "守卫", lines: [{ label: "生命值", value: "10" }], actions: [], span: "column" },
      { id: "column-table", type: "table", headers: ["名称", "说明"], rows: [["条目", "内容"]], span: "column" },
    );
    const source = renderProject(project);
    expect(source).toContain("\\begin{samepage}");
    expect(source).toContain("\\begin{tabularx}{\\linewidth}{");
    expect(source).toContain("\\hsize=");
    expect(source).toContain("\\DNDTableHeaderStart");
    expect(source).not.toContain("\\begin{longtable}");
  });

  it("maps bottom placement to flow-aware column and page helpers", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks = [
      { id: "bottom-column", type: "callout", variant: "important", title: "栏底", text: "当前栏底部", span: "column", placement: "bottom" },
      { id: "bottom-full", type: "callout", variant: "story", title: "页底", text: "当前页面底部", span: "full", placement: "bottom" },
    ];
    const source = renderProject(project);
    expect(source).toContain("\\DNDBottomColumnStart");
    expect(source).toContain("\\DNDBottomColumnEnd");
    expect(source).toContain("\\DNDBottomFullPageBlock{");
    expect(source.indexOf("\\DNDBottomColumnStart")).toBeLessThan(source.indexOf("\\DNDBottomColumnEnd"));
    expect(source.indexOf("\\DNDBottomFullPageBlock{")).toBeGreaterThan(source.indexOf("\\end{multicols}"));
  });

  it("keeps single-column bottom blocks local while full-span blocks use a page anchor", () => {
    const project = structuredClone(starterProject);
    project.settings.twoColumn = false;
    project.chapters[0].blocks = [
      { id: "single-bottom-column", type: "callout", variant: "important", title: "栏底", text: "当前栏底部", span: "column", placement: "bottom" },
      { id: "single-bottom-full", type: "callout", variant: "story", title: "页底", text: "当前页面底部", span: "full", placement: "bottom" },
    ];
    const source = renderProject(project);
    expect(source).toContain("\\DNDBottomPageBlock{");
    expect(source).toContain("\\DNDBottomFullPageBlock{");
  });

  it("uses a repeatable longtable only for explicit full-width tables", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks.push({ id: "full-table", type: "table", headers: ["名称", "说明"], rows: [["条目", "内容"]], span: "full" });
    const source = renderProject(project);
    expect(source).toContain("\\begin{longtable}");
    expect(source).toContain("\\DNDLongTableFirstHeadEnd");
  });

  it("splits an overlong single-column table into repeat-header flow chunks", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks.push({ id: "long-column-table", type: "table", headers: ["名称", "说明"], rows: Array.from({ length: 13 }, (_, index) => [`条目 ${index + 1}`, "较长说明"]), span: "column" });
    const source = renderProject(project);
    expect(source.match(/\\begin\{tabularx\}/g)?.length).toBeGreaterThanOrEqual(2);
    expect(source).toContain("\\switchcolumn");
    expect(source).not.toContain("\\begin{longtable}");
  });

  it("uses an explicit paracol flow for long column tables in two-column documents", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks.push({ id: "long-column-table", type: "table", headers: ["名称", "说明"], rows: Array.from({ length: 13 }, (_, index) => [`条目 ${index + 1}`, "较长说明"]), span: "column" });
    const source = renderProject(project);
    expect(source).toContain("\\begin{paracol}{2}");
    expect(source).toContain("\\switchcolumn");
    expect(source).toContain("\\end{paracol}");
  });

  it("keeps an over-tall single-column stat block breakable in the column flow", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks.push(tallColumnStat());
    const source = renderProject(project);
    // M5-2: the breakable stat box splits across the column/page boundary; it is
    // no longer wrapped in KeepIfFits or forced onto a fresh page.
    expect(source).toContain("\\DNDStatBegin{长篇潮汐守卫}");
    expect(source).not.toContain("\\DNDKeepIfFits{stat}{\\DNDStatBegin{长篇潮汐守卫}");
    expect(source).not.toContain("\\end{multicols}\n\\begin{multicols}{2}\n\\clearpage");
  });

  it("leaves an over-tall single-column callout in the column flow", () => {    const project = structuredClone(starterProject);
    project.chapters[0].blocks.push({
      id: "tall-column-callout",
      type: "callout",
      variant: "readAloud",
      title: "长朗读文本",
      text: "潮雾沿着旧码头的木桩缓慢上升。".repeat(120),
      span: "column",
      placement: "here",
    });
    const source = renderProject(project);
    // multicols splits a breakable callout across the column boundary cleanly, so
    // no fresh page is forced for it; only the unbreakable stat box needs one.
    expect(source).not.toContain("\\end{multicols}\n\\begin{multicols}{2}\n\\clearpage");
  });

  it("leaves a short single-column stat block in the ordinary column flow", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks.push({
      id: "short-column-stat",
      type: "statBlock",
      name: "短守卫",
      english: "Brief Warden",
      creatureType: "中型元素",
      lines: [{ label: "护甲等级", value: "15" }],
      abilities: [{ label: "力量", value: "14（+2）" }],
      actions: [{ name: "动作", text: "短动作。" }],
      span: "column",
    });
    const source = renderProject(project);
    expect(source).not.toContain("\\end{multicols}\n\\begin{multicols}{2}\n\\clearpage");
  });

  it("keeps an over-tall callout in the column flow so multicols can split it", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks.push({
      id: "tall-callout",
      type: "callout",
      variant: "readAloud",
      title: "长朗读文本",
      text: "潮雾沿着旧码头的木桩缓慢上升。".repeat(120),
      span: "column",
      placement: "here",
    });
    const source = renderProject(project);
    expect(source).not.toContain("\\end{multicols}\n\\begin{multicols}{2}\n\\clearpage");
  });

  it("keeps long column tables in ordinary flow for single-column documents", () => {
    const project = structuredClone(starterProject);
    project.settings.twoColumn = false;
    project.chapters[0].blocks.push({ id: "single-column-long-table", type: "table", headers: ["名称", "说明"], rows: Array.from({ length: 13 }, (_, index) => [`条目 ${index + 1}`, "较长说明"]), span: "column" });
    const source = renderProject(project);
    expect(source.match(/\\begin\{tabularx\}/g)?.length).toBeGreaterThanOrEqual(2);
    expect(source).not.toContain("\\begin{paracol}{2}");
    expect(source).not.toContain("\\switchcolumn");
  });

  it("keeps the 12-row table boundary stable", () => {
    const project = structuredClone(starterProject);
    const table = (count: number) => ({ id: `boundary-${count}`, type: "table" as const, headers: ["名称", "说明"], rows: Array.from({ length: count }, (_, index) => [`条目 ${index + 1}`, "较长说明"]), span: "column" as const });
    project.chapters[0].blocks = [table(12)];
    const twelve = renderProject(project);
    expect(twelve.match(/\\begin\{tabularx\}/g)?.length).toBe(1);
    expect(twelve).not.toContain("\\begin{paracol}{2}");
    project.chapters[0].blocks = [table(13)];
    const thirteen = renderProject(project);
    expect(thirteen.match(/\\begin\{tabularx\}/g)?.length).toBeGreaterThanOrEqual(2);
    expect(thirteen).toContain("\\begin{paracol}{2}");
  });

  it("propagates the selected paper size to the generated document", () => {
    const project = structuredClone(starterProject);
    project.settings.pageSize = "letter";
    const source = renderProject(project);
    expect(source).toContain("\\documentclass[10pt,letterpaper]{ctexart}");
    expect(source).toContain("\\usepackage[letterpaper,left=54pt");
  });

  it("never injects ordinal prefixes into chapter titles, even with the legacy numbering flag", () => {
    const project = structuredClone(starterProject);
    project.settings.headingNumbering = true;
    const source = renderProject(project);
    // WYSIWYG: the authored titles reach the PDF verbatim.
    expect(source).toContain("\\DNDChapter{第一章：灯塔下的潮声}");
    expect(source).toContain("\\DNDChapter{第二章：旧码头}");
    expect(source).not.toContain("\\DNDChapter{1. ");
    expect(source).not.toContain("\\DNDChapter{2. ");
  });

  it("generates an optional table of contents from chapter metadata", () => {
    const project = structuredClone(starterProject);
    project.settings.includeTableOfContents = true;
    project.chapters[0].english = "Tide Beneath the Lighthouse";
    const source = renderProject(project);
    expect(source).toContain("\\tableofcontents");
    expect(source).toContain("\\DNDChapter{第一章：灯塔下的潮声}{Tide Beneath the Lighthouse}");
  });

  it("uses an optional short chapter label only in the PDF table of contents", () => {
    const project = structuredClone(starterProject);
    project.settings.includeTableOfContents = true;
    project.chapters[0].tocTitle = "灯塔潮声";
    const source = renderProject(project);
    expect(source).toContain("\\DNDChapterWithToc{第一章：灯塔下的潮声}{}{灯塔潮声}");
    expect(source).not.toContain("\\DNDChapter{第一章：灯塔下的潮声}");
  });

  it("maps body heading entries to the theme heading hierarchy", () => {
    const project = structuredClone(starterProject);
    project.settings.includeTableOfContents = true;
    project.settings.includeHeadingEntries = true;
    project.chapters[0].blocks.push({ id: "heading-3", type: "heading", level: 3, text: "细节" });
    const source = renderProject(project);
    expect(source).toContain("\\setcounter{tocdepth}{4}");
    expect(source).toContain("\\DNDAddTocEntry{toc}{subsection}{灯塔下的潮声}");
    expect(source).toContain("\\DNDAddTocEntry{toc}{subsubsection}{失踪的守灯人}");
    expect(source).toContain("\\DNDAddTocEntry{toc}{paragraph}{细节}");
  });

  it("renders a chapter opening image as a page-top bleed above the chapter title", () => {
    const project = structuredClone(starterProject);
    project.assets = [{ id: "opening", name: "opening.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
    project.chapters[0].openingImageAssetId = "opening";
    const source = renderProject(project);
    const imageIndex = source.indexOf("dnd-page-bleed");
    expect(imageIndex).toBeGreaterThan(-1);
    expect(source).toContain(`assets/${assetFileName(project.assets[0], 0)}`);
    expect(source.indexOf("\\section*{\\DNDTitle{", imageIndex)).toBeGreaterThan(imageIndex);
    expect(source).not.toContain(`\\includegraphics[width=\\textwidth,height=${chapterOpeningImageMaxHeightMm}mm`);
  });

  it("keeps ordinary flow layout when legacy source metadata is present", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks[0] = { ...project.chapters[0].blocks[0], sourcePage: 4, sourceBox: { x: 20, y: 20, width: 100, height: 20, unit: "pt" } } as unknown as Block;
    const source = renderProject(project);
    expect(source).toContain("\\begin{center}");
    expect(source).toContain("\\DNDChapter{第一章：灯塔下的潮声}");
    expect(source).not.toContain("\\begin{textblock*}");
  });

  it("supports an explicit keep-together hint without adding source coordinates", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks[0] = { ...project.chapters[0].blocks[0], keepTogether: true };
    const source = renderProject(project);
    expect(source).toContain("\\begin{samepage}");
    expect(source).toContain("\\end{samepage}");
    expect(source).not.toContain("textblock*");
  });

  it("routes the explicit tutorial replica mode through the fidelity renderer", () => {
    const project = structuredClone(starterProject);
    project.settings.layoutMode = "source-positioned";
    project.chapters[0].blocks[0] = {
      ...project.chapters[0].blocks[0],
      sourcePage: 1,
      sourceBox: { x: 80, y: 100, width: 120, height: 20, unit: "xml-px" },
      sourceFontSize: 13,
      sourceFontFamily: "DengXian",
      sourceColor: "#000000",
      sourceLine: true,
    } as unknown as Block;
    const source = renderProject(project);
    expect(source).toContain("% Private source-positioned reference fixture.");
    expect(source).toContain("\\begin{textblock*}");
    expect(source).not.toContain("\\DNDChapter{");
  });

  it("renders a divider with the theme's default golden rule", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks.push({ id: "divider-default", type: "divider" });
    const source = renderProject(project);
    // Defaults keep the divider identical to how it rendered before the options
    // existed, so existing projects do not shift.
    expect(source).toContain("\\DNDDivider{dndgold}{0.7pt}{solid}");
  });

  it("passes the selected divider colour, weight and fade to the theme", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks.push({
      id: "divider-custom",
      type: "divider",
      color: "wine",
      thicknessPt: 1.6,
      style: "fade-both",
    });
    const source = renderProject(project);
    expect(source).toContain("\\DNDDivider{dndwine}{1.6pt}{fade-both}");
  });

  it("clamps an out-of-range divider weight instead of emitting it", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks.push({ id: "divider-thick", type: "divider", thicknessPt: 99 });
    expect(renderProject(project)).toContain("\\DNDDivider{dndgold}{4pt}{solid}");
  });

});

describe("rich text and heading levels", () => {
  it("separates consecutive flow-list items with TeX-safe newlines", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks = [{
      id: "flow-list-callout", type: "callout", variant: "dmNote", title: "对抗策略",
      text: "- 布设陷阱\n- 攻击弱点\n- 避其锋芒", span: "column", placement: "here",
    }];
    const source = renderProject(project);
    expect(source).toContain("\\begin{itemize}\\item 布设陷阱\n\\item 攻击弱点\n\\item 避其锋芒\\end{itemize}");
    expect(source).not.toContain("布设陷阱\\n\\item");
  });

  it("escapes plain fields exactly as before when no runs exist", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks = [{ id: "plain", type: "paragraph", text: "50% & #1" }];
    expect(renderProject(project)).toContain("50\\% \\& \\#1");
  });

  it("renders inline marks, colour and size in the documented nesting order", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks = [{
      id: "rich",
      type: "paragraph",
      text: "潮声与灯塔",
      rich: {
        text: [
          { text: "潮声", marks: ["bold", "italic", "underline", "strike"], color: "wine", size: "lg" },
          { text: "与" },
          { text: "灯塔", color: "blue" },
        ],
      },
    }];
    const source = renderProject(project);
    expect(source).toContain("\\textcolor{dndwine}{{\\fontsize{10pt}{12pt}\\selectfont \\textbf{\\textit{\\underline{潮}");
    expect(source).toContain("\\allowbreak{}\\underline{声}");
    expect(source).toContain("\\textcolor{dndblue}{灯塔}");
    // ulem is loaded only because a strike run exists.
    expect(source).toContain("\\usepackage[normalem]{ulem}");
  });

  it("renders the small size preset as a smaller selectfont group", () => {
    const project = structuredClone(starterProject);
    project.chapters[0].blocks = [{ id: "small", type: "paragraph", text: "注", rich: { text: [{ text: "注", size: "sm" }] } }];
    const source = renderProject(project);
    expect(source).toContain("{\\fontsize{7.5pt}{9.5pt}\\selectfont 注}");
    expect(source).not.toContain("ulem");
  });

  it("renders H0 as a module title and H1-H4 through DNDHeading", () => {
    const project = structuredClone(starterProject);
    project.settings.headingLevelScheme = 2;
    project.chapters[0].blocks = [
      { id: "h0", type: "heading", level: 0, text: "起始套组：风骸岛之龙", english: "Starter Set" },
      { id: "h1", type: "heading", level: 1, text: "章节" },
      { id: "h2", type: "heading", level: 2, text: "节" },
      { id: "h3", type: "heading", level: 3, text: "条" },
      { id: "h4", type: "heading", level: 4, text: "款" },
    ];
    const source = renderProject(project);
    expect(source).toContain("\\clearpage\n\\DNDModuleTitle{起始套组：风骸岛之龙}{Starter Set}");
    expect(source).toContain("\\DNDHeading{1}{章节}{}");
    expect(source).toContain("\\DNDHeading{2}{节}{}");
    expect(source).toContain("\\DNDHeading{3}{条}{}");
    expect(source).toContain("\\DNDHeading{4}{款}{}");
    expect(source).not.toContain("\\DNDHeadingStyled");
  });

  it("emits DNDHeadingStyled only for indentation or underline overrides", () => {
    const project = structuredClone(starterProject);
    project.settings.headingLevelScheme = 2;
    project.chapters[0].blocks = [
      { id: "h3-plain", type: "heading", level: 3, text: "默认条" },
      { id: "h3-styled", type: "heading", level: 3, text: "条", indentMm: 5, underline: { enabled: false, thicknessPt: 1.2, color: "blue", style: "dashed" } },
    ];
    const source = renderProject(project);
    expect(source).toContain("\\DNDHeading{3}{默认条}{}");
    expect(source).not.toContain("\\DNDHeadingStyled{3}{默认条}");
    expect(source).toContain("\\DNDHeadingStyled{3}{条}{}{14.17pt}{0}{1.20}{dndblue}{dashed}");
  });

  it("wraps indented flow blocks in adjustwidth and loads changepage", () => {
    const project = structuredClone(starterProject);
    project.settings.headingLevelScheme = 2;
    project.chapters[0].blocks = [{ id: "indented", type: "paragraph", text: "缩进正文", indentMm: 4 }];
    const source = renderProject(project);
    expect(source).toContain("\\usepackage{changepage}");
    expect(source).toContain("\\begin{adjustwidth}{11.34pt}{0pt}缩进正文\\end{adjustwidth}");
  });

  it("renders inline runs in paragraph, callout, list, table, stat block and image caption", () => {
    const project = structuredClone(starterProject);
    project.settings.headingLevelScheme = 2;
    project.assets = [{ id: "art", name: "art.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
    project.chapters[0].blocks = [
      { id: "callout", type: "callout", variant: "readAloud", title: "朗读", text: "正文", span: "column", placement: "here", rich: { title: [{ text: "朗读", marks: ["bold"] }], text: [{ text: "正文", color: "wine" }] } },
      { id: "list", type: "list", ordered: true, items: ["一条"], rich: { "items[0]": [{ text: "一条", marks: ["italic"] }] } },
      { id: "table", type: "table", headers: ["列"], rows: [["格"]], span: "column", caption: "表", rich: { caption: [{ text: "表", marks: ["bold"] }], "headers[0]": [{ text: "列", color: "blue" }], "rows[0][0]": [{ text: "格", size: "lg" }] } },
      { id: "stat", type: "statBlock", name: "龙", english: "Dragon", creatureType: "龙类", lines: [{ label: "护甲", value: "13" }], actions: [{ name: "咬", text: "攻击", uses: "1/回合", roll: "+6", formula: "2d6+4" }], span: "column", rich: { name: [{ text: "龙", marks: ["bold"] }], "lines[0].label": [{ text: "护甲", color: "gold" }], "actions[0].text": [{ text: "攻击", marks: ["italic"] }] } },
      { id: "image", type: "image", assetId: "art", layout: "column-inline", placement: "here", width: "column", fit: "contain", alignment: "center", caption: "图", altText: "", edgeStyle: "none", rich: { caption: [{ text: "图", marks: ["underline"] }] } },
    ];
    const source = renderProject(project);
    expect(source).toContain("\\DNDCallout{dndreadbox}{\\textbf{朗读}}{\\textcolor{dndwine}{正文}}");
    expect(source).toContain("\\item \\textit{一条}");
    expect(source).toContain("\\DNDTableCaption{\\textbf{表}}");
    expect(source).toContain("\\DNDTableHeaderCell{\\textcolor{dndblue}{列}}");
    expect(source).toContain("\\DNDTableRowShade{0}{\\fontsize{10pt}{12pt}\\selectfont 格}");
    expect(source).toContain("\\DNDStatBegin{\\textbf{龙}}{Dragon}");
    expect(source).toContain("\\DNDStatField{\\textcolor{dndgold}{护甲}}{13}");
    expect(source).toContain("\\DNDStatAction{咬}{\\textbf{使用：1/回合；掷骰：+6；公式：2d6+4}\\quad \\textit{攻击}}");
    expect(source).toContain("\\textit{\\underline{图}}");
  });

  it("migrates legacy heading levels before rendering", () => {
    const source = renderProject(starterProject);
    expect(source).toContain("\\DNDHeading{2}{灯塔下的潮声}");
    expect(source).toContain("\\DNDHeading{3}{失踪的守灯人}");
    expect(source).not.toContain("\\DNDHeading{1}{灯塔下的潮声}");
  });
});

describe("M5 cover and cross-column image placement", () => {
  it("auto-detects a front-matter full-width image as the bleed cover and removes it from the flow", () => {
    const project = createBlankProject();
    project.assets = [{ id: "asset-1", name: "hero.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
    project.chapters[0].blocks = [createImageBlock("asset-1", "", "span-inline")];
    const source = renderProject(project);
    const coverIndex = source.indexOf("dnd-page-bleed");
    const titleIndex = source.indexOf("\\begin{center}\\dndheading");
    expect(coverIndex).toBeGreaterThan(-1);
    expect(source).toContain("\\thispagestyle{empty}");
    expect(titleIndex).toBeGreaterThan(coverIndex);
    // The auto-detected cover is drawn once, not repeated in the guidance flow.
    expect(source.split(`assets/${assetFileName(project.assets[0], 0)}`).length - 1).toBe(1);
  });

  it("places a chapter opening image at the page top before the chapter title with a bleed", () => {
    const project = structuredClone(starterProject);
    project.assets = [{ id: "opening", name: "opening.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
    project.chapters[0].openingImageAssetId = "opening";
    const source = renderProject(project);
    const imageIndex = source.indexOf("dnd-page-bleed");
    const titleIndex = source.indexOf("\\section*{\\DNDTitle{", imageIndex);
    expect(imageIndex).toBeGreaterThan(-1);
    expect(titleIndex).toBeGreaterThan(imageIndex);
    expect(source.slice(Math.max(0, imageIndex - 40), imageIndex)).toContain("\\clearpage");
  });

  it("starts a fresh page before a cross-column image so no text precedes it", () => {
    const project = structuredClone(starterProject);
    project.assets = [{ id: "asset-1", name: "hero.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
    const wideImage = createImageBlock("asset-1", "跨栏图", "span-inline");
    project.chapters = [{ ...project.chapters[0], blocks: [wideImage] }];
    const source = renderProject(project);
    const exitIndex = source.indexOf("\\end{multicols}");
    const breakIndex = source.indexOf("\\clearpage", exitIndex);
    const imageIndex = source.indexOf("\\begin{minipage}[t]");
    expect(exitIndex).toBeGreaterThan(-1);
    expect(breakIndex).toBeGreaterThan(exitIndex);
    expect(breakIndex).toBeLessThan(imageIndex);
  });
});

describe("M5 stat block column flow", () => {
  const tallStat: Block = {
    id: "tall-column-stat",
    type: "statBlock",
    name: "长篇潮汐守卫",
    english: "Extended Tide Warden",
    creatureType: "大型元素",
    lines: [{ label: "护甲等级", value: "17" }],
    abilities: [{ label: "力量", value: "20（+5）" }],
    actions: Array.from({ length: 9 }, (_, index) => ({ name: `动作 ${index + 1}`, text: "该动作会改变场景中的水位和能见度。".repeat(8) })),
    span: "column",
  };

  const shortStat: Block = {
    id: "short-stat",
    type: "statBlock",
    name: "短资料",
    english: "Short Stat",
    creatureType: "小型生物",
    lines: [{ label: "护甲等级", value: "12" }],
    abilities: [{ label: "力量", value: "10（+0）" }],
    actions: [{ name: "攻击", text: "一次普通攻击。" }],
    span: "column",
  };

  it("keeps tall column stat blocks breakable instead of forcing a fresh page", () => {
    const project = structuredClone(starterProject);
    project.chapters = [{ ...project.chapters[0], blocks: [tallStat] }];
    const source = renderProject(project);
    expect(source).toContain("\\DNDStatBegin{长篇潮汐守卫}");
    expect(source).not.toContain("\\DNDKeepIfFits{stat}{\\DNDStatBegin{长篇潮汐守卫}");
    expect(source).not.toContain("\\end{multicols}\n\\begin{multicols}{2}\n\\clearpage");
  });

  it("keeps a short column stat block together and renders explicit full-width stats outside multicols", () => {
    const project = structuredClone(starterProject);
    project.chapters = [{ ...project.chapters[0], blocks: [shortStat] }];
    const columnSource = renderProject(project);
    expect(columnSource).toContain("\\DNDKeepIfFits{stat}{\\DNDStatBegin{短资料}");

    project.chapters = [{ ...project.chapters[0], blocks: [{ ...shortStat, id: "full-stat", span: "full" }] }];
    const fullSource = renderProject(project);
    const statIndex = fullSource.indexOf("\\DNDStatBegin{短资料}");
    const exitIndex = fullSource.lastIndexOf("\\end{multicols}", statIndex);
    const enterIndex = fullSource.indexOf("\\begin{multicols}{2}", statIndex);
    expect(exitIndex).toBeGreaterThan(-1);
    expect(enterIndex).toBeGreaterThan(statIndex);
  });
});

describe("M6 native two-column renderer", () => {
  it.each(["chapter", "appendix"] as const)("honours consecutive author breaks in a native %s", kind => {
    const project = fixtureProject();
    project.chapters = [{ ...project.chapters[0], kind, blocks: [
      { id: "a", type: "paragraph", text: "BeforeMarker" },
      { id: "b", type: "pageBreak" }, { id: "c", type: "pageBreak" },
      { id: "d", type: "paragraph", text: "AfterMarker" },
    ] }];
    const source = renderProject(project, { columnFlow: "native" });
    expect(source.split("BeforeMarker")[1].split("AfterMarker")[0].match(/\\clearpage/g)).toHaveLength(2);
  });
  function fixtureProject() {
    const project = structuredClone(starterProject);
    project.assets = [
      { id: "asset-1", name: "hero.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" },
    ];
    return project;
  }

  it("keeps multicols by default and switches to native twocolumn double floats", () => {
    const project = fixtureProject();
    const wideImage = createImageBlock("asset-1", "跨栏图", "span-inline");
    project.chapters = [{ ...project.chapters[0], blocks: [wideImage] }];
    const legacy = renderProject(project);
    expect(legacy).toContain("\\begin{multicols}{2}");
    expect(legacy).not.toContain("\\twocolumn");

    const native = renderProject(project, { columnFlow: "native" });
    expect(native).toContain("\\twocolumn[{");
    expect(native).toContain("\\begin{strip}");
    expect(native).not.toContain("\\begin{multicols}");
    expect(native).toContain("{1.000\\textwidth}");
  });

  it("honours an explicit scalePercent for native cross-column images and preserves aspect", () => {
    const project = fixtureProject();
    const wideImage = { ...createImageBlock("asset-1", "跨栏图", "span-inline"), scalePercent: 80 };
    project.chapters = [{ ...project.chapters[0], blocks: [wideImage] }];
    const native = renderProject(project, { columnFlow: "native" });
    expect(native).toContain("{0.800\\textwidth}");
    expect(native).not.toContain("{1.000\\textwidth}");
  });

  it("measures the complete native inline span and chooses float refill or strict flush when it cannot fit", () => {
    const project = fixtureProject();
    const inline = createImageBlock("asset-1", "跨栏图", "span-inline");
    inline.caption = "图片说明";
    project.chapters = [{ ...project.chapters[0], blocks: [
      { id: "before", type: "paragraph", text: "之前" }, inline,
      { id: "after", type: "paragraph", text: "之后" },
    ] }];
    const allowed = renderProject(project, { columnFlow: "native" });
    expect(allowed).toContain("\\sbox{\\dndinlinewidebox}{#1}");
    expect(allowed).toContain("\\ht\\dndinlinewidebox+\\dp\\dndinlinewidebox+\\stripsep+\\stripsep");
    expect(allowed).toContain("\\if@firstcolumn\\else\\advance\\dimen@ by \\baselineskip\\fi");
    expect(allowed).toContain("\\advance\\dimen@ii by -\\pagetotal");
    expect(allowed).toContain("\\begin{figure*}[!tp]\\centering\\usebox{\\dndinlinewidebox}");
    expect(allowed).toContain("\\else\\clearpage\\begin{strip}");
    expect(allowed).toMatch(/\\DNDInlineWideImage\{[^\n]*图片说明[^\n]*\}\{1\}/);
    inline.reflow = "strict";
    expect(renderProject(project, { columnFlow: "native" })).toMatch(/\\DNDInlineWideImage\{[^\n]*图片说明[^\n]*\}\{0\}/);
  });

  it("flushes a pending column float before a native inline span", () => {
    const project = fixtureProject();
    project.chapters = [{ ...project.chapters[0], blocks: [
      createImageBlock("asset-1", "单栏图", "column-inline"),
      { id: "refill", type: "paragraph", text: "浮动回填正文" },
      createImageBlock("asset-1", "跨栏图", "span-inline"),
    ] }];
    const source = renderProject(project, { columnFlow: "native" });
    expect(source).toMatch(/\\begin\{figure\}\[!htb\][\s\S]*?\\end\{figure\}[\s\S]*?\\clearpage\n\\DNDInlineWideImage\{/);
  });

  it("flushes a pending wide float before a native inline span", () => {
    const project = fixtureProject();
    project.chapters = [{ ...project.chapters[0], blocks: [
      createImageBlock("asset-1", "页顶图", "span-top"),
      createImageBlock("asset-1", "原地图", "span-inline"),
    ] }];
    const source = renderProject(project, { columnFlow: "native" });
    expect(source).toMatch(/\\end\{figure\*\}\n\n\\clearpage\n\\DNDInlineWideImage\{/);
  });

  it("treats maxHeight 0 as unconstrained and a positive maxHeight as an explicit height cap", () => {
    const project = fixtureProject();
    const unconstrained = { ...createImageBlock("asset-1", "跨栏图", "span-inline"), maxHeight: 0 };
    project.chapters = [{ ...project.chapters[0], blocks: [unconstrained] }];
    const native = renderProject(project, { columnFlow: "native" });
    expect(native).toContain("{1.000\\textwidth}");
    expect(native).not.toContain("height=");

    project.chapters = [{ ...project.chapters[0], blocks: [{ ...unconstrained, maxHeight: 40 }] }];
    expect(renderProject(project, { columnFlow: "native" })).not.toContain("height=40.00mm");

    project.chapters = [{ ...project.chapters[0], blocks: [{ ...unconstrained, heightMm: 30 }] }];
    expect(renderProject(project, { columnFlow: "native" })).toContain("height=30.00mm");
  });

  it("routes native stat blocks through the column-or-float keep and tables through table*", () => {
    const project = fixtureProject();
    const stat: Block = {
      id: "full-stat",
      type: "statBlock",
      name: "塞娜萨",
      english: "Sinensa",
      creatureType: "大型植物",
      lines: [{ label: "护甲等级", value: "13" }],
      abilities: [{ label: "力量", value: "12（+1）" }],
      actions: [{ name: "拳击", text: "一次普通攻击。" }],
      span: "full",
    };
    const table: Block = {
      id: "full-table",
      type: "table",
      headers: ["编号", "项目"],
      rows: [["T1", "第一行"], ["T2", "第二行"]],
      caption: "跨栏表格",
      span: "full",
    };
    project.chapters = [{ ...project.chapters[0], blocks: [stat, table] }];
    const native = renderProject(project, { columnFlow: "native" });
    // A stat block is measured first; the theme macro keeps it in the column when
    // it fits and falls back to a full-width page-top figure* when it does not.
    expect(native).toContain("\\begin{strip}");
    expect(native).toContain("\\begin{tabularx}");
    expect(native).toContain("\\begin{strip}");
  });

  it("uses paperwidth for bleed images instead of a numeric PDF-point width", () => {
    const project = createBlankProject();
    project.assets = [{ id: "asset-1", name: "hero.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AAAA" }];
    project.chapters[0].blocks = [createImageBlock("asset-1", "", "span-inline")];
    const source = renderProject(project, { columnFlow: "native" });
    expect(source).toContain("dnd-page-bleed");
    expect(source).toContain("\\includegraphics[width=\\paperwidth]");
    expect(source).not.toMatch(/\\includegraphics\[width=59\d\.\d+pt\]/);
  });

  it("renders the enlarged non-bleed cross-column preset inside the page edges", () => {
    const project = fixtureProject();
    const image = createImageBlock("asset-1", "放大跨栏图", "span-wide");
    project.chapters = [{ ...project.chapters[0], blocks: [image] }];
    const source = renderProject(project, { columnFlow: "native" });
    expect(source).toContain("\\begin{minipage}[t]{1.080\\textwidth}");
    expect(source).not.toContain("dnd-page-bleed");
    expect(source).toContain("\\begin{figure*}[tp]");
    expect(source.split("\\begin{document}")[1]).not.toContain("\\begin{strip}");
  });

  it.each([
    ["column-inline", "\\begin{figure}[!htb]"],
    ["column-top", "\\begin{figure}[!t]"],
    ["span-inline", "\\begin{strip}"],
    ["span-wide", "\\begin{figure*}[tp]"],
    ["span-top", "\\begin{figure*}[t]"],
    ["half-page", "\\begin{strip}"],
    ["page-top", "\\begin{figure*}[t]"],
  ] as const)("routes native %s through its stable wide-image path", (layout, expected) => {
    const project = fixtureProject();
    project.chapters = [{ ...project.chapters[0], blocks: [
      { id: "before-image", type: "paragraph", text: "图片之前的正文" },
      createImageBlock("asset-1", layout, layout),
      { id: "after-image", type: "paragraph", text: "图片之后的正文" },
    ] }];
    const source = renderProject(project, { columnFlow: "native" });
    expect(source).toContain(expected);
    if (layout === "page-top") expect(source).toContain("\\clearpage");
    if (layout === "column-top") expect(source).not.toContain("\\clearpage\\begin{figure}[!t]");
    if (layout === "span-top") {
      expect(source).not.toMatch(/\\clearpage\s*\\begin\{figure\*\}\[t\]/);
      expect(source).not.toMatch(/\\end\{figure\*\}\s*\\FloatBarrier/);
      expect(source.indexOf(expected)).toBeLessThan(source.indexOf("图片之后的正文"));
    }
  });

  it("keeps strict span-top in source order while the default span-top may refill the preceding page", () => {
    const project = fixtureProject();
    const image = createImageBlock("asset-1", "页顶图", "span-top");
    project.chapters = [{ ...project.chapters[0], blocks: [
      { id: "before-image", type: "paragraph", text: "图片之前的正文" },
      image,
      { id: "after-image", type: "paragraph", text: "图片之后的正文" },
    ] }];
    const allowed = renderProject(project, { columnFlow: "native" });
    expect(allowed).toContain("\\begin{figure*}[t]");
    expect(allowed).not.toContain("\\clearpage\n\\begin{figure*}[t]");

    image.reflow = "strict";
    const strict = renderProject(project, { columnFlow: "native" });
    expect(strict).toContain("\\clearpage\n\\begin{figure*}[t]");
    expect(strict).toContain("\\end{figure*}\n\\FloatBarrier");
    expect(strict.indexOf("图片之前的正文")).toBeLessThan(strict.indexOf("\\clearpage\n\\begin{figure*}[t]"));
    expect(strict.indexOf("\\end{figure*}\n\\FloatBarrier")).toBeLessThan(strict.indexOf("图片之后的正文"));
  });

  it("keeps a body bleed image in source order by default", () => {
    const project = fixtureProject();
    const image = { ...createImageBlock("asset-1", "出血图", "span-inline"), bleed: true, reflow: "strict" as const };
    project.chapters = [{ ...project.chapters[0], blocks: [
      { id: "before-image", type: "paragraph", text: "图片之前的正文" },
      image,
      { id: "after-image", type: "paragraph", text: "图片之后的正文" },
    ] }];
    const source = renderProject(project, { columnFlow: "native" });
    expect(source).toContain("图片之前的正文");
    expect(source).toContain("图片之后的正文");
    expect(source).toContain("\\clearpage\n\\begin{figure*}[t]");
    expect(source).toContain("\\end{figure*}\n\\clearpage");
  });

  it("requires an explicit per-image opt-in for bleed reflow", () => {
    const project = fixtureProject();
    const image = { ...createImageBlock("asset-1", "出血图", "span-inline"), bleed: true, reflow: "allow" as const };
    project.chapters = [{ ...project.chapters[0], blocks: [image] }];
    const source = renderProject(project, { columnFlow: "native" });
    expect(source).toContain("\\afterpage{\\begin{figure*}[t]");
    expect(source).not.toContain("\\afterpage{\\begin{figure*}[t]\\clearpage");
  });

  it("keeps single-column projects on the historic flow even when native is requested", () => {
    const project = fixtureProject();
    project.settings.twoColumn = false;
    project.chapters[0].blocks = [createImageBlock("asset-1", "栏内图", "column-inline")];
    const source = renderProject(project, { columnFlow: "native" });
    expect(source).not.toContain("\\twocolumn");
    expect(source).not.toContain("\\begin{multicols}");
    expect(source).not.toContain("\\usepackage{stfloats}");
  });
});
