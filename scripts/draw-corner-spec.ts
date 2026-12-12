// Draw the rectangle and the four triangle corners exactly as specified, with the
// rectangle in black and the triangles in red on top.
//
// Coordinate system: origin at the rectangle's BOTTOM-LEFT, x right, y up.
//   Top-left     (0,n)   (l,n)   (0,n-l)
//   Bottom-left  (0,0)   (l,0)   (0,l)
//   Top-right    (m,n)   (m-l,n) (m,n-l)
//   Bottom-right (m,0)   (m-l,0) (m,l)
// Canvas y grows downward, so y_canvas = MARGIN + (n - y).
// Fixture only; writes under outputs/.
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const out = resolve("outputs/ui-smoke/corner-spec");
mkdirSync(out, { recursive: true });

const m = 560;   // rectangle width  (px in the drawing)
const n = 320;   // rectangle height
const l = 70;    // triangle leg length
const PAD = 90;

const W = m + PAD * 2;
const H = n + PAD * 2;
const X = (x: number) => PAD + x;
const Y = (y: number) => PAD + (n - y);   // flip to canvas space

const corners: Array<[string, Array<[number, number]>]> = [
  ["左上角 top-left", [[0, n], [l, n], [0, n - l]]],
  ["左下角 bottom-left", [[0, 0], [l, 0], [0, l]]],
  ["右上角 top-right", [[m, n], [m - l, n], [m, n - l]]],
  ["右下角 bottom-right", [[m, 0], [m - l, 0], [m, l]]],
];

const polys = corners.map(([name, pts]) => {
  const d = pts.map(([x, y]) => `${X(x)},${Y(y)}`).join(" ");
  return `  <polygon points="${d}" fill="#e00" stroke="#900" stroke-width="1.5"><title>${name}</title></polygon>`;
}).join("\n");

// The specified hypotenuse endpoints, marked so they are unmistakable.
const hyphens = corners.flatMap(([, pts]) => pts.slice(1)).map(([x, y]) =>
  `  <circle cx="${X(x)}" cy="${Y(y)}" r="4" fill="none" stroke="#06c" stroke-width="2"/>`).join("\n");

// Edge labels 1..4 clockwise from the top edge.
const labels = `
  <text x="${X(m / 2)}" y="${Y(n) - 18}" font-size="18" fill="#06c" text-anchor="middle">边1 顶边</text>
  <text x="${X(m) + 26}" y="${Y(n / 2) + 6}" font-size="18" fill="#06c">边2 右边</text>
  <text x="${X(m / 2)}" y="${Y(0) + 34}" font-size="18" fill="#06c" text-anchor="middle">边3 底边</text>
  <text x="${X(0) - 80}" y="${Y(n / 2) + 6}" font-size="18" fill="#06c">边4 左边</text>`;

writeFileSync(
  resolve(out, "spec.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="100%" height="100%" fill="#fff"/>
  <rect x="${X(0)}" y="${Y(n)}" width="${m}" height="${n}" fill="none" stroke="#000" stroke-width="3"/>
${polys}
${hyphens}
${labels}
  <text x="${PAD}" y="34" font-size="19" fill="#111">按你的顶点定义绘制：矩形黑，三角形红（在上层）。l=${l}，m=${m}，n=${n}</text>
  <text x="${PAD}" y="${H - 26}" font-size="16" fill="#555">蓝圈 = 长边（斜边）的两个端点，均落在矩形边上</text>
</svg>`,
);
console.log(resolve(out, "spec.svg"));
