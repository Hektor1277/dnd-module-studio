// Render the real App at its startup state to static HTML so the welcome screen
// can be reviewed in a browser with a known viewport. This is a fixture only: it
// writes an HTML file under `outputs/` and does not change the product.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import App from "../src/App";

const css = readFileSync("src/styles.css", "utf8");
// No stored project: this reproduces a first launch.
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
});

const html = renderToStaticMarkup(React.createElement(App));
mkdirSync("outputs/ui-smoke/welcome", { recursive: true });
writeFileSync(
  "outputs/ui-smoke/welcome/welcome.html",
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>welcome</title><style>${css}</style></head><body>${html}</body></html>`,
);
console.log("wrote outputs/ui-smoke/welcome/welcome.html");
