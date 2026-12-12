import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { resolveImageLayout, type Project } from "./model";

GlobalWorkerOptions.workerSrc = worker;

export async function inspectImageOverlap(pdf: string, project: Project): Promise<string[]> {
  const images = new Map(project.chapters.flatMap(chapter => chapter.blocks.flatMap(block => {
    if (block.type !== "image" || resolveImageLayout(block).positionMode !== "absolute") return [];
    const id = Array.from(new TextEncoder().encode(block.id), n => n.toString(16).padStart(2, "0")).join("");
    return [[`DND-IMAGE-${id}`, { chapter, block }] as const];
  })));
  if (!images.size) return [];
  const task = getDocument({ data: Uint8Array.from(atob(pdf.slice(pdf.indexOf(",") + 1)), c => c.charCodeAt(0)), isEvalSupported: false });
  const warnings: string[] = [];
  try {
    const doc = await task.promise;
    for (let pageNo = 1; pageNo <= doc.numPages; pageNo++) {
      const page = await doc.getPage(pageNo);
      const annotations = (await page.getAnnotations({ intent: "any" })).filter(a => images.has(a.contentsObj?.str));
      if (!annotations.length) continue;
      const text = await page.getTextContent();
      for (const annotation of annotations) {
        const { chapter, block } = images.get(annotation.contentsObj.str)!;
        const asset = project.assets.find(a => a.id === block.assetId);
        if (!asset) continue;
        const layout = resolveImageLayout(block);
        const [left, bottom, right, top] = annotation.rect;
        const label = `第 ${pageNo} 页 · ${chapter.title} · ${block.caption || asset.name}`;
        const hits = text.items.flatMap(item => {
          if (!("str" in item) || !item.str.trim() || item.width <= 0) return [];
          const [, , , , x, y] = item.transform;
          const cy = y + item.height * 0.35;
          if (cy <= bottom || cy >= top || x >= right || x + item.width <= left) return [];
          const chars = Array.from(item.str);
          return chars.flatMap((char, i) => {
            const cx = x + (i + 0.5) * item.width / chars.length;
            return char.trim() && cx > left && cx < right ? [{ char, u: (cx-left)/(right-left), v: (top-cy)/(top-bottom) }] : [];
          });
        });
        if (!hits.length) continue;
        let visible = hits;
        if (layout.edgeStyle !== "line" && asset.mimeType !== "image/jpeg") {
          if (asset.mimeType === "application/pdf") {
            warnings.push(`${label}：PDF 插图区域与正文相交，请检查透明区域和叠放效果。`);
            continue;
          }
          const image = new Image();
          image.src = asset.dataUrl;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = 192;
          canvas.height = 192;
          const ctx = canvas.getContext("2d")!;
          const scale = layout.fit === "cover" && layout.heightMm ? Math.max((right-left)/image.width,(top-bottom)/image.height) : 0;
          const sw = scale ? (right-left)/scale : image.width;
          const sh = scale ? (top-bottom)/scale : image.height;
          ctx.drawImage(image, (image.width-sw)/2, (image.height-sh)/2, sw, sh, 0, 0, 192, 192);
          const pixels = ctx.getImageData(0, 0, 192, 192).data;
          visible = hits.filter(({ u,v }) => pixels[(Math.floor(v*192)*192 + Math.floor(u*192))*4+3] >= 128);
        }
        if (visible.length) warnings.push(`${label}：图片可能遮住“${visible.slice(0, 18).map(h => h.char).join("")}”。可保留叠放，或在图片属性中调整坐标、切换随文排版。`);
      }
    }
    return warnings;
  } finally { await task.destroy(); }
}
