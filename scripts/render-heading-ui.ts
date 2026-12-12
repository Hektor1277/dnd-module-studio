import { readFileSync, writeFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import App from "../src/App";
import { createId, starterProject } from "../src/model";
const css = readFileSync("src/styles.css", "utf8");
for (const [name, inserted] of [["before", false], ["after", true]] as const) {
  const project = structuredClone(starterProject);
  if (inserted) project.chapters[0].blocks.push({ id: createId("heading"), type: "heading", level: 2, text: "新标题", english: "New Heading" });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => key === "dnd-module-studio-project-v1" ? JSON.stringify(project) : null } });
  writeFileSync(`outputs/ui-smoke/heading-insert-${name}.html`, `<!doctype html><meta charset="utf-8"><style>${css}</style>${renderToStaticMarkup(React.createElement(App))}`);
}
