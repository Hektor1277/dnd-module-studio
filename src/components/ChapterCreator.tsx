import { FileText, List, X } from "lucide-react";
import type { InsertableChapterKind } from "../model";
import { chapterKindLabels } from "../model";

interface ChapterTypeOption {
  kind: InsertableChapterKind;
  icon: typeof FileText;
  description: string;
}

const optionDescriptions: Readonly<Record<InsertableChapterKind, string>> = {
  chapter: "模组主体章节：两个一级标题、提示框、表格和图片示例；可添加多个。",
  appendix: "放在全部正文章节之后的参考资料：完整生物资料块与物品表格示例；可添加多个。",
};

/**
 * Modal that asks which structural kind a new chapter should have.
 *
 * The mandatory “序” is not offered: every project already owns exactly one and
 * it is fixed first. The chooser therefore only inserts body chapters or
 * appendices.
 *
 * @param close Close the chooser without creating anything.
 * @param create Insert a new chapter of the chosen kind.
 */
export function ChapterCreator({ close, create }: { close: () => void; create: (kind: InsertableChapterKind) => void }) {
  const options: ChapterTypeOption[] = (["chapter", "appendix"] as const).map((kind) => ({
    kind,
    icon: kind === "chapter" ? FileText : List,
    description: optionDescriptions[kind],
  }));
  return <div className="settings-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
    <section className="settings-dialog chapter-creator-dialog" role="dialog" aria-modal="true" aria-labelledby="chapter-creator-title">
      <div className="settings-dialog-head"><div><span className="eyebrow">新建章节</span><h2 id="chapter-creator-title">选择章节类型</h2></div><button type="button" className="dialog-close" onClick={close} aria-label="取消新建章节"><X size={17} /></button></div>
      <p className="form-help">“序”已自动创建并固定在全文最前，不能删除、复制或移动；这里只新增正文与附录。</p>
      <div className="settings-dialog-form chapter-type-options">
        {options.map((option) => {
          const Icon = option.icon;
          return <button key={option.kind} type="button" data-chapter-kind={option.kind} className="settings-toggle chapter-type-option" onClick={() => create(option.kind)}><Icon size={17} /><span><strong>{chapterKindLabels[option.kind]}</strong><small>{option.description}</small></span></button>;
        })}
      </div>
      <div className="confirm-actions"><button type="button" className="secondary-button" onClick={close}>取消</button></div>
    </section>
  </div>;
}
