import { readFileSync, writeFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import App from "../src/App";
const css = readFileSync("src/styles.css", "utf8");
for (const mode of ["column", "single-page"]) {
 const project = readFileSync(`build/column-settings/${mode}/project.json`, "utf8");
 Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => key === "dnd-module-studio-project-v1" ? project : null } });
 const html = renderToStaticMarkup(React.createElement(App));
 for (const phase of ["before", "after"]) {
 const override = phase === "before" ? ".paper-columns {column-count:2!important}.paper-stat {column-span:all}" : "";
 writeFileSync(`outputs/ui-smoke/settings-${mode}-${phase}.html`, `<!doctype html><meta charset="utf-8"><style>${css}\n${override}</style>${html}`);
 }
}
