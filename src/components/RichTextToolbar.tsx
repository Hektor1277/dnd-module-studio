import { Bold, Italic, List, ListOrdered, Palette, Strikethrough, Type, Underline } from "lucide-react";
import { inlineColors, inlineSizes } from "../model";
import type { InlineColor, InlineFormatPatch, InlineMark, InlineSize } from "../model";
import { useRichTextToolbar } from "./RichTextContext";

interface MarkButtonDefinition {
  mark: InlineMark;
  label: string;
  icon: typeof Bold;
}

const markButtons: readonly MarkButtonDefinition[] = [
  { mark: "bold", label: "加粗", icon: Bold },
  { mark: "italic", label: "斜体", icon: Italic },
  { mark: "underline", label: "下划线", icon: Underline },
  { mark: "strike", label: "删除线", icon: Strikethrough },
];

/**
 * Selection-based rich-text toolbar.
 *
 * Sits above the editing surface and formats the text field that last owned the
 * selection. Buttons report their pressed state from the shared selection
 * snapshot. The font itself is fixed by the theme, so only character formatting,
 * colour and size presets are offered.
 *
 * @param props `disabled` while the current chapter is locked.
 * @returns Word-style formatting toolbar.
 */
export function RichTextToolbar({ disabled = false }: { disabled?: boolean }) {
  const { selection, activeField } = useRichTextToolbar();
  const formatting = selection?.formatting;
  const apply = (patch: InlineFormatPatch) => activeField.current?.apply(patch);
  const unavailable = disabled || !selection;
  return <div className="rich-text-toolbar" role="toolbar" aria-label="文字格式">
    <div className="toolbar-group rich-toolbar-group">
      <span className="toolbar-label">文字</span>
      {markButtons.map(({ mark, label, icon: Icon }) => <button
        key={mark}
        type="button"
        className={`rich-toolbar-button ${formatting?.[mark] ? "is-active" : ""}`}
        aria-label={label}
        aria-pressed={Boolean(formatting?.[mark])}
        disabled={unavailable}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => apply({ mark })}
      ><Icon size={15} /></button>)}
      <button type="button" className="rich-toolbar-button" aria-label="文本列表格式：无序" title="将当前文本字段的选中行设为无序列表；再次点击取消" disabled={unavailable} onMouseDown={(event) => event.preventDefault()} onClick={() => activeField.current?.toggleList("unordered")}><List size={15} /></button>
      <button type="button" className="rich-toolbar-button" aria-label="文本列表格式：有序" title="将当前文本字段的选中行设为有序列表；再次点击取消" disabled={unavailable} onMouseDown={(event) => event.preventDefault()} onClick={() => activeField.current?.toggleList("ordered")}><ListOrdered size={15} /></button>
      <span className="rich-toolbar-divider" aria-hidden="true" />
      <label className="rich-toolbar-select"><Palette size={14} /><span className="rich-toolbar-select-label">颜色</span>
        <select
          aria-label="文字颜色"
          disabled={unavailable}
          value={formatting?.color ?? ""}
          onChange={(event) => apply({ color: event.target.value ? event.target.value as InlineColor : null })}
        >
          <option value="">默认颜色</option>
          {Object.entries(inlineColors).map(([value, color]) => <option key={value} value={value}>{color.label}</option>)}
        </select>
      </label>
      <label className="rich-toolbar-select"><Type size={14} /><span className="rich-toolbar-select-label">字号</span>
        <select
          aria-label="字号"
          disabled={unavailable}
          value={formatting?.size ?? "md"}
          onChange={(event) => apply({ size: event.target.value as InlineSize })}
        >
          {Object.entries(inlineSizes).map(([value, size]) => <option key={value} value={value}>{size.label}</option>)}
        </select>
      </label>
      <span className="rich-toolbar-font" title="字体由当前主题统一控制，不能逐段更换">字体：主题固定</span>
    </div>
    <div className="rich-toolbar-hint" role="status">{disabled ? "当前章节已锁定，文字格式不可用" : selection ? "已定位文本：格式作用于当前选择" : "在下方文本中选择内容后使用格式工具"}</div>
  </div>;
}
