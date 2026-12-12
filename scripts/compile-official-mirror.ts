// Renders the rpgtex example's "Text Boxes" chapter with our official-5e
// strict layout so the template PDF and this fixture can be compared directly.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { starterProject } from "../src/model";
import type { Block, Project } from "../src/model";
import { renderProject } from "../src/renderer";
import { stageTheme } from "./theme-files";

const root = resolve(import.meta.dirname, "..");
const out = resolve(root, "build", "official-mirror");
mkdirSync(resolve(out, "assets"), { recursive: true });

const blocks: Block[] = [
  { id: "p-intro", type: "paragraph", text: "The module has three environments for setting text apart so that it is drawn to the reader's attention. DndReadAloud is used for text that a game master would read aloud." },
  { id: "read", type: "callout", variant: "readAloud", title: "", text: "As you approach this module you get a sense that the blood and tears of many generations went into its making. A warm feeling welcomes you as you type your first words.", span: "column", placement: "here" },
  { id: "h-aside", type: "heading", level: 1, text: "As an Aside", english: "" },
  { id: "p-comment", type: "paragraph", text: "The other two environments are the DndComment and the DndSidebar. The DndComment is breakable and can safely be used inline in the text." },
  { id: "comment", type: "callout", variant: "story", title: "This Is a Comment Box!", text: "A DndComment is a box for minimal highlighting of text. It lacks the ornamentation of DndSidebar, but it can handle being broken over a column.", span: "column", placement: "here" },
  { id: "p-sidebar", type: "paragraph", text: "The DndSidebar is not breakable and is best used floated toward a page corner as it is below." },
  { id: "h-tables", type: "heading", level: 1, text: "Tables", english: "" },
  { id: "p-table", type: "paragraph", text: "The DndTable colors the even rows and is set to the width of a line by default." },
  { id: "table", type: "table", headers: ["Table head", "Table head"], rows: [["Some value", "Some value"], ["Some value", "Some value"], ["Some value", "Some value"]], span: "column" },
  { id: "sidebar", type: "callout", variant: "dmNote", title: "Behold the DnD Sidebar!", text: "The DndSidebar is used as a sidebar. It does not break over columns and is best used with a figure environment to float it to one corner of the page where the surrounding text can then flow around it.", span: "column", placement: "here" },
];

const project: Project = structuredClone(starterProject);
project.id = "official-mirror";
project.title = "The Dark LaTeX";
project.subtitle = "An Example of the dndbook Class";
project.author = "The rpgTeX Team";
project.version = "";
project.settings = { ...project.settings, pageSize: "letter", theme: "official-5e", officialLayout: "strict", twoColumn: true, headingNumbering: false, includeTableOfContents: false, includeHeadingEntries: false };
project.assets = [];
project.chapters = [{ id: "chapter-text-boxes", title: "Chapter 2: Text Boxes", english: "", blocks }];

stageTheme("official-5e", out, root);
writeFileSync(resolve(out, "main.tex"), renderProject(project));
const compiled = spawnSync("latexmk", ["-xelatex", "-interaction=nonstopmode", "-halt-on-error", "main.tex"], { cwd: out, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
writeFileSync(resolve(out, "compile.log"), `${compiled.stdout ?? ""}${compiled.stderr ?? ""}`);
if (compiled.status !== 0) {
  console.error((compiled.stdout ?? "").slice(-4000));
  process.exit(compiled.status ?? 1);
}
const log = readFileSync(resolve(out, "main.log"), "utf8");
console.log(`overfull=${(log.match(/Overfull \\[vh]box/g) ?? []).length} errors=${(log.match(/^! /gm) ?? []).length}`);
spawnSync("pdftoppm", ["-r", "130", "-png", "main.pdf", "page"], { cwd: out });
console.log(`pdf=${resolve(out, "main.pdf")}`);
