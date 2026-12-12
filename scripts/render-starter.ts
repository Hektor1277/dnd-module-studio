import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderProject } from "../src/renderer";
import type { Project } from "../src/model";

const root = resolve(import.meta.dirname, "..");
const project = JSON.parse(readFileSync(resolve(root, "examples/starter/project.json"), "utf8")) as Project;
project.chapters = [
  JSON.parse(readFileSync(resolve(root, "examples/starter/chapters/001-introduction.json"), "utf8")),
];
project.assets = [];
const outputDir = resolve(root, "build/rendered-starter");
mkdirSync(outputDir, { recursive: true });
writeFileSync(resolve(outputDir, "main.tex"), renderProject(project, { includeComments: true }), "utf8");
copyFileSync(resolve(root, "themes/storm-isle/dnd-module.sty"), resolve(outputDir, "dnd-module.sty"));
