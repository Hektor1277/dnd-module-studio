import { readFileSync, writeFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import App from "../src/App";
import { starterProject } from "../src/model";

const css = readFileSync("src/styles.css", "utf8");
const base = starterProject;

for (const [name, enabled] of [["before", false], ["after", true]] as const) {
  const project = structuredClone(base);
  project.settings.includeTableOfContents = enabled;
  project.settings.includeHeadingEntries = enabled;
  project.settings.headingNumbering = enabled;
  project.chapters[0].english = "Tide Beneath the Lighthouse";
  project.chapters[0].tocTitle = enabled ? "灯塔潮声" : undefined;
  const firstHeading = project.chapters[0].blocks.find((block) => block.type === "heading");
  if (firstHeading && firstHeading.type === "heading") firstHeading.english = enabled ? "Beneath the Lighthouse" : "";
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (key: string) => key === "dnd-module-studio-project-v1" ? JSON.stringify(project) : null },
  });
  const html = renderToStaticMarkup(React.createElement(App));
  writeFileSync(`outputs/ui-smoke/chapter-navigation-${name}.html`, `<!doctype html><meta charset="utf-8"><style>${css}</style>${html}`);
}
