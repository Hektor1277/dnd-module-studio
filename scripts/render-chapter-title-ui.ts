import { readFileSync, writeFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import App from "../src/App";
import { starterProject } from "../src/model";

const css = readFileSync("src/styles.css", "utf8");
for (const [name, edited] of [["before", false], ["after", true]] as const) {
  const project = structuredClone(starterProject);
  if (edited) {
    project.chapters[0].title = "第一章：潮汐密室";
    project.chapters[0].english = "The Tidebound Vault";
  }
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => key === "dnd-module-studio-project-v1" ? JSON.stringify(project) : null },
  });
  writeFileSync(`outputs/ui-smoke/chapter-title-${name}.html`, `<!doctype html><meta charset="utf-8"><style>${css}</style>${renderToStaticMarkup(React.createElement(App))}`);
}
