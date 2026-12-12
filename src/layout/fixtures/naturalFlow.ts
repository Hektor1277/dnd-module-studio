import { staticMeasurements } from "../mockMeasurement";
import { createA4Template } from "../types";
import type { LayoutBlock, LayoutDocument, LayoutHints, LayoutTemplate, MeasurementMap } from "../types";

const block = (id: string, kind: LayoutBlock["kind"], hints?: LayoutBlock["hints"]): LayoutBlock => (hints ? { id, kind, hints } : { id, kind });

/**
 * Natural-semantics M1 fixture.
 *
 * A writer only provides reading order and a few semantic hints (full-width map
 * and tables, one explicit page break, chapter boundaries). The composer derives
 * pages, columns and placements. It is shared by the layout-core tests, the WP2
 * LaTeX backend fixture and the WP5 verification harness.
 */
export const naturalFlowDocument: LayoutDocument = {
  sections: [
    {
      id: "preface",
      kind: "frontMatter",
      title: "序",
      blocks: [
        block("preface-heading", "heading"),
        block("preface-lead", "paragraph"),
        block("preface-note", "callout"),
      ],
    },
    {
      id: "chapter-1",
      kind: "chapter",
      title: "第一章：潮声与灯塔",
      blocks: [
        block("ch1-heading", "heading"),
        block("ch1-lead", "paragraph"),
        block("ch1-readaloud", "callout"),
        block("ch1-table", "table"),
        block("ch1-body", "paragraph"),
        block("ch1-fullmap", "image", { span: "full" }),
        block("ch1-fulltable", "table", { span: "full" }),
        block("ch1-after1", "paragraph"),
        block("ch1-warning", "callout"),
        block("ch1-after2", "paragraph"),
        block("ch1-closing", "paragraph"),
      ],
    },
    {
      id: "chapter-2",
      kind: "chapter",
      title: "第二章：旧码头",
      blocks: [
        block("ch2-heading", "heading"),
        block("ch2-lead", "paragraph"),
        block("ch2-stat", "statBlock"),
        block("ch2-after", "paragraph"),
        block("ch2-break", "pageBreak"),
        block("ch2-heading2", "heading"),
        block("ch2-para2", "paragraph"),
        block("ch2-fulltable", "table", { span: "full" }),
        block("ch2-after3", "paragraph"),
        block("ch2-fullstat", "statBlock", { span: "full" }),
      ],
    },
    {
      id: "appendix",
      kind: "appendix",
      title: "附录：资料速查",
      blocks: [
        block("appendix-heading", "heading"),
        block("appendix-lead", "paragraph"),
        block("appendix-stat", "statBlock"),
        block("appendix-fulltable", "table", { span: "full" }),
        block("appendix-after", "paragraph"),
      ],
    },
  ],
};

/** Exact mock measurements (pt) for `naturalFlowDocument`; column width is 233.14pt. */
export const naturalFlowMeasurements: MeasurementMap = staticMeasurements({
  "preface-heading": 22,
  "preface-lead": 60,
  "preface-note": 64,
  "ch1-heading": 22,
  "ch1-lead": 60,
  "ch1-readaloud": 64,
  "ch1-table": 96,
  "ch1-body": 52,
  "ch1-fullmap": { columnPt: 120, fullPt: 180 },
  "ch1-fulltable": { columnPt: 96, fullPt: 120 },
  "ch1-after1": 52,
  "ch1-warning": 64,
  "ch1-after2": 52,
  "ch1-closing": 60,
  "ch2-heading": 22,
  "ch2-lead": 60,
  "ch2-stat": 210,
  "ch2-after": 52,
  "ch2-heading2": 22,
  "ch2-para2": 60,
  "ch2-fulltable": { columnPt: 96, fullPt: 120 },
  "ch2-after3": 52,
  "ch2-fullstat": { columnPt: 210, fullPt: 240 },
  "appendix-heading": 22,
  "appendix-lead": 52,
  "appendix-stat": 210,
  "appendix-fulltable": { columnPt: 96, fullPt: 120 },
  "appendix-after": 60,
});

/** A4 two-column template with the `auto` full-width policy (defer + backfill). */
export const naturalFlowTemplate: LayoutTemplate = createA4Template({ fullWidthPlacement: "auto", chapterStartsNewPage: true, keepHeadingWithNext: true });

/**
 * Sample text per fixture block id, in reading order.
 *
 * The semantic `LayoutDocument` deliberately carries no text (it is backend
 * neutral). Backends and verification scripts that need to build a real project
 * from this fixture can map each `blockId` to this text, so the composer plan
 * and the rendered PDF can be matched block by block.
 */
export const naturalFlowBlockText: Readonly<Record<string, string>> = {
  "preface-heading": "序 · 风骸岛之外",
  "preface-lead": "这里是序的引导段落：说明模组适合的角色等级、篇幅与主持人需要提前准备的内容。",
  "preface-note": "主持人提示：先确认队伍的目标，再把开场钩子放在下一章。",
  "ch1-heading": "第一章：潮声与灯塔",
  "ch1-lead": "灯塔在退潮时露出新的入口，队伍可以沿着湿滑的石阶继续调查。",
  "ch1-readaloud": "朗读：海水退去，锈蚀的铁门在你面前缓缓打开。",
  "ch1-table": "表：灯塔各层线索与发现方式。",
  "ch1-body": "守灯人留下的记录指向旧码头，队伍需要决定是否立刻出发。",
  "ch1-fullmap": "跨栏插图：潮痕湾与灯塔位置图。",
  "ch1-fulltable": "跨栏表：潮汐时刻与可通行区域。",
  "ch1-after1": "如果队伍在天黑前返回，会看到镇民正在收起渡船。",
  "ch1-warning": "警告：夜色中接近旧码头会触发一次遭遇。",
  "ch1-after2": "白鸥愿意带路，但他要求队伍先找回丢失的钥匙。",
  "ch1-closing": "本章以队伍抵达旧码头边缘结束。",
  "ch2-heading": "第二章：旧码头",
  "ch2-lead": "旧码头的木桩像折断的牙齿，半沉的渡船随浪起伏。",
  "ch2-stat": "资料卡：盐壳蟹（Salt-Shell Crab）的完整战斗资料。",
  "ch2-after": "击败盐壳蟹后，队伍可以在潮池里找到第二枚铜牌。",
  "ch2-heading2": "码头深处",
  "ch2-para2": "码头深处的水位随潮汐变化，深处入口只在低潮时出现。",
  "ch2-fulltable": "跨栏表：旧码头区域与危险等级。",
  "ch2-after3": "队伍需要把铜牌带回灯塔，才能打开最后一扇门。",
  "ch2-fullstat": "跨栏资料卡：潮汐罗盘守卫。",
  "appendix-heading": "附录：资料速查",
  "appendix-lead": "本附录收录正文出现的生物与物品，供主持人运行中查阅。",
  "appendix-stat": "资料卡：灰烬蜥蜴。",
  "appendix-fulltable": "跨栏表：魔法物品速查。",
  "appendix-after": "以上资料均为原创示例，可按实际冒险替换。",
};

/** Canonical Plan↔PDF marker token for each fixture block id (e.g. `NF-ch1-fullmap`). */
export const naturalFlowBlockMarkers: Readonly<Record<string, string>> = Object.fromEntries(
  Object.keys(naturalFlowBlockText).map((blockId) => [blockId, `NF-${blockId}`]),
);

/** Marker token for one fixture block. */
export function naturalFlowMarker(blockId: string): string {
  return naturalFlowBlockMarkers[blockId] ?? `NF-${blockId}`;
}

/** Hints actually asserted by the fixture, keyed by block id (empty object for natural flow). */
export const naturalFlowBlockHints: Readonly<Record<string, LayoutHints>> = Object.fromEntries(
  naturalFlowDocument.sections.flatMap((section) => section.blocks.filter((entry) => entry.hints).map((entry) => [entry.id, entry.hints as LayoutHints])),
);

/** Convenience bundle for tests, backends and verification scripts. */
export const naturalFlowFixture: { template: LayoutTemplate; document: LayoutDocument; measurements: MeasurementMap } = {
  template: naturalFlowTemplate,
  document: naturalFlowDocument,
  measurements: naturalFlowMeasurements,
};
