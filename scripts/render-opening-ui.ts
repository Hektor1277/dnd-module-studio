import { readFileSync, writeFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import App from "../src/App";
import { starterProject } from "../src/model";
const css = readFileSync("src/styles.css", "utf8");
const dataUrl = `data:image/png;base64,${readFileSync("scripts/fixtures/image-grid.png").toString("base64")}`;
for (const [name, withOpening] of [["before", false], ["after", true]] as const) {
  const project = structuredClone(starterProject);
  project.assets = withOpening ? [{ id: "opening-art", name: "opening.png", mimeType: "image/png", dataUrl }] : [];
  project.chapters[0].openingImageAssetId = withOpening ? "opening-art" : undefined;
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => key === "dnd-module-studio-project-v1" ? JSON.stringify(project) : null } });
  writeFileSync(`outputs/ui-smoke/opening-preview-${name}.html`, `<!doctype html><meta charset="utf-8"><style>${css}</style>${renderToStaticMarkup(React.createElement(App))}`);
}
