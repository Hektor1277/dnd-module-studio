import { describe, it, expect } from "vitest";
import { applySheet, calculatedSaveValue, calculatedSkillValue, convertCreature, fieldValues, newCreature, sheetIssues, visibleStatField } from "../creatureSheet";
import type { BypassKind } from "../creatureSheet";
import type { StatBlock } from "../model";
import { createBlankProject } from "../model";
import { renderProject } from "../renderer";

describe("structured creature editing", () => {
  it("projects the dice average, modes, senses and fractional CR into printable rows", () => {
    const card = newCreature();
    const sheet = {...card.sheet!, hp:{count:"19",faces:12,bonus:"+190",average:true}, speeds:{"步行":"30","攀爬":"0","飞行":"30","掘穴":"10"}, senses:{"盲视":"60","被动察觉":"13"}, cr:"1/8"};
    const updated = applySheet(card,sheet);
    expect(fieldValues(sheet)).toMatchObject({hp:"313（19d12+190）",speeds:"30尺，飞行30尺，掘穴10尺",senses:"盲视60尺，被动察觉13",cr:"1/8"});
    expect(sheetIssues(updated)).toEqual([]);
    expect(fieldValues({...sheet,hp:{...sheet.hp,average:false}}).hp).toBe("19d12+190");
  });

  it("round-trips custom language notes alongside preset languages", () => {
    const card = newCreature();
    const printed = applySheet(card, { ...card.sheet!, languages: ["龙语"], customLanguages: "古代符文；仅特定族群可理解" });
    expect(fieldValues(printed.sheet!).languages).toBe("龙语，古代符文；仅特定族群可理解");
    const legacy = convertCreature({ ...card, sheet: undefined, lines: [{ label: "语言", value: "龙语，古代符文" }] });
    expect(legacy.sheet?.languages).toEqual(["龙语"]);
    expect(legacy.sheet?.customLanguages).toBe("古代符文");
  });

  it("retains conditional rows, combined fields, original wording and rich-text indices when adapting old cards", () => {
    const card: StatBlock = {id:"old",type:"statBlock",span:"column",name:"山灵",creatureType:"元素, 中立",actions:[],lines:[
      {label:"护甲等级：13",value:""},{label:"生命值：45（10d8）",value:""},
      {label:"速度：30尺（二阶段60尺）",value:""}, {label:"挑战等级：2    熟练加值：+2",value:""},
      {label:"感官：黑暗视觉60尺，被动察觉10",value:""},{label:"伤害抗性",value:"火焰"},
      {label:"语言",value:"生前所会的一门语言"}
    ],rich:{"lines[6].value":[{text:"生前所会的一门语言",marks:["bold"]}]}};
    const adapted=convertCreature(card);
    expect(adapted.sheet).toMatchObject({armor:"13",senses:{"黑暗视觉":"60","被动察觉":"10"},resistances:["火焰"]});
    expect(adapted.lines.map(row=>[row.label,row.value])).toEqual(card.lines.map(row=>[row.label,row.value]));
    expect(adapted.lines.every(visibleStatField)).toBe(true);
    expect(sheetIssues(adapted)).toEqual([]);
    const edited=applySheet(adapted,{...adapted.sheet!,armor:"18（天然护甲）"});
    expect(edited.lines.slice(1)).toEqual(adapted.lines.slice(1));
    expect(edited.rich).toEqual(card.rich);
    expect(edited.creatureType).toBe(card.creatureType);
  });

  it("calculates selected saves and skills while preserving manual overrides and excluding unselected choices", () => {
    const card = newCreature();
    const scored = { ...card, abilities: card.abilities?.map((ability) => ability.label === "力量" ? { ...ability, value: "21 (+5)" } : ability) };
    const sheet = { ...card.sheet!, proficiency: "+5", saveTiers: { 力量: 1 as const }, skillTiers: { 运动: 0.5 as const } };
    expect(calculatedSaveValue(scored, sheet, "力量")).toBe("+10");
    expect(calculatedSkillValue(scored, sheet, "运动")).toBe("+7");
    const printed = applySheet(scored, sheet);
    expect(printed.sheet?.saves).toMatchObject({ 力量: "+10" });
    expect(printed.sheet?.skills).toMatchObject({ 运动: "+7" });
    expect(printed.sheet?.skills).not.toHaveProperty("奥秘");
    expect(printed.lines.find((line) => line.sheetField === "saves")?.value).toContain("力量+10");
    expect(printed.lines.find((line) => line.sheetField === "skills")?.value).toContain("运动+7");

    const stronger = {
      ...scored,
      abilities: scored.abilities?.map((ability) => ability.label === "力量" ? { ...ability, value: "23 (+6)" } : ability),
    };
    const recalculated = applySheet(stronger, printed.sheet!);
    expect(recalculated.sheet?.saves.力量).toBe("+11");
    expect(recalculated.sheet?.skills.运动).toBe("+8");

    const manual = applySheet(scored, { ...printed.sheet!, skills: { ...printed.sheet!.skills, 运动: "+12" }, skillOverrides: { 运动: true } });
    const editedElsewhere = applySheet({ ...scored, abilities: scored.abilities?.map((ability) => ability.label === "敏捷" ? { ...ability, value: "12 (+1)" } : ability) }, manual.sheet!);
    expect(editedElsewhere.sheet?.skills.运动).toBe("+12");
    expect(editedElsewhere.lines.find((line) => line.sheetField === "skills")?.value).toContain("运动+12");

    const manualSave = applySheet(scored, {
      ...printed.sheet!,
      saves: { ...printed.sheet!.saves, 力量: "+14" },
      saveTiers: { ...printed.sheet!.saveTiers, 力量: 0 },
      saveOverrides: { ...printed.sheet!.saveOverrides, 力量: true },
    });
    const recalculatedAfterUnrelatedEdit = applySheet({
      ...scored,
      abilities: scored.abilities?.map((ability) => ability.label === "敏捷" ? { ...ability, value: "12 (+1)" } : ability),
    }, manualSave.sheet!);
    expect(recalculatedAfterUnrelatedEdit.sheet?.saves.力量).toBe("+14");
    expect(recalculatedAfterUnrelatedEdit.sheet?.saveOverrides.力量).toBe(true);
  });

  it("shows the ability modifier for untrained skills when proficiency is not entered yet", () => {
    const card = newCreature();
    const scored = { ...card, abilities: card.abilities?.map((ability) => ability.label === "敏捷" ? { ...ability, value: "17 (+3)" } : ability) };
    const sheet = { ...card.sheet!, proficiency: "", skillTiers: { 特技: 0 as const } };
    expect(calculatedSkillValue(scored, sheet, "特技")).toBe("+3");
  });

  it("keeps immunity and resistance bypass conditions independent", () => {
    const card = newCreature();
    const printed = applySheet(card, {
      ...card.sheet!,
      resistances: ["钝击"],
      immunities: ["穿刺"],
      resistanceBypasses: { 钝击: ["魔法"] },
      immunityBypasses: { 穿刺: ["镀银"] },
    });
    expect(fieldValues(printed.sheet!)).toMatchObject({
      resistances: "非魔法的钝击伤害",
      immunities: "非镀银武器的穿刺伤害",
    });
  });

  it("applies one bypass choice uniformly to all three physical damage types", () => {
    const card = newCreature();
    const physicalDamage = ["钝击", "穿刺", "挥砍"];
    const resistanceBypasses: Record<string, BypassKind[]> = Object.fromEntries(
      physicalDamage.map((damage) => [damage, ["魔法"]]),
    );
    const printed = applySheet(card, {
      ...card.sheet!,
      resistances: physicalDamage,
      resistanceBypasses,
    });
    expect(fieldValues(printed.sheet!).resistances).toBe("非魔法的钝击伤害，非魔法的穿刺伤害，非魔法的挥砍伤害");
  });
});


describe("condition immunities and damage vulnerabilities", () => {
  it("exports and reloads selected properties without applying resistance bypasses to vulnerabilities", () => {
    const card = newCreature();
    const updated = applySheet(card, {
      ...card.sheet!,
      conditionImmunities: ["魅惑", "麻痹"],
      vulnerabilities: ["钝击", "火焰"],
      bypasses: { 钝击: ["魔法"] },
    });
    const reopened = JSON.parse(JSON.stringify(updated)) as StatBlock;
    expect(fieldValues(reopened.sheet!)).toMatchObject({ conditionImmunities: "魅惑，麻痹", vulnerabilities: "钝击，火焰" });
    expect(reopened.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "状态免疫", value: "魅惑，麻痹", sheetField: "conditionImmunities" }),
      expect.objectContaining({ label: "伤害易伤", value: "钝击，火焰", sheetField: "vulnerabilities" }),
    ]));
    const project = createBlankProject();
    project.chapters[0].blocks = [reopened];
    const latex = renderProject(project);
    expect(latex).toContain("状态免疫");
    expect(latex).toContain("魅惑，麻痹");
    expect(latex).toContain("伤害易伤");
    expect(latex).toContain("钝击，火焰");
    const cleared = applySheet(reopened, { ...reopened.sheet!, conditionImmunities: [], vulnerabilities: [] });
    expect(cleared.lines.filter(visibleStatField).some((line) => line.sheetField === "conditionImmunities" || line.sheetField === "vulnerabilities")).toBe(false);
  });

  it("adapts legacy plain rows and preserves custom conditions verbatim", () => {
    const card: StatBlock = { id: "old-passives", type: "statBlock", span: "column", name: "生物", actions: [], lines: [
      { label: "状态免疫", value: "中毒，昏迷" },
      { label: "伤害易伤", value: "寒冷，雷鸣" },
      { label: "状态免疫", value: "特殊规则下的目盲" },
    ] };
    const converted = convertCreature(card);
    expect(converted.sheet).toMatchObject({ conditionImmunities: ["中毒", "昏迷"], vulnerabilities: ["寒冷", "雷鸣"] });
    expect(converted.lines[2]).toEqual(card.lines[2]);
  });

  it("accepts older structured sheets with neither new property", () => {
    const card = newCreature();
    const oldSheet = { ...card.sheet! };
    Reflect.deleteProperty(oldSheet, "conditionImmunities");
    Reflect.deleteProperty(oldSheet, "vulnerabilities");
    expect(fieldValues(oldSheet)).toMatchObject({ conditionImmunities: "", vulnerabilities: "" });
    const updated = applySheet({ ...card, sheet: oldSheet }, { ...oldSheet, armor: "14" });
    expect(updated.sheet).toMatchObject({ conditionImmunities: [], vulnerabilities: [], armor: "14" });
  });
});

