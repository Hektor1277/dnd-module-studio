import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createBlankProject, createImageBlock } from "../../src/model";
import { renderProject } from "../../src/renderer";
import { exportProject } from "../../src/storage";

const directory = process.argv[2];
if (!directory) throw new Error("Specify the sample output directory");

const image = await readFile(join(directory, "assets", "beacon.png"));
const project = createBlankProject("雾港信标验收样例", "Mist Harbor Beacon");
project.id = "mist-harbor-acceptance";
project.author = "D&D模组编辑器验收样例";
project.assets = [{
  id: "beacon",
  name: "beacon.png",
  mimeType: "image/png",
  dataUrl: `data:image/png;base64,${image.toString("base64")}`,
}];
project.chapters[1].title = "信标调查";
project.chapters[1].blocks = [
  { id: "beacon-heading", type: "heading", level: 1, text: "陌生的铃声" },
  { id: "beacon-text", type: "paragraph", text: "雾港的信标准时闪烁。守灯人把潮汐表交给旅人，约定入夜后在石桥会合。" },
  { ...createImageBlock("beacon", "蓝色海岸边的原创信标插画"), caption: "雾港信标图" },
  { id: "beacon-table", type: "table", headers: ["巡灯时刻", "通行条件"], rows: [["初更", "听见两次短鸣"]], span: "column" },
  { id: "beacon-note", type: "callout", variant: "dmNote", title: "巡灯记录", text: "今晚有两次短鸣，第二次之后才能打开信标室。", span: "column", placement: "here" },
];

const projectFile = await exportProject(project);
await writeFile(join(directory, "mist-harbor.dndproj"), Buffer.from(await projectFile.arrayBuffer()));
await writeFile(join(directory, "main.tex"), renderProject(project, { columnFlow: "native", includeComments: true }), "utf8");
