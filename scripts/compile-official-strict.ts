// Strict comparison fixture for the official-5e theme: Letter, 10pt template
// scale, English content mirroring the rpgtex example "Chapter 2: Text Boxes".
// Build-only; writes under build/official-strict/.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { starterProject } from "../src/model";
import type { Block, Project } from "../src/model";
import { renderProject } from "../src/renderer";
import { stageTheme } from "./theme-files";

const root = resolve(import.meta.dirname, "..");
const out = resolve(root, "build", "official-strict");
mkdirSync(resolve(out, "assets"), { recursive: true });

const blocks: Block[] = [
  { id: "p-intro", type: "paragraph", text: "The module has three environments for setting text apart so that it is drawn to the reader's attention. DndReadAloud is used for text that a game master would read aloud." },
  { id: "read", type: "callout", variant: "readAloud", title: "Read Aloud", text: "As you approach this module you get a sense that the blood and tears of many generations went into its making. A warm feeling welcomes you as you type your first words.", span: "column", placement: "here" },
  { id: "h-aside", type: "heading", level: 1, text: "As an Aside", english: "" },
  { id: "p-comment", type: "paragraph", text: "The other two environments are the DndComment and the DndSidebar. The DndComment is breakable and can safely be used inline in the text." },
  { id: "h-sub", type: "heading", level: 2, text: "A Second-Level Heading", english: "" },
  { id: "p-sub", type: "paragraph", text: "This subsection probes the template's 14.4pt heading with its gold rule." },
  { id: "h-subsub", type: "heading", level: 3, text: "A Third-Level Heading", english: "" },
  { id: "p-subsub", type: "paragraph", text: "This paragraph probes the 12pt third-level heading spacing." },
  { id: "comment", type: "callout", variant: "story", title: "This Is a Comment Box!", text: "A DndComment is a box for minimal highlighting of text. It lacks the ornamentation of DndSidebar, but it can handle being broken over a column.", span: "column", placement: "here" },
  { id: "p-sidebar", type: "paragraph", text: "The DndSidebar is not breakable and is best used floated toward a page corner as it is below." },
  { id: "h-tables", type: "heading", level: 1, text: "Tables", english: "" },
  { id: "p-table", type: "paragraph", text: "The DndTable colors the even rows and is set to the width of a line by default." },
  { id: "table", type: "table", headers: ["Table head", "Table head"], rows: [["Some value", "Some value"], ["Some value", "Some value"], ["Some value", "Some value"]], span: "column" },
  { id: "sidebar", type: "callout", variant: "dmNote", title: "Behold the DnD Sidebar!", text: "The DndSidebar is used as a sidebar. It does not break over columns and is best used with a figure environment to float it to one corner of the page where the surrounding text can then flow around it.", span: "column", placement: "here" },
  { id: "stat", type: "statBlock", name: "Monster Foo", english: "Monster Foo", creatureType: "Medium aberration, neutral evil", lines: [{ label: "Armor Class", value: "9 (12 with mage armor)" }, { label: "Hit Points", value: "13 (3d8 + 3)" }, { label: "Speed", value: "30 ft., fly 30 ft." }], abilities: [{ label: "STR", value: "12 (+1)" }, { label: "DEX", value: "8 (-1)" }, { label: "CON", value: "13 (+1)" }, { label: "INT", value: "10 (+0)" }, { label: "WIS", value: "14 (+2)" }, { label: "CHA", value: "15 (+2)" }], actions: [{ name: "Innate Spellcasting", kind: "trait", text: "Foo's spellcasting ability is Charisma. It can innately cast the following spells, requiring no material components: misty step." }, { name: "Multiattack", kind: "action", text: "The foo makes two melee attacks." }], span: "column" },
];

const project: Project = structuredClone(starterProject);
project.id = "official-strict";
project.title = "The Dark LaTeX";
project.subtitle = "An Example of the dndbook Class";
project.author = "The rpgTeX Team";
project.version = "";
project.settings = { ...project.settings, pageSize: "letter", theme: "official-5e", officialLayout: "strict", twoColumn: true, headingNumbering: false, includeTableOfContents: false, includeHeadingEntries: false };
project.assets = [];
project.chapters = [
  {
    id: "chapter-text-boxes",
    title: "Chapter 2: Text Boxes",
    english: "",
    blocks,
  },
];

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
const info = spawnSync("pdfinfo", ["main.pdf"], { cwd: out, encoding: "utf8" });
const pages = /Pages:\s+(\d+)/.exec(info.stdout)?.[1] ?? "?";
console.log(`pages=${pages} pdf=${resolve(out, "main.pdf")}`);
spawnSync("pdftoppm", ["-r", "130", "-png", "main.pdf", "page"], { cwd: out });
console.log(`rendered ${pages} page images under ${out}`);
