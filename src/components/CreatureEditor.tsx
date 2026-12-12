import { Plus, Settings } from "lucide-react";
import {
  type Block,
  type StatBlock,
  type StatActionKind,
  statAbilities,
} from "../model";
import { useState } from "react";
import { createPortal } from "react-dom";
import {
  abilityParts,
  applySheet,
  choices,
  dieFaces,
  emptySheet,
  fieldLabels,
  hpValue,
  speedKinds,
  type CreatureSheet,
  bypassKinds,
  calculatedSkillValue,
  physicalDamageKinds,
  skillAbilities,
  type SkillTier,
  type BypassKind,
  calculatedSaveValue,
} from "../creatureSheet";
import { RichTextField } from "./RichTextField";
import "./creatureEditor.css";

type Props = {
  block: StatBlock;
  locked?: boolean;
  update: (mutator: (current: Block) => Block) => void;
};
type ChoiceKey =
  "saves" | "skills" | "immunities" | "resistances" | "vulnerabilities" | "conditionImmunities" | "senses" | "languages";

function ModalPortal({ children }: { children: React.ReactNode }) {
  return createPortal(children, document.body);
}

function NumberEntry({
  label,
  value,
  change,
  unsigned = false,
  placeholder,
}: {
  label: string;
  value: string;
  change: (value: string) => void;
  unsigned?: boolean;
  placeholder?: string;
}) {
  return (
    <input
      aria-label={label}
      type="text"
      inputMode={unsigned ? "numeric" : "text"}
      value={value}
      placeholder={placeholder}
      onChange={(e) => {
        if ((unsigned ? /^\d*$/ : /^[+-]?\d*$/).test(e.target.value))
          change(e.target.value);
      }}
    />
  );
}
function modify<T>(items: T[], index: number, entry: T): T[] {
  return items.map((old, i) => (i === index ? entry : old));
}

function withoutRow(
  block: StatBlock,
  collection: "lines" | "actions",
  index: number,
): StatBlock {
  const next = { ...block };
  if (collection === "lines")
    next.lines = block.lines.filter((_, i) => i !== index);
  else next.actions = block.actions.filter((_, i) => i !== index);
  if (!block.rich) return next;
  next.rich = {};
  for (const [key, runs] of Object.entries(block.rich)) {
    const match = key.match(/^(lines|actions)\[(\d+)\](.*)$/);
    if (match && match[1] === collection) {
      const n = Number(match[2]);
      if (n !== index)
        next.rich[collection + "[" + (n > index ? n - 1 : n) + "]" + match[3]] =
          runs;
    } else next.rich[key] = runs;
  }
  return next;
}

function editorSheet(block: StatBlock): CreatureSheet {
  const sheet = { ...emptySheet(), ...(block.sheet ?? {}), bypasses: block.sheet?.bypasses ?? {} };
  const saveTiers = { ...sheet.saveTiers };
  const saveOverrides = { ...sheet.saveOverrides };
  for (const ability of Object.keys(sheet.saves)) {
    if (!Object.prototype.hasOwnProperty.call(saveTiers, ability)) saveTiers[ability] = 1;
    if (!Object.prototype.hasOwnProperty.call(saveOverrides, ability)) saveOverrides[ability] = true;
  }
  const skillTiers = { ...sheet.skillTiers };
  const skillOverrides = { ...sheet.skillOverrides };
  for (const skill of Object.keys(sheet.skills)) {
    if (!Object.prototype.hasOwnProperty.call(skillTiers, skill)) skillTiers[skill] = 1;
    if (!Object.prototype.hasOwnProperty.call(skillOverrides, skill)) skillOverrides[skill] = true;
  }
  const normalizePhysicalBypasses = (fieldRules?: Record<string, BypassKind[]>) => {
    const existing = fieldRules ?? {};
    const shared = [...new Set([
      ...physicalDamageKinds.flatMap((damage) => sheet.bypasses[damage] ?? []),
      ...physicalDamageKinds.flatMap((damage) => existing[damage] ?? []),
    ])];
    return {
      ...existing,
      ...Object.fromEntries(physicalDamageKinds.map((damage) => [damage, shared])),
    };
  };
  return {
    ...sheet,
    saveTiers,
    saveOverrides,
    skillTiers,
    skillOverrides,
    immunityBypasses: normalizePhysicalBypasses(sheet.immunityBypasses),
    resistanceBypasses: normalizePhysicalBypasses(sheet.resistanceBypasses),
  };
}

function ChoiceRows({
  field,
  sheet,
  set,
  block,
  locked = false,
}: {
  field: ChoiceKey;
  sheet: CreatureSheet;
  block: StatBlock;
  set: (patch: Partial<CreatureSheet>) => void;
  locked?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const selected = sheet[field];
  const keys = field === "skills"
    ? choices.skills.filter((skill) => (sheet.skillTiers?.[skill] ?? (Object.prototype.hasOwnProperty.call(sheet.skills, skill) ? 1 : 0)) > 0 || sheet.skillOverrides?.[skill])
    : field === "saves"
      ? statAbilities(block).map((ability) => ability.label).filter((ability) => (sheet.saveTiers?.[ability] ?? (Object.prototype.hasOwnProperty.call(sheet.saves, ability) ? 1 : 0)) === 1 || sheet.saveOverrides?.[ability])
      : Array.isArray(selected) ? selected : Object.keys(selected);
  const baseAll = (field === "immunities" || field === "vulnerabilities") ? choices.resistances : choices[field];
  const all = (field === "immunities" || field === "resistances" || field === "vulnerabilities")
    ? [...physicalDamageKinds, ...baseAll.filter((item) => !physicalDamageKinds.includes(item as typeof physicalDamageKinds[number]))]
    : baseAll;
  const damageField = field === "immunities" || field === "resistances";
  const skillField = field === "skills";
  const bypassMap = field === "immunities"
    ? { ...sheet.bypasses, ...(sheet.immunityBypasses ?? {}) }
    : { ...sheet.bypasses, ...(sheet.resistanceBypasses ?? {}) };
  const bypassPatch = field === "immunities" ? "immunityBypasses" : "resistanceBypasses";
  const selectionLabel = keys.length ? keys.join("、") : "未设置";
  function toggle(key: string, checked: boolean) {
    if (Array.isArray(selected)) {
      set({ [field]: checked ? [...selected, key] : selected.filter((value) => value !== key) });
      return;
    }
    const next = { ...selected };
    if (checked) next[key] ??= "";
    else delete next[key];
    set({ [field]: next });
  }
  return (
    <div className="creature-choice-row">
      <strong>{fieldLabels[field]}</strong>
      <div>
        <div className="creature-choice-summary">{keys.length ? keys.map((key) => <span className="creature-passive-chip" key={key}>{key}{field === "skills" ? ` ${sheet.skills[key] ?? ""}` : field === "saves" ? ` ${sheet.saves[key] ?? ""}` : !Array.isArray(selected) ? ` ${selected[key] ?? ""}` : ""}</span>) : field === "languages" && sheet.customLanguages ? null : <span className="creature-passive-empty">未设置</span>}{field === "languages" && sheet.customLanguages && <span className="creature-passive-chip">{sheet.customLanguages}</span>}</div>
        <button type="button" disabled={locked} className="creature-gear-button" aria-label={`配置${fieldLabels[field]}`} title="打开配置" onClick={() => setOpen(true)}><Settings size={14} /></button>
      </div>
      {open && (
        <ModalPortal><div className="creature-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
        <div
          className="creature-popover"
          role="dialog"
          aria-modal="true"
          aria-label={`${fieldLabels[field]}配置`}
        >
          {!damageField && <strong>配置{fieldLabels[field]}</strong>}
          {damageField ? <div className="creature-damage-config"><strong>配置{fieldLabels[field]}</strong><strong>无视物理抗性</strong><div className="creature-damage-types">{all.map((key) => <label className="creature-option-row" key={key}><input type="checkbox" checked={keys.includes(key)} onChange={() => toggle(key, !keys.includes(key))} />{key}</label>)}</div><div className="creature-bypass-config"><div className="creature-bypass-options">{bypassKinds.map((kind) => { const checked = physicalDamageKinds.every((damage) => (bypassMap[damage] ?? []).includes(kind)); return <label className="creature-bypass-item" key={kind}><input type="checkbox" checked={checked} onChange={() => { const nextBypasses = { ...bypassMap }; for (const damage of physicalDamageKinds) nextBypasses[damage] = checked ? (bypassMap[damage] ?? []).filter((item) => item !== kind) : [...(bypassMap[damage] ?? []), kind]; set({ [bypassPatch]: nextBypasses } as Partial<CreatureSheet>); }} />{kind}</label>; })}</div></div></div> : <div className={`creature-option-list ${field === "saves" ? "is-saves" : ""} ${field === "senses" ? "is-senses" : ""} ${field === "conditionImmunities" || field === "vulnerabilities" ? "is-simple-choice" : ""} ${field === "vulnerabilities" ? "is-vulnerabilities" : ""}`}>{all.map((key) => {
            const checked = keys.includes(key);
            const value = Array.isArray(selected) ? "" : selected[key] ?? "";
            const skillTier = sheet.skillTiers?.[key] ?? (Object.prototype.hasOwnProperty.call(sheet.skills, key) ? 1 : 0);
            const cycleSkill = () => {
              const next = skillTier === 0 ? 1 : skillTier === 1 ? 0.5 : skillTier === 0.5 ? 2 : 0;
              const skillTiers = { ...sheet.skillTiers, [key]: next as SkillTier };
              const skillOverrides = { ...sheet.skillOverrides, [key]: false };
              const nextSheet = { ...sheet, skillTiers, skillOverrides };
              const skills = { ...sheet.skills };
              if (next === 0) delete skills[key];
              else skills[key] = calculatedSkillValue(block, nextSheet, key);
              set({ skillTiers, skillOverrides, skills });
            };
            const saveChecked = sheet.saveTiers?.[key] === 1 || (!Object.prototype.hasOwnProperty.call(sheet.saveTiers ?? {}, key) && Object.prototype.hasOwnProperty.call(sheet.saves, key));
            const saveValue = sheet.saveOverrides?.[key] ? sheet.saves[key] ?? "" : calculatedSaveValue(block, sheet, key);
            const toggleSave = () => {
              const saveTiers = { ...sheet.saveTiers, [key]: (saveChecked ? 0 : 1) as 0 | 1 };
              const saveOverrides = { ...sheet.saveOverrides, [key]: false };
              const nextSheet = { ...sheet, saveTiers, saveOverrides };
              const saves = { ...sheet.saves };
              if (saveChecked) delete saves[key];
              else saves[key] = calculatedSaveValue(block, nextSheet, key);
              set({ saveTiers, saveOverrides, saves });
            };
            const shownChecked = skillField ? skillTier > 0 : field === "saves" ? saveChecked : checked;
            return <div className="creature-option-row" key={key}><label>{skillField && <span className="skill-ability-abbr">{skillAbilities[key]?.abbreviation}</span>}<input type="checkbox" checked={shownChecked} onChange={() => skillField ? cycleSkill() : field === "saves" ? toggleSave() : toggle(key, !checked)} />{key}</label>{skillField && <button type="button" className="skill-tier-button" aria-label={key + "熟练等级"} onClick={cycleSkill}>{skillTier === 1 ? "熟练" : skillTier === 0.5 ? "半熟练" : skillTier === 2 ? "专精" : "非熟练"}</button>}{(skillField || field === "saves") && <NumberEntry label={key + "数值"} value={skillField ? (sheet.skillOverrides?.[key] ? (sheet.skills[key] ?? "") : calculatedSkillValue(block, sheet, key)) : (sheet.saveOverrides?.[key] ? (sheet.saves[key] ?? "") : saveValue)} placeholder="数值" change={(next) => field === "skills" ? set({ skills: { ...sheet.skills, [key]: next }, skillOverrides: { ...sheet.skillOverrides, [key]: true } }) : set({ saves: { ...sheet.saves, [key]: next }, saveOverrides: { ...sheet.saveOverrides, [key]: true } })} />}{!skillField && field !== "saves" && Array.isArray(selected) === false && <NumberEntry label={key + "数值"} unsigned={field === "senses"} value={value} placeholder="数值" change={(next) => set({ [field]: { ...selected, [key]: next } })} />}{field === "senses" && key !== "被动察觉" && <span className="creature-unit-spacer" />}</div>;
          })}</div>}
          {field === "languages" && <label className="creature-custom-language"><span>其他语言或说明</span><input aria-label="其他语言或说明" value={sheet.customLanguages ?? ""} placeholder="可输入自定义语言或特殊说明" onChange={(event) => set({ customLanguages: event.target.value })} /></label>}
          <button type="button" onClick={() => setOpen(false)}>
            完成
          </button>
        </div>
        </div></ModalPortal>
      )}
    </div>
  );
}

export function CreatureEditor({ block, update, locked = false }: Props) {
  const [editingAction, setEditingAction] = useState<{ index: number; traits: boolean } | null>(null);
  const [editingLegacyTrait, setEditingLegacyTrait] = useState<number | null>(null);
  const sheet = editorSheet(block);
  const set = (patch: Partial<CreatureSheet>) =>
    !locked && update((current) =>
      current.type === "statBlock" && current.sheet
        ? applySheet(current, { ...emptySheet(), ...current.sheet, bypasses: current.sheet.bypasses ?? {}, ...patch })
        : current,
    );
  const rich = (path: string, label: string, collapsible = false, className?: string) => (
    <RichTextField
      block={block}
      field={path}
      update={update}
      ariaLabel={label}
      placeholder={label}
      formattingOverlay
      collapsible={collapsible}
      className={className}
    />
  );
  function actionSection(traits: boolean) {
    return (
      <section className="creature-section">
        <h3>
          {traits ? "特性" : "动作"}
          <button
            type="button"
            aria-label={traits ? "添加特性" : "添加动作"}
            onClick={() => !locked &&
              update((current) =>
                current.type === "statBlock"
                  ? {
                      ...current,
                      actions: [
                        ...current.actions,
                        {
                          kind: traits ? "trait" : "action",
                          name: "",
                          text: "",
                        },
                      ],
                    }
                  : current,
              )
            }
          >
            添加
          </button>
        </h3>
        <div className="stat-action-list-header"><span>名称与说明</span><span>使用</span><span>掷骰</span><span>公式</span></div>
        {block.actions.map(
          (action, i) =>
            (action.kind === "trait") === traits && (
              <div key={i} className="stat-action-summary">
                <button
                  type="button"
                  className="stat-action-summary-button"
                  onClick={() => !locked && setEditingAction({ index: i, traits })}
                >
                  <strong>
                    {action.name || (traits ? "未命名特性" : "未命名动作")}
                  </strong>
                  <span>{action.text || "未填写说明"}</span>
                  <small className="stat-action-meta"><span>{action.uses || "—"}</span><span>{action.roll || "—"}</span><span>{action.formula || "—"}</span></small>
                </button>
                {editingAction?.index === i && editingAction.traits === traits && (
                    <ModalPortal><div className="creature-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setEditingAction(null); }}>
                    <div
                    className="creature-popover stat-action-dialog"
                    role="dialog"
                    aria-modal="true"
                    aria-label={traits ? "编辑特性" : "编辑动作"}
                  >
                    <div className="stat-action-dialog-head"><strong>{traits ? "编辑特性" : "编辑动作"}</strong><button type="button" className="stat-action-delete" onClick={() => { update((current) => current.type === "statBlock" ? withoutRow(current, "actions", i) : current); setEditingAction(null); }}>删除</button></div>
                    {!traits && (
                      <select
                        aria-label="动作类别"
                        value={action.kind ?? "action"}
                        onChange={(e) =>
                          update((current) =>
                            current.type === "statBlock"
                              ? {
                                  ...current,
                                  actions: modify(current.actions, i, {
                                    ...current.actions[i],
                                    kind: e.target.value as StatActionKind,
                                  }),
                                }
                              : current,
                          )
                        }
                      >
                        <option value="action">动作</option>
                        <option value="reaction">反应</option>
                        <option value="legendary">传奇动作</option>
                        <option value="trait">特性</option>
                      </select>
                    )}
                    <div className="stat-action-meta-fields"><label>使用<input aria-label="使用次数" value={action.uses ?? ""} placeholder="例如：1/回合" onChange={(e) => update((current) => current.type === "statBlock" ? { ...current, actions: modify(current.actions, i, { ...current.actions[i], uses: e.target.value }) } : current)} /></label><label>掷骰<input aria-label="掷骰" value={action.roll ?? ""} placeholder="例如：+6" onChange={(e) => update((current) => current.type === "statBlock" ? { ...current, actions: modify(current.actions, i, { ...current.actions[i], roll: e.target.value }) } : current)} /></label><label>公式<input aria-label="公式" value={action.formula ?? ""} placeholder="例如：2d6+4" onChange={(e) => update((current) => current.type === "statBlock" ? { ...current, actions: modify(current.actions, i, { ...current.actions[i], formula: e.target.value }) } : current)} /></label></div>
                    <div className="stat-action-field-label"><strong>名称</strong>{rich("actions[" + i + "].name", "请输入名称")}</div>
                    <div className="stat-action-field-label"><strong>描述</strong>{rich("actions[" + i + "].text", "请输入描述")}</div>
                    <button type="button" className="stat-action-done" onClick={() => setEditingAction(null)}>
                      完成
                    </button>
                  </div>
                  </div></ModalPortal>
                )}
              </div>
            ),
        )}
        {traits && block.lines.map((line, index) => !line.sheetField && <div key={`legacy-${index}`} className="stat-action-summary"><button type="button" className="stat-action-summary-button" onClick={() => !locked && setEditingLegacyTrait(index)}><strong>{line.label.replace(/[：:]$/, "") || "旧资料特性"}</strong><span>{line.value || "点击编辑旧资料"}</span><small className="stat-action-meta"><span>—</span><span>—</span><span>—</span></small></button>{editingLegacyTrait === index && <ModalPortal><div className="creature-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setEditingLegacyTrait(null); }}><div className="creature-popover stat-action-dialog" role="dialog" aria-modal="true" aria-label="编辑特性"><div className="stat-action-dialog-head"><strong>编辑特性</strong><button type="button" className="stat-action-delete" onClick={() => { update((current) => current.type === "statBlock" ? withoutRow(current, "lines", index) : current); setEditingLegacyTrait(null); }}>删除</button></div><div className="stat-action-field-label"><strong>名称</strong><RichTextField block={block} field={`lines[${index}].label`} update={update} ariaLabel="请输入名称" placeholder="请输入名称" formattingOverlay /></div><div className="stat-action-field-label"><strong>描述</strong><RichTextField block={block} field={`lines[${index}].value`} update={update} ariaLabel="请输入描述" placeholder="请输入描述" formattingOverlay /></div><button className="stat-action-done" type="button" onClick={() => setEditingLegacyTrait(null)}>完成</button></div></div></ModalPortal>}</div>)}
      </section>
    );
  }
  return (
    <div className="creature-template">
      <section className="creature-section">
        <h3>基本信息</h3>
        <h4>名称</h4>
        <div className="stat-editor-title">
          {rich("name", "请输入中文名", false, "creature-name-cn")}
          {rich("english", "请输入英文名", false, "creature-name-en")}
        </div>
        <h4>体型·类型·阵营</h4>
        <div className="creature-grid">
          <label>
            体型
            <input
              value={sheet.size}
              placeholder="请输入体型，例如：大型"
              onChange={(e) => set({ size: e.target.value })}
            />
          </label>
          <label>生物类型<input value={sheet.creature} placeholder="请输入生物类型，例如：龙类" onChange={(e) => set({ creature: e.target.value })} /></label>
          <label>
            阵营
            <input
              value={sheet.alignment}
              placeholder="请输入阵营，例如：守序善良"
              onChange={(e) => set({ alignment: e.target.value })}
            />
          </label>
        </div>
      </section>
      <section className="creature-section">
        <h3>基本数据</h3>
          <div className="creature-basic-row">
          <div className="creature-inline-row"><strong>护甲等级</strong><input
            aria-required
            value={sheet.armor}
            placeholder="19（天生护甲）"
            onChange={(e) => set({ armor: e.target.value })}
          /></div>
          <div className="creature-dice">
          <strong>生命值</strong>
          <div className="creature-dice-roll">
          <NumberEntry
            label="生命骰数量"
            unsigned
            value={sheet.hp.count}
            placeholder="骰数"
            change={(count) => set({ hp: { ...sheet.hp, count } })}
          />
          <span>d</span>
          <span className="creature-die-suffix">
          <select
            aria-label="生命骰面数"
            value={sheet.hp.faces}
            onChange={(e) =>
              set({ hp: { ...sheet.hp, faces: Number(e.target.value) } })
            }
          >
            {dieFaces.map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select></span>
          <label>
            <NumberEntry
              label="生命骰加值"
              value={sheet.hp.bonus}
              placeholder="加值"
              change={(bonus) => set({ hp: { ...sheet.hp, bonus } })}
            />
          </label>
          </div>
          <div className="creature-dice-average">
          <label>
            <input
              type="checkbox"
              checked={sheet.hp.average}
              onChange={(e) =>
                set({ hp: { ...sheet.hp, average: e.target.checked } })
              }
            />
            <span>取均值</span>
          </label>
          <output>{hpValue(sheet.hp) || "均值"}</output>
          </div>
          </div>
          <div className="creature-speeds">
          {speedKinds.map((k) => (
            <label key={k}>
              {k}
              <NumberEntry
                label={k + "速度"}
                unsigned
                value={sheet.speeds[k] ?? ""}
                placeholder=""
                change={(v) => set({ speeds: { ...sheet.speeds, [k]: v } })}
              />
              <span>尺</span>
            </label>
          ))}
          </div>
        </div>
      </section>
      <section className="creature-section">
        <h3>属性值</h3>
        <div className="creature-scores">
          {statAbilities(block).map((a, i) => {
            const parts = abilityParts(a.value);
            const modifier = (score: string) => score ? String(Math.floor((Number(score) - 10) / 2)).replace(/^[1-9]/, "+$&") : "";
            const bonus = modifier(parts?.[0] ?? "");
            const write = (v: string) =>
              update((current) =>
                current.type === "statBlock"
                  ? (() => {
                      const next = { ...current, abilities: modify(statAbilities(current), i, { label: a.label, value: v }) };
                      return next.sheet ? applySheet(next, next.sheet) : next;
                    })()
                  : current,
              );
            return (
              <div key={a.label}>
                <strong>{a.label}</strong>
                {parts ? (
                <div className="creature-score-values">
                    <NumberEntry
                      label={a.label + "数值"}
                      unsigned
                      value={parts[0]}
                      placeholder="10"
                      change={(v) => write(v ? v + " (" + modifier(v) + ")" : "")}
                    />
                    <output aria-label={a.label + "调整值"} data-sign={Math.sign(Number(bonus))}>{bonus}</output>
                  </div>
                ) : (
                  rich("abilities[" + i + "].value", a.label + "原文")
                )}
              </div>
            );
          })}
        </div>
      </section>
      <section className="creature-section">
        <h3>被动属性</h3>
        {(
          [
            "saves",
            "skills",
            "resistances",
            "immunities",
            "conditionImmunities",
            "vulnerabilities",
            "senses",
            "languages",
          ] as const
        ).map((field) => (
          <ChoiceRows key={field} field={field} block={block} sheet={sheet} set={set} locked={locked} />
        ))}
        <div className="creature-grid">
          <label>
            挑战等级
            <input
              aria-required
              value={sheet.cr}
              placeholder="1/2"
              onChange={(e) => {
                if (/^\d*(?:\/\d*)?$/.test(e.target.value))
                  set({ cr: e.target.value });
              }}
            />
          </label>
          <label>
            熟练加值
            <NumberEntry
              label="熟练加值"
              value={sheet.proficiency}
              placeholder="+2"
              change={(v) => set({ proficiency: v })}
            />
          </label>
        </div>
      </section>
      {actionSection(true)}
      {actionSection(false)}
    </div>
  );
}
