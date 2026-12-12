// Render the editor surface (starter project loaded) to static HTML so the menu
// bar and toolbar can be reviewed. Fixture only; writes an HTML file under
// `outputs/`.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import App from "../src/App";
import { starterProject } from "../src/model";

const css = readFileSync("src/styles.css", "utf8");
// A stored project plus the "welcome dismissed" path: the fixture renders the
// editor by feeding a project through localStorage and opening the welcome
// screen's resume action is not possible in static markup, so this renders the
// startup screen with a stored document to confirm the resume entry appears.
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    getItem: (key: string) => (key === "dnd-module-studio-project-v1" ? JSON.stringify(starterProject) : null),
    setItem: () => {},
    removeItem: () => {},
  },
});

const html = renderToStaticMarkup(React.createElement(App));
mkdirSync("outputs/ui-smoke/welcome", { recursive: true });
writeFileSync(
  "outputs/ui-smoke/welcome/welcome-with-recent.html",
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>welcome-with-recent</title><style>${css}</style></head><body>${html}</body></html>`,
);
console.log("wrote outputs/ui-smoke/welcome/welcome-with-recent.html");
