import { X } from "lucide-react";
import type { Chapter } from "../model";
import { chapterKind, chapterKindLabels } from "../model";

/**
 * Chapter-scoped settings: lock and deletion protection.
 *
 * The mandatory “序” is always undeletable, so it shows a static explanation
 * instead of the deletion-protection toggle. Locking is always reversible here:
 * the lock control stays enabled while the rest of the editor is read-only.
 * Paper size, theme and other document-wide options live in the global settings
 * dialog instead.
 *
 * @param props Chapter being edited and callbacks for its protection flags.
 * @returns The chapter settings dialog.
 */
export function ChapterSettingsPanel({ chapter, close, setLocked, setDeleteProtected }: {
  chapter: Chapter;
  close: () => void;
  setLocked: (locked: boolean) => void;
  setDeleteProtected: (protectedChapter: boolean) => void;
}) {
  const kind = chapterKind(chapter);
  const isFrontMatter = kind === "frontMatter";
  const locked = Boolean(chapter.locked);
  return <div className="settings-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
    <section className="settings-dialog chapter-settings-dialog" role="dialog" aria-modal="true" aria-labelledby="chapter-settings-title">
      <div className="settings-dialog-head"><div><span className="eyebrow">章节设置</span><h2 id="chapter-settings-title">章节设置</h2></div><button type="button" className="dialog-close" onClick={close} aria-label="关闭章节设置"><X size={17} /></button></div>
      <p className="form-help">“{chapter.title}”（{chapterKindLabels[kind]}）的设置只影响当前章节。纸张、主题、双栏与目录等全局选项在“设置 → 全局设置”中。</p>
      <div className="settings-dialog-form">
        <label className="settings-toggle"><input type="checkbox" aria-label="锁定章节" checked={locked} onChange={(event) => setLocked(event.target.checked)} /><span><strong>锁定章节</strong><small>锁定后整章只读：标题、正文块和块属性都不能修改；可随时在这里解锁。</small></span></label>
        {isFrontMatter
          ? <label className="settings-toggle"><input type="checkbox" aria-label="删除保护" checked={chapter.deleteProtected !== false} disabled={locked} onChange={(event) => setDeleteProtected(event.target.checked)} /><span><strong>删除保护</strong><small>默认开启，关闭后可删除“序”及其中全部内容。解锁章节后才能修改。</small></span></label>
          : <label className="settings-toggle"><input type="checkbox" aria-label="删除保护" checked={Boolean(chapter.deleteProtected)} disabled={locked} onChange={(event) => setDeleteProtected(event.target.checked)} /><span><strong>删除保护</strong><small>开启后“删除当前章节”不可用，避免误删。{locked ? "解锁章节后才能修改此设置。" : "需要删除时请先关闭它。"}</small></span></label>}
      </div>
      <div className="confirm-actions"><button type="button" className="primary-button" onClick={close}>完成</button></div>
    </section>
  </div>;
}
