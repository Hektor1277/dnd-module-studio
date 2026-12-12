import JSZip from "jszip";
import stormStyle from "../themes/storm-isle/dnd-module.sty?raw";
import officialStyle from "../themes/official-5e/dnd-module.sty?raw";
import notoSansUrl from "../themes/fonts/NotoSansSC.ttf?url";
import notoSerifUrl from "../themes/fonts/NotoSerifSC.ttf?url";
import notoSansRegularUrl from "../themes/fonts/NotoSansSC-Regular.ttf?url";
import notoSansBoldUrl from "../themes/fonts/NotoSansSC-Bold.ttf?url";
import notoSerifRegularUrl from "../themes/fonts/NotoSerifSC-Regular.ttf?url";
import notoSerifBoldUrl from "../themes/fonts/NotoSerifSC-Bold.ttf?url";
import { assetFileName, type Project } from "./model";
import { projectTheme } from "./themes";
import { renderProject } from "./renderer";

const officialFontUrls = {
  ...import.meta.glob("../themes/official-5e/fonts/*.otf", { query: "?url", import: "default", eager: true }),
  ...import.meta.glob("../themes/official-5e/fonts/*.ttf", { query: "?url", import: "default", eager: true }),
} as Record<string, string>;

function decodeDataUrl(dataUrl: string): Uint8Array | undefined {
  const match = /^data:[^;,]+;base64,(.*)$/s.exec(dataUrl);
  if (!match) return undefined;
  const binary = atob(match[1]);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function fetchBytes(url: string): Promise<ArrayBuffer> {
  return (await fetch(url)).arrayBuffer();
}

/** Self-contained LaTeX source archive: main.tex, style, fonts and assets. */
export async function buildLatexSourceArchive(project: Project): Promise<Uint8Array> {
  if (new Set(project.assets.map(asset => asset.id)).size !== project.assets.length) throw new Error("项目包含重复图片资源 ID");
  const zip = new JSZip();
  zip.file("main.tex", renderProject(project, { columnFlow: "native", includeComments: true }));
  zip.file("dnd-module.sty", projectTheme(project) === "official-5e" ? officialStyle : stormStyle);
  zip.file("README.md", [
    "D&D Module Studio 导出的 LaTeX 源码",
    "",
    "编译：latexmk -xelatex main.tex",
    "需要 XeLaTeX、latexmk 和 ctex 等 TeX Live 组件。",
    "请保留 dnd-module.sty、fonts/、assets/ 的目录结构。",
  ].join("\n"));
  const fonts: Record<string, string> = {
    "fonts/NotoSansSC.ttf": notoSansUrl,
    "fonts/NotoSerifSC.ttf": notoSerifUrl,
    "fonts/NotoSansSC-Regular.ttf": notoSansRegularUrl,
    "fonts/NotoSansSC-Bold.ttf": notoSansBoldUrl,
    "fonts/NotoSerifSC-Regular.ttf": notoSerifRegularUrl,
    "fonts/NotoSerifSC-Bold.ttf": notoSerifBoldUrl,
  };
  for (const [path, url] of Object.entries(officialFontUrls)) fonts[`fonts/${path.split("/").at(-1) ?? "font"}`] = url;
  for (const [path, url] of Object.entries(fonts)) zip.file(path, await fetchBytes(url));
  for (const [index, asset] of project.assets.entries()) {
    const bytes = decodeDataUrl(asset.dataUrl);
    if (bytes) zip.file(`assets/${assetFileName(asset, index)}`, bytes);
  }
  return zip.generateAsync({ type: "uint8array" });
}
