#!/usr/bin/env node
/**
 * Render the paged-backend spike fixtures with every available backend.
 *
 *   Chromium print-to-PDF  (system Chrome / Edge; CSS Paged Media)
 *   WeasyPrint 70          (native CLI if installed; otherwise Docker image)
 *   Typst                  (optional, single binary in tools/)
 *
 * No npm dependencies: Node 18+, Poppler for measurement (see measure.mjs).
 *
 * Usage:
 *   node scripts/paged-backend-spike/render.mjs
 *   node scripts/paged-backend-spike/render.mjs --backend=chromium
 *   node scripts/paged-backend-spike/render.mjs --rebuild-weasyprint
 *
 * Output: scripts/paged-backend-spike/out/*.pdf, *.png, render-log.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SPIKE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(SPIKE, 'out');
const args = new Map(process.argv.slice(2).map((a)=>{
	const m = a.match(/^--([^=]+)(?:=(.*))?$/);
	return m ? [m[1], m[2] ?? 'true'] : [a, 'true'];
}));
const want = (name)=>args.get('backend') ? args.get('backend').split(',').includes(name) : true;
const DPI = Number(args.get('dpi') ?? 110);

fs.mkdirSync(OUT, { recursive: true });

const log = [];
const record = (backend, step, cmd, result, ms)=>{
	log.push({ backend, step, cmd, status: result.status, ms });
	if (result.status !== 0) {
		console.error(`[${backend}] ${step} FAILED (exit ${result.status})`);
		console.error((result.stderr || '').toString().slice(0, 1500));
	} else {
		console.log(`[${backend}] ${step} → ${ms} ms`);
	}
	return result.status === 0;
};
const run = (cmd, argv, opts = {})=>{
	const started = Date.now();
	const r = spawnSync(cmd, argv, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
	return { result: r, ms: Date.now() - started };
};
const fileUrl = (p)=>pathToFileURL(path.resolve(p)).href;

/* ---------------- tool discovery ---------------- */
const firstExisting = (candidates)=>candidates.find((p)=>p && fs.existsSync(p));

const findChrome = ()=>{
	const candidates = [
		process.env.CHROME_PATH,
		'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
		'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
		'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
		'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
		'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
		'/usr/bin/google-chrome',
		'/usr/bin/chromium',
		'/usr/bin/chromium-browser',
	];
	const found = firstExisting(candidates);
	if (found) return found;
	for (const cmd of ['google-chrome', 'chromium', 'chromium-browser']) {
		const probe = spawnSync(cmd, ['--version'], { encoding: 'utf8' });
		if (!probe.error && probe.status === 0) return cmd;
	}
	return null;
};

const dockerAvailable = ()=>{
	const r = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8' });
	return !r.error && r.status === 0;
};

const findWeasyprint = ()=>{
	if (process.env.WEASYPRINT_CMD) {
		const [cmd, ...argv] = process.env.WEASYPRINT_CMD.split(' ');
		return { kind: 'cli', cmd, argv, label: process.env.WEASYPRINT_CMD };
	}
	for (const [cmd, argv] of [['weasyprint', []], ['python3', ['-m', 'weasyprint']], ['python', ['-m', 'weasyprint']]]) {
		const probe = spawnSync(cmd, [...argv, '--version'], { encoding: 'utf8' });
		if (!probe.error && probe.status === 0) return { kind: 'cli', cmd, argv, label: `${cmd} ${argv.join(' ')}`.trim() };
	}
	const image = args.get('weasyprint-image') ?? 'paged-spike-weasyprint';
	if (dockerAvailable()) {
		const inspect = spawnSync('docker', ['image', 'inspect', image], { encoding: 'utf8' });
		if (inspect.status === 0) return { kind: 'docker', image, label: `docker ${image}` };
		if (args.get('rebuild-weasyprint')) {
			const build = spawnSync('docker', ['build', '-t', image, path.join(SPIKE, 'docker')], { encoding: 'utf8', stdio: 'inherit' });
			if (build.status === 0) return { kind: 'docker', image, label: `docker ${image}` };
		}
		return { kind: 'docker-missing', image, label: `docker ${image} (image missing)` };
	}
	return null;
};

const findTypst = ()=>{
	if (process.env.TYPST_PATH) return process.env.TYPST_PATH;
	const toolsDir = path.join(SPIKE, 'tools');
	if (fs.existsSync(toolsDir)) {
		for (const d of fs.readdirSync(toolsDir)) {
			for (const exe of ['typst.exe', 'typst']) {
				const p = path.join(toolsDir, d, exe);
				if (fs.existsSync(p)) return p;
			}
		}
	}
	const probe = spawnSync('typst', ['--version'], { encoding: 'utf8' });
	if (!probe.error && probe.status === 0) return 'typst';
	return null;
};

/* ---------------- renders ---------------- */
const chromePdf = (chrome, html, pdf, { browserHeaderFooter = false, extra = [] } = {})=>{
	const argv = [
		'--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
		'--virtual-time-budget=15000',
		`--user-data-dir=${path.join(OUT, '.chrome-profile')}`,
		...(browserHeaderFooter ? [] : ['--no-pdf-header-footer']),
		`--print-to-pdf=${path.resolve(pdf)}`,
		...extra,
		fileUrl(html),
	];
	const { result, ms } = run(chrome, argv);
	return record('chromium', path.basename(pdf), `chrome ${argv.join(' ')}`, result, ms);
};

const chromeScreenshot = (chrome, html, png, width = 1400, height = 1120)=>{
	const argv = [
		'--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
		'--hide-scrollbars', `--window-size=${width},${height}`,
		`--user-data-dir=${path.join(OUT, '.chrome-profile')}`,
		`--screenshot=${path.resolve(png)}`,
		fileUrl(html),
	];
	const { result, ms } = run(chrome, argv);
	return record('chromium', path.basename(png), `chrome ${argv.join(' ')}`, result, ms);
};

const weasyprintPdf = (wp, html, pdf)=>{
	const relHtml = path.relative(SPIKE, html).split(path.sep).join('/');
	const relPdf = path.relative(SPIKE, pdf).split(path.sep).join('/');
	if (wp.kind === 'cli') {
		const { result, ms } = run(wp.cmd, [...wp.argv, relHtml, relPdf], { cwd: SPIKE });
		return record('weasyprint', path.basename(pdf), `${wp.label} ${relHtml} ${relPdf}`, result, ms);
	}
	const argv = ['run', '--rm', '-v', `${SPIKE}:/work`, '-w', '/work', wp.image, relHtml, relPdf];
	const { result, ms } = run('docker', argv);
	return record('weasyprint', path.basename(pdf), `docker ${argv.join(' ')}`, result, ms);
};

const typstPdf = (typst, src, pdf)=>{
	const argv = ['compile', '--root', SPIKE, '--font-path', path.join(SPIKE, 'fixture/fonts'), src, pdf];
	const { result, ms } = run(typst, argv);
	return record('typst', path.basename(pdf), `typst ${argv.join(' ')}`, result, ms);
};

const rasterize = (pdf, dpi = DPI)=>{
	const base = path.basename(pdf, '.pdf');
	for (const f of fs.readdirSync(OUT)) if (f.startsWith(`${base}-`) && f.endsWith('.png')) fs.rmSync(path.join(OUT, f), { force: true });
	const { result, ms } = run('pdftoppm', ['-r', String(dpi), '-png', pdf, path.join(OUT, base)]);
	localLog(record('poppler', `raster ${base}`, `pdftoppm -r ${dpi}`, result, ms));
};
const localLog = (v)=>v;

/* ---------------- orchestration ---------------- */
const main = ()=>{
	const chrome = findChrome();
	const weasy = findWeasyprint();
	const typst = findTypst();
	console.log('backends:', {
		chromium : chrome ?? 'not found',
		weasyprint: weasy?.label ?? 'not found',
		typst    : typst ?? 'not found',
	});

	// The CJK fonts are downloaded/converted, not committed (see README "前置条件").
	const fontDir = path.join(SPIKE, 'fixture/fonts');
	const requiredFonts = ['NotoSansSC-Regular.ttf', 'NotoSansSC-Bold.ttf', 'NotoSansSC-Regular.otf'];
	const missingFonts = requiredFonts.filter((f)=>!fs.existsSync(path.join(fontDir, f)));
	if (missingFonts.length) {
		console.warn(`\n[fonts] missing in fixture/fonts: ${missingFonts.join(', ')}`);
		console.warn('[fonts] rendering will fall back to system fonts and the measured layout may differ.');
		console.warn('[fonts] fetch/convert them first — see README.md "前置条件".\n');
	}

	const doc = path.join(SPIKE, 'fixture/document.html');
	const chromePdfs = [];

	if (want('chromium')) {
		if (!chrome) console.warn('Chromium not found — skip. Set CHROME_PATH to override.');
		else {
			if (chromePdf(chrome, doc, path.join(OUT, 'chromium.pdf'))) chromePdfs.push(path.join(OUT, 'chromium.pdf'));
			chromePdf(chrome, doc, path.join(OUT, 'chromium-browser-header.pdf'), { browserHeaderFooter: true });
			chromeScreenshot(chrome, doc, path.join(OUT, 'preview-chromium.png'));
			chromePdf(chrome, path.join(SPIKE, 'probe/features.html'), path.join(OUT, 'probe-features-chromium.pdf'));
			chromePdf(chrome, path.join(SPIKE, 'probe/font-embedding.html'), path.join(OUT, 'probe-font-chromium.pdf'));
		}
	}

	const weasyPdfs = [];
	if (want('weasyprint')) {
		if (!weasy || weasy.kind === 'docker-missing') {
			console.warn('WeasyPrint not runnable — skip. Run with --rebuild-weasyprint or set WEASYPRINT_CMD.');
		} else {
			if (weasyprintPdf(weasy, doc, path.join(OUT, 'weasyprint.pdf'))) weasyPdfs.push(path.join(OUT, 'weasyprint.pdf'));
			weasyprintPdf(weasy, path.join(SPIKE, 'probe/features.html'), path.join(OUT, 'probe-features-weasyprint.pdf'));
			weasyprintPdf(weasy, path.join(SPIKE, 'probe/font-embedding.html'), path.join(OUT, 'probe-font-weasyprint.pdf'));
		}
	}

	const typstPdfs = [];
	if (want('typst')) {
		const typSrc = path.join(SPIKE, 'fixture/typst/document.typ');
		if (!typst) console.warn('Typst not found — skip (put binary in tools/ or set TYPST_PATH).');
		else if (!fs.existsSync(typSrc)) console.warn('fixture/typst/document.typ missing — skip.');
		else if (typstPdf(typst, typSrc, path.join(OUT, 'typst.pdf'))) typstPdfs.push(path.join(OUT, 'typst.pdf'));
	}

	for (const pdf of [...chromePdfs, ...weasyPdfs, ...typstPdfs]) rasterize(pdf);

	const summary = {
		generatedAt: new Date().toISOString(),
		tools: { chrome, weasyprint: weasy?.label ?? null, typst },
		renderLog: log,
		pdfs: fs.readdirSync(OUT).filter((f)=>f.endsWith('.pdf')),
	};
	fs.writeFileSync(path.join(OUT, 'render-log.json'), JSON.stringify(summary, null, 2), 'utf8');
	console.log(`\nwrote out/render-log.json (${log.length} steps)`);

	if (!args.get('no-measure') && fs.existsSync(path.join(SPIKE, 'measure.mjs')))
		run(process.execPath, [path.join(SPIKE, 'measure.mjs')], { stdio: 'inherit' });
};

main();
