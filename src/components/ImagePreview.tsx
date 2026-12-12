import { imageRenderSettings, imageSpansColumns, imageWidthFactor, pageDimensions } from "../model";
import type { ImageBlock, Project } from "../model";
import { useState } from "react";
import { RichTextFlow } from "./InlineRuns";

export function ImagePreview({ block, project, blockId }: { block: ImageBlock; project: Project; blockId?: string }) {
  const [intrinsic, setIntrinsic] = useState({ src: "", ratio: 1 });
  const asset = project.assets.find(asset => asset.id === block.assetId);
  if (!asset) return <span>图片资源缺失</span>;
  const settings = imageRenderSettings(block, project.settings.pageSize);
  const absolute = settings.positionMode === "absolute";
  const mm = (value: number) => `${value / pageDimensions(project.settings.pageSize).width * 100}cqw`;
  const height = absolute ? settings.heightMm : settings.maxHeight;
  const containedWidth = height && intrinsic.src === asset.dataUrl ? `min(100%, ${mm(height * intrinsic.ratio)})` : "100%";
  return <figure data-block-id={blockId} className={`image-preview ${imageSpansColumns(block.layout) ? "paper-full" : ""}${block.bleed ? " image-bleed" : ""}`} style={{
    position: absolute ? "absolute" : "relative",
    width: absolute ? mm(settings.widthMm) : `${imageWidthFactor(block) * 100}%`,
    left: absolute ? mm(settings.pageXmm) : mm(settings.offsetXmm),
    top: absolute ? mm(settings.pageYmm) : undefined,
    marginTop: absolute ? 0 : mm(settings.offsetYmm),
    marginLeft: absolute || settings.alignment === "left" ? 0 : "auto",
    marginRight: absolute || settings.alignment === "right" ? 0 : "auto",
  }}>
    {asset.mimeType === "application/pdf" ? <div>PDF 图片：请编译查看</div> : <img src={asset.dataUrl} alt={block.altText} onLoad={event => {
      const img = event.currentTarget;
      if (img.naturalHeight) setIntrinsic({ src: asset.dataUrl, ratio: img.naturalWidth / img.naturalHeight });
    }} style={{
      display: "block", width: settings.fit === "cover" && height ? "100%" : containedWidth, maxWidth: "100%", marginInline: "auto",
      height: settings.fit === "cover" && height ? mm(height) : "auto",
      maxHeight: height ? mm(height) : undefined,
      objectFit: settings.fit,
      border: settings.edgeStyle === "line" ? "1px solid #b79c61" : "none",
      boxShadow: settings.edgeStyle === "shadow" ? "3px 3px 4px #0003" : "none",
    }} />}
    {block.caption && <figcaption><RichTextFlow block={block} field="caption" value={block.caption} /></figcaption>}
  </figure>;
}
