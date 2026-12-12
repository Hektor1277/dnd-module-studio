#!/usr/bin/env node
/**
 * Measure the rendered paged-backend PDFs and write a comparison report.
 *
 * Uses the Xpdf/Poppler command-line tools that ship with this project's test
 * environment (pdfinfo, pdffonts, pdftotext, pdftoppm, pdfimages). Text layout
 * analysis is deliberately position-free: it relies on the reading order of
 * `pdftotext -layout` plus a band-based ink analysis of the rasterised pages,
 * so it works with both the Xpdf and Poppler variants of the tools.
 *
 * Writes:
 *   out/measurements.json  machine-readable
 *   out/measurements.md    markdown tables used by docs/PAGED-BACKEND-SPIKE.md
 *
 * Usage: node scripts/paged-backend-spike/measure.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SPIKE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(SPIKE, 'out');

const run = (cmd, args, opts = {})=>{
	const r = spawnSync(cmd, args, { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, ...opts });
	if (r.error) throw new Error(`${cmd} failed: ${r.error.message}`);
	if (r.status !== 0 && !opts.allowFail)
		throw new Error(`${cmd} exited ${r.status}: ${(r.stderr || '').toString().slice(0, 400)}`);
	return r;
};
const stdout = (cmd, args, opts) => run(cmd, args, opts).stdout.toString('utf8');
const hasTool = (cmd)=>!spawnSync(cmd, ['-v'], { encoding: 'utf8' }).error;

/* ---------------- PDF metadata / fonts ---------------- */
const pdfInfo = (file)=>{
	const text = stdout('pdfinfo', [file]);
	const get = (re)=> (text.match(re) || [])[1]?.trim();
	const size = text.match(/Page size:\s+([\d.]+) x ([\d.]+) pts(?:\s+\(([^)]+)\))?/);
	return {
		pages : Number(get(/^Pages:\s+(\d+)/m)),
		widthPt : size ? Number(size[1]) : null,
		heightPt: size ? Number(size[2]) : null,
		sizeName: size ? size[3] ?? null : null,
		fileSizeBytes: fs.statSync(file).size,
		producer: get(/^Producer:\s+(.+)$/m) ?? null,
		creator : get(/^Creator:\s+(.+)$/m) ?? null,
	};
};

const parseFonts = (file)=>{
	const lines = stdout('pdffonts', [file]).split(/\r?\n/);
	const rows = [];
	// e.g. "AAAAAA+NotoSansSC-Regular  CID TrueType  Identity-H  yes yes yes  4  0"
	const re = /^(\S+)\s+(.+?)\s+(\S+)\s+(yes|no)\s+(yes|no)\s+(yes|no)\s+(\d+)\s+(\d+)\s*$/;
	for (const line of lines) {
		const m = line.match(re);
		if (!m) continue;
		rows.push({
			name: m[1].replace(/^[A-Z]{6}\+/, ''),
			type: m[2], encoding: m[3], emb: m[4], sub: m[5], uni: m[6],
		});
	}
	const byType = {};
	for (const r of rows) byType[r.type] = (byType[r.type] ?? 0) + 1;
	return {
		objects : rows.length,
		byType,
		families: [...new Set(rows.map((r)=>r.name))],
		properVector: rows.filter((r)=>/^CID/.test(r.type)).length,
		type3: rows.filter((r)=>r.type === 'Type 3').length,
	};
};

const countImages = (file)=>stdout('pdfimages', ['-list', file]).split(/\r?\n/).filter((l)=>/^\s+\d/.test(l)).length;

/* ---------------- text ---------------- */
const pageTextLayout = (file, n)=>stdout('pdftotext', ['-layout', '-f', String(n), '-l', String(n), '-enc', 'UTF-8', file, '-']);
const countCjk = (text)=>(text.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) ?? []).length;

/* ---------------- raster analysis (P5 PGM) ---------------- */
const parsePgm = (buf)=>{
	let pos = 0;
	const token = ()=>{
		for (;;) {
			while (pos < buf.length && /\s/.test(String.fromCharCode(buf[pos]))) pos++;
			if (buf[pos] === 0x23) { while (pos < buf.length && buf[pos] !== 0x0A) pos++; continue; }
			const start = pos;
			while (pos < buf.length && !/\s/.test(String.fromCharCode(buf[pos]))) pos++;
			return buf.slice(start, pos).toString('ascii');
		}
	};
	if (token() !== 'P5') throw new Error('not a P5 PGM');
	const w = +token(), h = +token(), maxval = +token();
	pos++; // single whitespace after maxval
	return { width: w, height: h, maxval, pixels: buf.slice(pos, pos + w * h) };
};

/** Band-based layout analysis: columns, gutter crossings (full-width), blank gaps. */
const analyseRaster = (file, { dpi = 60, pageHeightMm = 297, marginLeftMm = 18, marginRightMm = 18, gutterMm = 8, bandMm = 2 } = {})=>{
	const prefix = path.join(OUT, '.raster-tmp');
	for (const f of fs.readdirSync(OUT)) if (f.startsWith('.raster-tmp')) fs.rmSync(path.join(OUT, f), { force: true });
	run('pdftoppm', ['-r', String(dpi), '-gray', file, prefix]);
	const files = fs.readdirSync(OUT).filter((f)=>f.startsWith('.raster-tmp') && f.endsWith('.pgm')).sort();
	const pages = files.map((f)=>{
		const { width, height, maxval, pixels } = parsePgm(fs.readFileSync(path.join(OUT, f)));
		const pxPerMmX = width / 210, pxPerMmY = height / pageHeightMm;
		const threshold = maxval * 0.78;
		const inkAt = (x, y)=>pixels[y * width + x] < threshold;

		const contentLeft = Math.round(marginLeftMm * pxPerMmX);
		const contentRight = Math.round(width - marginRightMm * pxPerMmX);
		const mid = width / 2;
		const gutterHalf = Math.round((gutterMm / 2) * pxPerMmX);
		const leftZone = [contentLeft, Math.round(mid - gutterHalf)];
		const rightZone = [Math.round(mid + gutterHalf), contentRight];
		const gutterZone = [Math.round(mid - gutterHalf), Math.round(mid + gutterHalf)];

		const countInk = (x0, x1, y0, y1)=>{
			let n = 0;
			for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (inkAt(x, y)) n++;
			return n;
		};

		// global ink + content bbox
		let ink = 0, x0 = width, y0 = height, x1 = -1, y1 = -1;
		for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (inkAt(x, y)) {
			ink++;
			if (x < x0) x0 = x; if (x > x1) x1 = x;
			if (y < y0) y0 = y; if (y > y1) y1 = y;
		}

		// band metrics
		const bandPx = Math.max(1, Math.round(bandMm * pxPerMmY));
		const bands = [];
		for (let by = 0; by + bandPx <= height; by += bandPx) {
			const l = countInk(leftZone[0], leftZone[1], by, by + bandPx);
			const r = countInk(rightZone[0], rightZone[1], by, by + bandPx);
			const g = countInk(gutterZone[0], gutterZone[1], by, by + bandPx);
			const area = (leftZone[1] - leftZone[0]) * bandPx;
			const gutterArea = (gutterZone[1] - gutterZone[0]) * bandPx;
			bands.push({
				yMm: +(by / pxPerMmY).toFixed(1),
				left: l / area, right: r / area, gutter: gutterArea ? g / gutterArea : 0,
			});
		}
		const occupied = bands.filter((b)=>b.left > 0.004 || b.right > 0.004 || b.gutter > 0.01);
		const blankBands = bands.filter((b)=>b.left <= 0.004 && b.right <= 0.004 && b.gutter <= 0.01);
		// longest consecutive blank run inside the content area (between first and last occupied band)
		let longestBlankMm = 0;
		if (occupied.length > 1) {
			const first = occupied[0], last = occupied[occupied.length - 1];
			let run = 0;
			for (const b of bands) {
				if (b.yMm < first.yMm || b.yMm > last.yMm) continue;
				if (b.left <= 0.004 && b.right <= 0.004 && b.gutter <= 0.01) { run += bandMm; longestBlankMm = Math.max(longestBlankMm, run); }
				else run = 0;
			}
		}
		const columnsUsed = {
			left : bands.filter((b)=>b.left > 0.004).length,
			right: bands.filter((b)=>b.right > 0.004).length,
			full : bands.filter((b)=>b.left > 0.004 && b.right > 0.004 && b.gutter > 0.02).length,
		};
		return {
			width, height,
			inkRatio: +(ink / (width * height) * 100).toFixed(2),
			contentBBoxMm: ink ? [x0, y0, x1, y1].map((v, i)=>+((i % 2 ? v / pxPerMmY : v / pxPerMmX)).toFixed(1)) : null,
			leftInkRatio: +(countInk(leftZone[0], leftZone[1], 0, height) / ((leftZone[1] - leftZone[0]) * height) * 100).toFixed(2),
			rightInkRatio: +(countInk(rightZone[0], rightZone[1], 0, height) / ((rightZone[1] - rightZone[0]) * height) * 100).toFixed(2),
			gutterInkRatio: +(countInk(gutterZone[0], gutterZone[1], 0, height) / ((gutterZone[1] - gutterZone[0]) * height) * 100).toFixed(2),
			blankMm: blankBands.length * bandMm,
			longestBlankGapMm: longestBlankMm,
			bandsWith: columnsUsed,
		};
	});
	for (const f of fs.readdirSync(OUT)) if (f.startsWith('.raster-tmp')) fs.rmSync(path.join(OUT, f), { force: true });
	return pages;
};

/* ---------------- feature probe ---------------- */
const analyseFeatureProbe = (file)=>{
	if (!fs.existsSync(file)) return null;
	const info = pdfInfo(file);
	const pages = [];
	for (let n = 1; n <= info.pages; n++) {
		const text = pageTextLayout(file, n);
		const lines = text.split(/\r?\n/).map((l)=>l.trim()).filter(Boolean);
		pages.push({ text, lines });
	}
	const headerOf = (p)=>p.lines[0] ?? '';
	const footerOf = (p)=>p.lines[p.lines.length - 1] ?? '';
	const runningHeader = {
		page1 : headerOf(pages[0]),
		page2 : headerOf(pages[1]),
		page3 : headerOf(pages[2]),
	};
	const locate = (needle)=>{
		for (let i = 0; i < pages.length; i++) {
			const idx = pages[i].lines.findIndex((l)=>l.includes(needle));
			if (idx >= 0) return { page: i + 1, lineIndex: idx, ratio: +(idx / Math.max(1, pages[i].lines.length - 1)).toFixed(2) };
		}
		return null;
	};
	const footnote = (num)=>{
		const call = locate(`中文注脚${num}`);
		const body = locate(`注脚${num}：`);
		let placement = null;
		if (body && call) {
			if (body.page > call.page) placement = 'next-page';
			else if (body.page === call.page && body.ratio > 0.8) placement = 'page-bottom';
			else placement = 'inline-body';
		}
		return { call, body, placement };
	};
	return {
		pages: info.pages,
		marginBoxes: {
			topLeft : headerOf(pages[0]).includes('TL'),
			topCenterFirstPage: headerOf(pages[0]).includes('TC-FIRST'),
			topCenterOthers: headerOf(pages[1]).includes('TC'),
			bottomLeft: footerOf(pages[0]).includes('BL'),
			bottomRight: footerOf(pages[0]).includes('BR'),
			pageCounter: /P1\/3/.test(footerOf(pages[0])) && /P3\/3/.test(footerOf(pages[2])),
			footers: [1, 2, 3].map((n)=>footerOf(pages[n - 1])),
		},
		runningHeader: {
			...runningHeader,
			supported: ['第一章', '第二章', '第三章'].every((ch, i)=>headerOf(pages[i]).includes(ch.slice(0, 3))),
		},
		footnotes: {
			footnote1: footnote('一'),
			footnote2: footnote('二'),
		},
	};
};

/* ---------------- main document ---------------- */
const analyseMainDoc = (file)=>{
	if (!fs.existsSync(file)) return null;
	const info = pdfInfo(file);
	const perPageText = [];
	for (let n = 1; n <= info.pages; n++) {
		const text = pageTextLayout(file, n);
		perPageText.push({
			page: n,
			chapter1: text.includes('雾港的低语'),
			chapter2: text.includes('第二章'),
			fullWidthTable: text.includes('全宽表格'),
			fullWidthPlate: text.includes('全宽图版'),
			cjkChars: countCjk(text),
			chars: text.length,
		});
	}
	const raster = analyseRaster(file);
	return {
		...info,
		fonts: parseFonts(file),
		images: countImages(file),
		perPage: perPageText,
		raster: raster.map((r, i)=>({ page: i + 1, ...r })),
	};
};

const analyseFontProbe = (file)=>fs.existsSync(file) ? { ...pdfInfo(file), fonts: parseFonts(file) } : null;

/* ---------------- markdown ---------------- */
const mark = (v)=>v ? '✅' : '❌';
const num = (v)=>v === null || v === undefined ? '—' : String(v);

const main = ()=>{
	for (const tool of ['pdfinfo', 'pdffonts', 'pdftotext', 'pdftoppm', 'pdfimages'])
		if (!hasTool(tool)) {
			console.error(`missing tool: ${tool} (poppler/xpdf command line tools must be on PATH)`);
			process.exit(1);
		}
	const files = {
		chromium : path.join(OUT, 'chromium.pdf'),
		weasyprint: path.join(OUT, 'weasyprint.pdf'),
		typst    : path.join(OUT, 'typst.pdf'),
	};
	const results = { generatedAt: new Date().toISOString(), host: { node: process.version, platform: process.platform }, backends: {} };
	for (const [name, file] of Object.entries(files)) results.backends[name] = analyseMainDoc(file);
	results.probes = {
		features: {
			chromium : analyseFeatureProbe(path.join(OUT, 'probe-features-chromium.pdf')),
			weasyprint: analyseFeatureProbe(path.join(OUT, 'probe-features-weasyprint.pdf')),
		},
		fontEmbedding: {
			chromium : analyseFontProbe(path.join(OUT, 'probe-font-chromium.pdf')),
			weasyprint: analyseFontProbe(path.join(OUT, 'probe-font-weasyprint.pdf')),
		},
	};
	fs.writeFileSync(path.join(OUT, 'measurements.json'), JSON.stringify(results, null, 2), 'utf8');

	const md = [];
	const backendNames = ['chromium', 'weasyprint', 'typst'];
	const title = { chromium: 'Chromium print-to-PDF', weasyprint: 'WeasyPrint 70', typst: 'Typst 0.15' };
	md.push('# Paged backend measurements', '');
	md.push(`Generated: ${results.generatedAt} · Node ${process.version} · ${process.platform}`, '');
	md.push('## 1. Main fixture overview (fixture/document.html)', '');
	md.push(`| metric | ${backendNames.map((n)=>title[n]).join(' | ')} |`);
	md.push(`|---|${backendNames.map(()=>'---').join('|')}|`);
	const metrics = [
		['pages', (b)=>num(b?.pages)],
		['page size', (b)=>b ? `${b.widthPt} × ${b.heightPt} pt (${b.sizeName ?? '?'})` : '—'],
		['file size', (b)=>b ? `${(b.fileSizeBytes / 1024).toFixed(0)} kB` : '—'],
		['producer', (b)=>b?.producer ?? '—'],
		['font objects', (b)=>num(b?.fonts.objects)],
		['font types', (b)=>b ? Object.entries(b.fonts.byType).map(([k, v])=>`${k}×${v}`).join(', ') : '—'],
		['CID vector fonts', (b)=>num(b?.fonts.properVector)],
		['Type 3 fonts', (b)=>num(b?.fonts.type3)],
		['embedded images', (b)=>num(b?.images)],
	];
	for (const [label, fn] of metrics) md.push(`| ${label} | ${backendNames.map((n)=>fn(results.backends[n])).join(' | ')} |`);
	md.push('', '## 2. Per-page raster / column analysis (main fixture)', '');
	md.push('| page | engine | ink % | L col ink % | R col ink % | gutter ink % | longest blank gap (mm) | notes |');
	md.push('|---|---|---|---|---|---|---|---|');
	const maxPages = Math.max(...backendNames.map((n)=>results.backends[n]?.raster?.length ?? 0));
	for (let i = 0; i < maxPages; i++) {
		for (const n of backendNames) {
			const r = results.backends[n]?.raster?.[i];
			if (!r) continue;
			const notes = [];
			if (r.inkRatio < 1.5) notes.push('near-blank page');
			if (r.longestBlankGapMm >= 40) notes.push('large vertical gap');
			if (r.bandsWith.full > 3) notes.push('full-width band');
			md.push(`| ${i + 1} | ${title[n]} | ${r.inkRatio} | ${r.leftInkRatio} | ${r.rightInkRatio} | ${r.gutterInkRatio} | ${r.longestBlankGapMm} | ${notes.join('; ') || ''} |`);
		}
	}
	md.push('', '## 3. Feature probe (probe/features.html)', '');
	md.push('| feature | Chromium | WeasyPrint |');
	md.push('|---|---|---|');
	const f = results.probes.features;
	const rows = [
		['@page margin boxes (top-left / bottom-left / bottom-right)', (p)=>`${mark(p?.marginBoxes.topLeft)} / ${mark(p?.marginBoxes.bottomLeft)} / ${mark(p?.marginBoxes.bottomRight)}`],
		['@page :first override', (p)=>mark(p?.marginBoxes.topCenterFirstPage)],
		['counter(page) / counter(pages) in footer', (p)=>mark(p?.marginBoxes.pageCounter)],
		['string-set running header', (p)=>p ? `${mark(p.runningHeader.supported)} ("${p.runningHeader.page2}")` : '—'],
		['float: footnote (中文注脚)', (p)=>p ? `${mark(p.footnotes.footnote1.placement === 'page-bottom')} call p${p.footnotes.footnote1.call?.page} → text p${p.footnotes.footnote1.body?.page} (${p.footnotes.footnote1.placement})` : '—'],
	];
	for (const [label, fn] of rows) md.push(`| ${label} | ${fn(f?.chromium)} | ${fn(f?.weasyprint)} |`);
	md.push('', '### Raw header / footer extraction', '');
	for (const n of ['chromium', 'weasyprint']) {
		const p = f?.[n];
		if (!p) continue;
		md.push(`- **${title[n]}**`);
		md.push(`  - page 1 header line: \`${p.runningHeader.page1}\``);
		md.push(`  - page 2 header line: \`${p.runningHeader.page2}\``);
		md.push(`  - footers: ${p.marginBoxes.footers.map((x)=>`\`${x}\``).join(', ')}`);
	}
	md.push('', '## 4. Font embedding probe (probe/font-embedding.html)', '');
	md.push('| engine | embedded font objects |');
	md.push('|---|---|');
	for (const n of ['chromium', 'weasyprint']) {
		const p = results.probes.fontEmbedding[n];
		md.push(`| ${title[n]} | ${p ? Object.entries(p.fonts.byType).map(([t, c])=>`${t}×${c}`).join(', ') + ` — families: ${p.fonts.families.join(', ')}` : '—'} |`);
	}
	fs.writeFileSync(path.join(OUT, 'measurements.md'), md.join('\n') + '\n', 'utf8');
	console.log('wrote out/measurements.json + out/measurements.md\n');
	console.log(md.join('\n'));
};

main();
