import { useRef } from "react";
import { ImagePlus, X } from "lucide-react";
import type { ImageAsset } from "../model";

/**
 * A special project or chapter image field: preview, asset picker, upload and
 * clear.
 *
 * The cover lives on the “序” and the chapter header image on each body
 * chapter, so both use this component and share one interaction model. Image
 * assets are project-wide; selecting one only stores its id on the project or
 * chapter that displays it.
 *
 * @param props Field label/description, available assets and change callbacks.
 * @returns The image field, including a hidden file input for uploads.
 */
export function ImageAssetField({ label, description, assets, value, onChange, onUpload, previewAlt, className = "" }: {
  label: string;
  description: string;
  assets: ImageAsset[];
  value?: string;
  onChange: (assetId: string | undefined) => void;
  onUpload: (file: File) => void;
  previewAlt: string;
  className?: string;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  // Covers and chapter header images are compiled through \includegraphics, so a
  // PDF asset cannot serve as one; only image assets are selectable.
  const imageAssets = assets.filter((asset) => asset.mimeType.startsWith("image/"));
  const selected = imageAssets.find((asset) => asset.id === value);
  return <div className={`image-asset-field ${className}`.trim()}>
    <div className="image-asset-field-head">
      <strong>{label}</strong>
      <span>{description}</span>
    </div>
    <div className="image-asset-field-body">
      {selected
        ? <img className="image-asset-field-preview" src={selected.dataUrl} alt={previewAlt} />
        : <div className="image-asset-field-empty" aria-hidden="true"><ImagePlus size={18} /><span>未选择{label}</span></div>}
      <div className="image-asset-field-controls">
        <select aria-label={label} value={value ?? ""} onChange={(event) => onChange(event.target.value || undefined)}>
          <option value="">无{label}</option>
          {imageAssets.map((asset) => <option key={asset.id} value={asset.id}>{asset.name}</option>)}
        </select>
        <button type="button" className="secondary-button image-asset-field-upload" onClick={() => fileInput.current?.click()}><ImagePlus size={14} /> 上传{label}…</button>
        {value && <button type="button" className="text-button image-asset-field-clear" onClick={() => onChange(undefined)}><X size={12} /> 清除{label}</button>}
      </div>
    </div>
    <input
      ref={fileInput}
      className="hidden-input"
      type="file"
      accept="image/png,image/jpeg"
      aria-label={`选择${label}文件`}
      onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) onUpload(file);
        event.target.value = "";
      }}
    />
  </div>;
}
