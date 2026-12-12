import type { StatBlock, StatField } from "./model";
import { createId, statAbilities, statAbilityLabels } from "./model";
import type { Block } from "./model";

export const dieFaces = [4, 6, 8, 10, 12, 20] as const;
export const speedKinds = ["步行", "攀爬", "游泳", "飞行", "掘穴"] as const;
export const physicalDamageKinds = ["钝击", "穿刺", "挥砍"] as const;
export const choices = {
  saves: statAbilityLabels,
  skills: [
    "特技",
    "驯兽",
    "奥秘",
    "运动",
    "欺瞒",
    "历史",
    "洞悉",
    "威吓",
    "调查",
    "医药",
    "自然",
    "察觉",
    "表演",
    "游说",
    "宗教",
    "巧手",
    "隐匿",
    "求生",
  ],
  resistances: [
    "强酸",
    "钝击",
    "寒冷",
    "火焰",
    "力场",
    "闪电",
    "暗蚀",
    "穿刺",
    "毒素",
    "心灵",
    "光耀",
    "挥砍",
    "雷鸣",
  ],
  conditionImmunities: ["目盲", "擒抱", "中毒", "魅惑", "失能", "倒地", "耳聋", "隐形", "束缚", "力竭", "麻痹", "震慑", "恐慌", "石化", "昏迷"],
  senses: ["盲视", "黑暗视觉", "颤动感知", "真实视觉", "被动察觉"],
  languages: [
    "通用语",
    "矮人语",
    "精灵语",
    "巨人语",
    "侏儒语",
    "地精语",
    "半身人语",
    "兽人语",
    "深渊语",
    "天界语",
    "龙语",
    "深潜语",
    "炼狱语",
    "原初语",
    "木族语",
    "地底通用语",
    "气族语",
    "水族语",
    "火族语",
    "土族语",
    "德鲁伊语",
    "盗贼黑话",
  ],
};
export const fieldLabels = {
  armor: "护甲等级",
  hp: "生命值",
  speeds: "速度",
  saves: "豁免",
  skills: "技能",
  immunities: "伤害免疫",
  resistances: "伤害抗性",
  vulnerabilities: "伤害易伤",
  conditionImmunities: "状态免疫",
  senses: "感官",
  languages: "语言",
  cr: "挑战等级",
  proficiency: "熟练加值",
} as const;
export type SheetField = keyof typeof fieldLabels;
export const passiveFieldOrder: SheetField[] = [
  "saves",
  "skills",
  "resistances",
  "immunities",
  "conditionImmunities",
  "vulnerabilities",
  "senses",
  "languages",
  "cr",
  "proficiency",
];
export type NumericEntries = Record<string, string>;
export const bypassKinds = ["镀银", "精金", "魔法"] as const;
export type BypassKind = (typeof bypassKinds)[number];
export type SkillTier = 0 | 0.5 | 1 | 2;
export const skillAbilities: Record<string, { ability: string; abbreviation: string }> = {
  特技: { ability: "敏捷", abbreviation: "DEX" }, 驯兽: { ability: "感知", abbreviation: "WIS" },
  奥秘: { ability: "智力", abbreviation: "INT" }, 运动: { ability: "力量", abbreviation: "STR" },
  欺瞒: { ability: "魅力", abbreviation: "CHA" }, 历史: { ability: "智力", abbreviation: "INT" },
  洞悉: { ability: "感知", abbreviation: "WIS" }, 威吓: { ability: "魅力", abbreviation: "CHA" },
  调查: { ability: "智力", abbreviation: "INT" }, 医药: { ability: "感知", abbreviation: "WIS" },
  自然: { ability: "智力", abbreviation: "INT" }, 察觉: { ability: "感知", abbreviation: "WIS" },
  表演: { ability: "魅力", abbreviation: "CHA" }, 游说: { ability: "魅力", abbreviation: "CHA" },
  宗教: { ability: "智力", abbreviation: "INT" }, 巧手: { ability: "敏捷", abbreviation: "DEX" },
  隐匿: { ability: "敏捷", abbreviation: "DEX" }, 求生: { ability: "感知", abbreviation: "WIS" },
};
export type CreatureSheet = {
  size: string;
  creature: string;
  alignment: string;
  armor: string;
  hp: { count: string; faces: number; bonus: string; average: boolean };
  speeds: NumericEntries;
  saves: NumericEntries;
  saveTiers: Record<string, 0 | 1>;
  saveOverrides: Record<string, boolean>;
  skills: NumericEntries;
  skillTiers: Record<string, SkillTier>;
  skillOverrides: Record<string, boolean>;
  immunities: string[];
  resistances: string[];
  vulnerabilities: string[];
  conditionImmunities: string[];
  /** Damage type -> attack properties that bypass this resistance/immunity. */
  bypasses: Record<string, BypassKind[]>;
  /** Field-specific bypass rules. `bypasses` is retained for old projects. */
  immunityBypasses?: Record<string, BypassKind[]>;
  resistanceBypasses?: Record<string, BypassKind[]>;
  senses: NumericEntries;
  languages: string[];
  customLanguages: string;
  cr: string;
  proficiency: string;
};
export function emptySheet(): CreatureSheet {
  return {
    size: "",
    creature: "",
    alignment: "",
    armor: "",
    hp: { count: "", faces: 8, bonus: "", average: true },
    speeds: {},
    saves: {},
    saveTiers: {},
    saveOverrides: {},
    skills: {},
    skillTiers: {},
    skillOverrides: {},
    immunities: [],
    resistances: [],
    vulnerabilities: [],
    conditionImmunities: [],
    bypasses: {},
    immunityBypasses: {},
    resistanceBypasses: {},
    senses: {},
    languages: [],
    customLanguages: "",
    cr: "",
    proficiency: "",
  };
}
function signed(value: string): string {
  if (!/^[+-]?\d+$/.test(value)) return "";
  return Number(value) > 0 ? "+" + Number(value) : String(Number(value));
}
export function hpValue(hp: CreatureSheet["hp"]): string {
  if (!/^\d+$/.test(hp.count) || !/^(?:[+-]?\d+)?$/.test(hp.bonus)) return "";
  const bonus = Number(hp.bonus || 0);
  const formula =
    hp.count + "d" + hp.faces + (bonus ? signed(String(bonus)) : "");
  return hp.average
    ? Math.floor((Number(hp.count) * (hp.faces + 1)) / 2 + bonus) +
        "（" +
        formula +
        "）"
    : formula;
}
export function abilityParts(value: string): [string, string] | null {
  const match = value
    .trim()
    .match(/^(\d*)\s*(?:[(（]\s*([+−-]?\d*)\s*[）)])?$/);
  return match ? [match[1], (match[2] ?? "").replace("−", "-")] : null;
}
export function calculatedSkillValue(block: import("./model").StatBlock, sheet: CreatureSheet, skill: string): string {
  const mapping = skillAbilities[skill];
  const tier = sheet.skillTiers?.[skill] ?? 0;
  if (!mapping) return sheet.skills[skill] ?? "";
  if (sheet.skillOverrides?.[skill]) return sheet.skills[skill] ?? "";
  const score = statAbilities(block).find((ability) => ability.label === mapping.ability)?.value ?? "";
  const parts = abilityParts(score);
  if (!parts || !/^\d+$/.test(parts[0])) return sheet.skills[skill] ?? "";
  if (tier > 0 && !/^[+-]?\d+$/.test(sheet.proficiency)) return sheet.skills[skill] ?? "";
  const abilityModifier = Math.floor((Number(parts[0]) - 10) / 2);
  const proficiencyBonus = tier > 0 ? Math.floor(Number(sheet.proficiency) * tier) : 0;
  const total = abilityModifier + proficiencyBonus;
  return total > 0 ? `+${total}` : String(total);
}
export function calculatedSaveValue(block: import("./model").StatBlock, sheet: CreatureSheet, ability: string): string {
  if (sheet.saveOverrides?.[ability]) return sheet.saves[ability] ?? "";
  const score = statAbilities(block).find((entry) => entry.label === ability)?.value ?? "";
  const parts = abilityParts(score);
  if (!parts || !/^\d+$/.test(parts[0])) return sheet.saves[ability] ?? "";
  const modifier = Math.floor((Number(parts[0]) - 10) / 2);
  const proficient = (sheet.saveTiers?.[ability] ?? 0) === 1;
  const total = modifier + (proficient && /^[+-]?\d+$/.test(sheet.proficiency) ? Number(sheet.proficiency) : 0);
  return total > 0 ? `+${total}` : String(total);
}
function explicitTier<T extends string>(tiers: Record<string, T | number> | undefined, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(tiers ?? {}, key);
}
export function fieldValues(sheet: CreatureSheet): Record<SheetField, string> {
  const modifiers = (entries: NumericEntries) =>
    Object.entries(entries)
      .filter(([, v]) => v !== "")
      .map(([key, v]) => key + signed(v))
      .join("，");
  return {
    armor: sheet.armor,
    hp: hpValue(sheet.hp),
    speeds: speedKinds
      .filter((k) => Number(sheet.speeds[k]) > 0)
      .map((k) => (k === "步行" ? "" : k) + sheet.speeds[k] + "尺")
      .join("，"),
    saves: modifiers(sheet.saves),
    skills: modifiers(sheet.skills),
    immunities: formatDamageEntries(sheet.immunities, { ...sheet.bypasses, ...(sheet.immunityBypasses ?? {}) }),
    resistances: formatDamageEntries(sheet.resistances, { ...sheet.bypasses, ...(sheet.resistanceBypasses ?? {}) }),
    vulnerabilities: (sheet.vulnerabilities ?? []).join("，"),
    conditionImmunities: (sheet.conditionImmunities ?? []).join("，"),
    senses: Object.entries(sheet.senses)
      .filter(([, v]) => v !== "")
      .map(([k, v]) => k + v + (k === "被动察觉" ? "" : "尺"))
      .join("，"),
    languages: [sheet.languages.join("，"), sheet.customLanguages?.trim() ?? ""].filter(Boolean).join("，"),
    cr: sheet.cr,
    proficiency: sheet.proficiency ? signed(sheet.proficiency) : "",
  };
}
function formatDamageEntries(
  values: string[],
  bypasses: Record<string, BypassKind[]>,
): string {
  return values
    .map((value) => {
      const bypass = bypasses[value] ?? [];
      return bypass.length
        ? `${bypass.map((kind) => kind === "魔法" ? "非魔法的" : `非${kind}武器的`).join("、")}${value}伤害`
        : value;
    })
    .join("，");
}
/** Update a fixed row in place so other authored text and its rich indices stay intact. */
export function applySheet(block: StatBlock, sheet: CreatureSheet): StatBlock {
  const skills = { ...sheet.skills };
  const skillTiers = sheet.skillTiers ?? {};
  const skillOverrides = { ...sheet.skillOverrides };
  for (const skill of choices.skills) {
    if (explicitTier(skillTiers, skill) && (skillTiers[skill] ?? 0) === 0 && !skillOverrides[skill]) {
      delete skills[skill];
      delete skillOverrides[skill];
    } else if ((skillTiers[skill] ?? 0) > 0 && !skillOverrides[skill]) {
      skills[skill] = calculatedSkillValue(block, { ...sheet, skills, skillTiers, skillOverrides }, skill);
    }
  }
  const saves = { ...sheet.saves };
  const saveTiers = sheet.saveTiers ?? {};
  const saveOverrides = { ...sheet.saveOverrides };
  for (const ability of statAbilityLabels) {
    if (explicitTier(saveTiers, ability) && (saveTiers[ability] ?? 0) === 0 && !saveOverrides[ability]) {
      delete saves[ability];
      delete saveOverrides[ability];
    } else if ((saveTiers[ability] ?? 0) === 1 && !saveOverrides[ability]) {
      saves[ability] = calculatedSaveValue(block, { ...sheet, saves, saveTiers, saveOverrides }, ability);
    }
  }
  const nextSheet: CreatureSheet = { ...emptySheet(), ...sheet, saves, saveTiers, saveOverrides, skills, skillTiers, skillOverrides };
  const values = fieldValues(nextSheet);
  const previous = block.sheet && fieldValues(block.sheet);
  const lines = [...block.lines];
  for (const key of Object.keys(fieldLabels) as SheetField[]) {
    if (previous?.[key] === values[key]) continue;
    const index = lines.findIndex((line) => line.sheetField === key);
    if (index < 0 && !values[key]) continue;
    const row: StatField = {
      label: fieldLabels[key],
      value: values[key],
      sheetField: key,
      group: ["armor", "hp", "speeds"].includes(key) ? "core" : "other",
    };
    if (index < 0) lines.push(row);
    else lines[index] = { ...lines[index], label: row.label, value: row.value };
  }
  const identityEdited =
    !block.sheet ||
    block.sheet.size !== sheet.size ||
    block.sheet.creature !== sheet.creature ||
    block.sheet.alignment !== sheet.alignment;
  return {
    ...block,
    sheet: nextSheet,
    lines,
    creatureType: identityEdited
      ? [[sheet.size, sheet.creature].filter(Boolean).join(""), sheet.alignment].filter(Boolean).join("，")
      : block.creatureType,
  };
}
export function newCreature(): StatBlock {
  const sheet = emptySheet();
  sheet.armor = "10";
  sheet.hp.count = "1";
  sheet.speeds = { 步行: "30" };
  sheet.cr = "0";
  sheet.proficiency = "+2";
  return applySheet(
    {
      id: createId("stat"),
      type: "statBlock",
      name: "新生物",
      english: "",
      span: "column",
      lines: [],
      abilities: statAbilityLabels.map((label) => ({
        label,
        value: "10 (+0)",
      })),
      actions: [{ name: "动作", text: "", kind: "action" }],
    },
    sheet,
  );
}
function readField(
  sheet: CreatureSheet,
  field: SheetField,
  value: string,
): boolean {
  if (field === "armor") {
    sheet.armor = value;
    return true;
  }
  if (field === "hp") {
    const m = value
      .replace(/\s/g, "")
      .replace(/−/g, "-")
      .match(/^(?:(\d+)[(（](.+)[）)]|(.+))$/);
    const d = (m?.[2] ?? m?.[3] ?? "").match(
      /^(\d+)d(4|6|8|10|12|20)([+-]\d+)?$/i,
    );
    if (
      !d ||
      (m?.[1] &&
        Number(m[1]) !==
          Math.floor(
            (Number(d[1]) * (Number(d[2]) + 1)) / 2 + Number(d[3] ?? 0),
          ))
    )
      return false;
    sheet.hp = {
      count: d[1],
      faces: Number(d[2]),
      bonus: d[3] ?? "",
      average: !!m?.[1],
    };
    return true;
  }
  if (field === "cr" || field === "proficiency") {
    if (!(field === "cr" ? /^(?:\d+|1\/(?:2|4|8))$/ : /^[+-]?\d+$/).test(value))
      return false;
    sheet[field] = value;
    return true;
  }
  const parts = value.split(/[,，、]/).map((v) => v.trim());
  if (
    field === "languages" ||
    field === "resistances" ||
    field === "immunities" ||
    field === "vulnerabilities" ||
    field === "conditionImmunities"
  ) {
    const options =
      field === "languages" ? choices.languages : field === "conditionImmunities" ? choices.conditionImmunities : choices.resistances;
    if ((field !== "languages" && !parts.every((v) => options.includes(v))) || new Set(parts).size !== parts.length)
      return false;
    if (field === "languages") {
      const known = parts.filter((part) => choices.languages.includes(part));
      sheet.languages = known;
      sheet.customLanguages = parts.filter((part) => !choices.languages.includes(part)).join("，");
    } else sheet[field] = parts;
    return true;
  }
  const entries: NumericEntries = {};
  for (const part of parts) {
    const m = part.match(/^(.*?)([+−-]?\d+)\s*(尺)?$/);
    if (!m) return false;
    const key = m[1].trim() || (field === "speeds" ? "步行" : "");
    const options: readonly string[] =
      field === "speeds" ? speedKinds : choices[field];
    if (
      !options.includes(key) ||
      Object.prototype.hasOwnProperty.call(entries, key)
    )
      return false;
    if ((field === "speeds" || field === "senses") && !/^\d+$/.test(m[2]))
      return false;
    if (
      m[3] &&
      !(field === "speeds" || (field === "senses" && key !== "被动察觉"))
    )
      return false;
    entries[key] = m[2].replace("−", "-");
  }
  sheet[field] = entries;
  return true;
}
export function convertCreature(block: StatBlock): StatBlock {
  if (block.sheet) return block;
  const sheet = emptySheet();
  const [type, ...alignment] = (block.creatureType ?? "").split(/[，,]/);
  const sizeMatch = type.match(/^(微型|小型|中型|大型|巨型|超巨型)\s*(.*)$/);
  sheet.size = sizeMatch?.[1] ?? "";
  sheet.creature = (sizeMatch?.[2] ?? type).trim();
  sheet.alignment = alignment.join("，").trim();
  const fields = Object.entries(fieldLabels) as [SheetField, string][];
  const seen = new Set<SheetField>();
  const lines = block.lines.map((line, i) => {
    const match =
      !line.value.trim() && line.label.match(/^([^：:]+)[：:]\s*(.+)$/);
    const label = (match ? match[1] : line.label).trim();
    const value = (match ? match[2] : line.value).trim();
    const field = fields.find(([, name]) => name === label)?.[0];
    if (
      !field ||
      seen.has(field) ||
      block.rich?.["lines[" + i + "].value"] ||
      block.rich?.["lines[" + i + "].label"] ||
      !readField(sheet, field, value)
    )
      return line;
    seen.add(field);
    return { ...line, sheetField: field };
  });
  return { ...block, sheet, lines };
}
export function visibleStatField(line: StatField): boolean {
  return (
    !line.sheetField || !!line.value.trim() || /[：:]\s*\S/.test(line.label)
  );
}

export function sheetIssues(block: StatBlock): string[] {
  const s = block.sheet;
  if (!s) return [];
  const issues: string[] = [];
  // Conditional and composite legacy fields remain valid authored data.
  const hasOriginal = (label: string) =>
    block.lines.some(
      (line) =>
        !line.sheetField &&
        ((line.label.trim() === label && !!line.value.trim()) ||
          new RegExp("(?:^|\\s)" + label + "[：:]\\s*\\S").test(line.label)),
    );
  if (!s.armor.trim() && !hasOriginal("护甲等级"))
    issues.push("护甲等级不能为空");
  if (
    !(hasOriginal("生命值") && !s.hp.count) &&
    (!/^\d+$/.test(s.hp.count) ||
      Number(s.hp.count) < 1 ||
      !dieFaces.some((n) => n === s.hp.faces) ||
      !/^([+-]?\d+)?$/.test(s.hp.bonus))
  )
    issues.push("生命骰需要正整数数量、合法面数和整数加值");
  if (
    (!hasOriginal("速度") && !Object.values(s.speeds).some((v) => v !== "")) ||
    Object.values(s.speeds).some((v) => v !== "" && !/^\d+$/.test(v))
  )
    issues.push("至少填写一种非负整数速度");
  if (!(hasOriginal("挑战等级") && !s.cr) && !/^(\d+|1\/(2|4|8))$/.test(s.cr))
    issues.push("挑战等级需要非负整数或 1/8、1/4、1/2");
  if (
    !(hasOriginal("熟练加值") && !s.proficiency) &&
    !/^[+-]?\d+$/.test(s.proficiency)
  )
    issues.push("熟练加值需要整数");
  for (const [label, entries] of [
    ["豁免", s.saves],
    ["技能", s.skills],
    ["感官", s.senses],
  ] as const) {
    if (
      Object.values(entries).some(
        (v) => !(label === "感官" ? /^\d+$/ : /^[+-]?\d+$/).test(v),
      )
    )
      issues.push(label + "选项需要整数");
  }
  return issues;
}
