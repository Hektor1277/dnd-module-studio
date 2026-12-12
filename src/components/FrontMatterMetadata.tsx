import type { Project } from "../model";
import { requiredProjectFieldLabels } from "../validation";
import type { RequiredProjectField } from "../validation";
import { AutoGrowTextarea } from "./AutoGrowTextarea";
import { ImageAssetField } from "./ImageAssetField";

const fieldClassNames: Readonly<Record<RequiredProjectField, string>> = {
  title: "metadata-field metadata-title",
  subtitle: "metadata-field metadata-subtitle",
  author: "metadata-field metadata-author",
  version: "metadata-field metadata-version",
};

const fieldPlaceholders: Readonly<Record<RequiredProjectField, string>> = {
  title: "例如：风暴湾的余烬",
  subtitle: "例如：Stormbay Embers",
  author: "填写作者或制作组",
  version: "例如：1.0",
};

/**
 * Project title, subtitle, author, version and cover image, edited at the top
 * of the “序”.
 *
 * These values live on `Project` and are carried into the cover, the file name
 * and the PDF title block automatically; they are not duplicated on the chapter.
 * The metadata fields are required: blank values are marked in place and
 * save/compile refuse the project until they are filled. The cover is optional
 * and is stored as the project-level `coverImageAssetId`.
 *
 * @param project Project whose metadata and cover are edited.
 * @param update Called with the edited field and its new value.
 * @param updateCover Called with the selected cover asset id, or undefined to clear it.
 * @param uploadCover Called with a picked image file so the caller can store it.
 * @param inlineEnglish Whether the English subtitle sits on the title line.
 * @param updateInlineEnglish Called with the “中英文同行” checkbox state.
 * @param showAuthor Whether the cover title shows the author line.
 * @param updateShowAuthor Called with the “显示作者” checkbox state.
 * @param showVersion Whether the cover title shows the version line.
 * @param updateShowVersion Called with the “显示版本” checkbox state.
 * @returns The metadata and cover form shown above the “序” blocks.
 */
export function FrontMatterMetadata({ project, update, updateCover, uploadCover, inlineEnglish, updateInlineEnglish, showAuthor, updateShowAuthor, showVersion, updateShowVersion }: {
  project: Project;
  update: (field: RequiredProjectField, value: string) => void;
  updateCover: (assetId: string | undefined) => void;
  uploadCover: (file: File) => void;
  inlineEnglish: boolean;
  updateInlineEnglish: (value: boolean) => void;
  showAuthor: boolean;
  updateShowAuthor: (value: boolean) => void;
  showVersion: boolean;
  updateShowVersion: (value: boolean) => void;
}) {
  const fields = Object.keys(requiredProjectFieldLabels) as RequiredProjectField[];
  const missing = fields.filter((field) => !String(project[field] ?? "").trim());
  return <section className="front-matter-metadata" aria-label="项目信息">
    <header className="front-matter-metadata-head">
      <span className="eyebrow">项目信息 · 随“序”自动携带</span>
      <span className="metadata-required-note">保存与编译前必填</span>
    </header>
    <ImageAssetField className="metadata-cover" label="封面图片" description="作为模组封面，使用项目中已导入的图片资源。" assets={project.assets} value={project.coverImageAssetId} onChange={updateCover} onUpload={uploadCover} previewAlt="项目封面预览" />
    <div className="front-matter-metadata-fields">
      {fields.map((field) => {
        const value = String(project[field] ?? "");
        const invalid = !value.trim();
        return <label key={field} className={fieldClassNames[field]}>
          <span>{requiredProjectFieldLabels[field]}{invalid && <b className="required-mark">必填</b>}</span>
          <AutoGrowTextarea value={value} ariaLabel={requiredProjectFieldLabels[field]} placeholder={fieldPlaceholders[field]} invalid={invalid} onChange={(next) => update(field, next)} />
        </label>;
      })}
    </div>
    <label className="settings-toggle metadata-title-toggle">
      <input type="checkbox" aria-label="模组标题中英文同行" checked={inlineEnglish} onChange={(event) => updateInlineEnglish(event.target.checked)} />
      <span>
        <strong>模组标题中英文同行</strong>
        <small>默认中文标题与英文副标题分行显示；勾选后同一行，两者均为 H0 20.05pt 加粗。</small>
      </span>
    </label>
    <div className="metadata-title-visibility">
      <label className="settings-toggle metadata-title-toggle">
        <input type="checkbox" aria-label="显示作者" checked={showAuthor} onChange={(event) => updateShowAuthor(event.target.checked)} />
        <span>
          <strong>显示作者</strong>
          <small>在封面/模组标题下显示作者或制作组；关闭后 PDF、HTML 与预览同时隐藏。</small>
        </span>
      </label>
      <label className="settings-toggle metadata-title-toggle">
        <input type="checkbox" aria-label="显示版本" checked={showVersion} onChange={(event) => updateShowVersion(event.target.checked)} />
        <span>
          <strong>显示版本</strong>
          <small>在封面/模组标题下显示版本号；关闭后 PDF、HTML 与预览同时隐藏。</small>
        </span>
      </label>
    </div>
    {missing.length > 0 && <p className="metadata-warning" role="alert">保存与编译前请填写：{missing.map((field) => requiredProjectFieldLabels[field]).join("、")}。</p>}
  </section>;
}
