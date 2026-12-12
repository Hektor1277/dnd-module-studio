// Overlay the user's specified triangles against the current implementation's
// triangles so any difference is visible point by point.
//
// Spec triangles (red, filled): right-angle vertex on the rectangle corner, legs
// along the two edges, hypotenuse between the two edge points.
// Current implementation (blue outline, no fill): TikZ
//   (frame.north west) -- ++(0,-l) -- ++(l,0) -- cycle
// mapped into the same axes.
// Fixture only; writes under outputs/.
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const out = resolve("outputs/ui-smoke/corner-spec");
mkdirSync(out, { recursive: true });

const m = 560;
const n = 320;
const l = 70;
const PAD = 96;
const W = m + PAD * 2;
const H = n + PAD * 2;

// Canvas: origin bottom-left goes to (PAD, PAD+n); x right, y up.
const X = (x: number) => PAD + x;
const Y = (y: number) => PAD + (n - y);

type P = [number, number];

const spec: Array<[string, P[]]> = [
  ["left-top", [[0, n], [l, n], [0, n - l]]],
  ["left-bottom", [[0, 0], [l, 0], [0, l]]],
  ["right-top", [[m, n], [m - l, n], [m, n - l]]],
  ["right-bottom", [[m, 0], [m - l, 0], [m, l]]],
];

// TikZ `++(dx,dy)` inside tcolorbox: +y is up the page, which is +y here; +x is
// right. frame.north west is (0,n), frame.south west is (0,0), and so on.
const current: Array<[string, P[]]> = [
  ["left-top", [[0, n], [0, n - l], [l, n]]],
  ["left-bottom", [[0, 0], [0, l], [l, 0]]],
  ["right-top", [[m, n], [m, n - l], [m - l, n]]],
  ["right-bottom", [[m, 0], [m, l], [m - l, 0]]],
];

const specPolys = spec.map(([name, pts]) => {
  const d = pts.map(([x, y]) => `${X(x)},${Y(y)}`).join(" ");
  return `  <polygon points="${d}" fill="#e00" fill-opacity="0.55" stroke="#900" stroke-width="1.5"><title>spec ${name}</title></polygon>`;
}).join("\n");

const curPolys = current.map(([name, pts]) => {
  const d = pts.map(([x, y]) => `${X(x)},${Y(y)}`).join(" ");
  return `  <polygon points="${d}" fill="none" stroke="#06c" stroke-width="2.5" stroke-dasharray="6 4"><title>current ${name}</title></polygon>`;
}).join("\n");

const verts = spec.flatMap(([, pts]) => pts).map(([x, y]) =>
  `  <circle cx="${X(x)}" cy="${Y(y)}" r="4.5" fill="#fff" stroke="#111" stroke-width="2"/>`).join("\n");

writeFileSync(
  resolve(out, "overlay.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="100%" height="100%" fill="#fff"/>
  <rect x="${X(0)}" y="${Y(n)}" width="${m}" height="${n}" fill="none" stroke="#000" stroke-width="3"/>
${specPolys}
${curPolys}
${verts}
  <text x="${PAD - 20}" y="36" font-size="19" fill="#111">红实心 = 你的定义；蓝虚线 = 当前实现；白圈 = 你的三个顶点</text>
  <text x="${PAD - 20}" y="62" font-size="16" fill="#555">若红蓝完全重合，说明当前实现与你的定义一致</text>
</svg>`,
);
console.log(resolve(out, "overlay.svg"));
