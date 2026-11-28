import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { chromium, type Page } from "playwright-core";
import { editcheck } from "./editcheck.ts";
import { doctor, launch, stop, sync } from "./lifecycle.ts";
import type {
	Band,
	Box,
	JoinKind,
	JoinSite,
	Measured,
	Rgba,
} from "./page.d.ts";
import { checkPairs } from "./pairs.ts";
import {
	conceal,
	connect,
	everywhere,
	fail,
	hex,
	installFind,
	installPaint,
	isPanel,
	type Layout,
	leaf,
	leave,
	live,
	mobileOnly,
	oklchL,
	openPanel,
	type Panel,
	type Prepare,
	panels,
	parseScheme,
	placed,
	placeFor,
	prepare,
	reading,
	requireLive,
	restoreVault,
	runOption,
	screenFor,
	scroller,
	settingsPage,
	vaultFiles,
	verifyRoot,
	type Where,
} from "./run.ts";
import { seqcheck } from "./seqcheck.ts";

function checkShotOptions<
	T extends { view: string; scroll: string; open: string },
>(v: T): asserts v is T & { open: Panel } {
	if (!["reading", "live", "source"].includes(v.view))
		fail(`unknown --view ${v.view} (reading|live|source)`);
	if (!isPanel(v.open))
		fail(`unknown --open ${v.open} (${Object.keys(panels).join("|")})`);
	if (!/^\d+$/.test(v.scroll)) fail(`bad --scroll ${v.scroll} (pixels)`);
}

async function shot(args: string[]): Promise<void> {
	const { values } = parseArgs({
		args,
		options: {
			run: runOption,
			note: { type: "string" },
			view: { type: "string", default: "reading" },
			scheme: { type: "string", default: "light" },
			size: { type: "string" },
			scroll: { type: "string", default: "0" },
			open: { type: "string", default: "none" },
			mobile: { type: "boolean", default: false },
			"hide-right": { type: "boolean", default: false },
			out: { type: "string" },
		},
	});
	const scheme = parseScheme(values.scheme);
	const state = requireLive(values.run);
	checkShotOptions(values);
	const { width, height } = screenFor(values.mobile, values.size);
	const { browser, page } = await connect(state);
	const result = await prepare(page, {
		width,
		height,
		mobile: values.mobile,
		note: values.note ?? null,
		view: values.view,
		scheme,
		open: "none",
		hideRight: values["hide-right"],
	});
	if ("error" in result) {
		await browser.close();
		fail(String(result.error));
	}
	await page.evaluate(() => {
		window.__wgScrollSettled = 0;
	});
	await page
		.waitForFunction(
			({ target, selector }) => {
				const scroller = document.querySelector(
					`.workspace-leaf.mod-active ${selector}`,
				) as HTMLElement | null;
				if (!scroller) return false;
				const w = window;
				if (Math.abs(scroller.scrollTop - target) >= 2) {
					scroller.scrollTop = target;
					w.__wgScrollSettled = 0;
					return false;
				}
				w.__wgScrollSettled += 1;
				return w.__wgScrollSettled >= 3;
			},
			{
				target: Number(values.scroll),
				selector:
					values.view === "reading"
						? scroller.reading
						: `.markdown-source-view ${scroller.live}`,
			},
			{ timeout: 10000, polling: 250 },
		)
		.catch(() =>
			console.error(
				`warning: could not scroll to ${values.scroll}; the note may be shorter`,
			),
		);
	await page.mouse.move(-10, -10);
	await openPanel(page, values.open);
	await page.evaluate(() => document.fonts.ready);
	await page.waitForTimeout(700);
	const name =
		values.out ??
		join(
			state.runDir,
			"shots",
			`${result.note.replace(/\.md$/, "").replace(/[^\p{L}\p{N}]+/gu, "-")}-${values.view}-${scheme}${values.mobile ? "-mobile" : ""}${values.open === "none" ? "" : `-${values.open}`}-${values.scroll}.png`,
		);
	const clearSearch = (target: Page) =>
		target.evaluate(() => {
			for (const input of document.querySelectorAll<HTMLInputElement>(
				".vertical-tab-header input[type=search], .modal.mod-settings input[type=search]",
			)) {
				input.value = "";
				input.dispatchEvent(new Event("input", { bubbles: true }));
				input.blur();
			}
		});
	const settings =
		values.open === "settings" ? await settingsPage(browser, page) : null;
	if (values.open === "settings" && !settings) {
		await browser.close();
		fail("settings window did not open");
	}
	if (settings && settings !== page) {
		if (state.hidden) await conceal(page);
		await settings.setViewportSize({ width, height });
		await clearSearch(settings);
		await settings.waitForTimeout(700);
		await clearSearch(settings);
		await settings.screenshot({ path: name });
		await settings.close();
	} else {
		if (settings) {
			await clearSearch(page);
			await page.waitForTimeout(300);
		}
		await page.screenshot({ path: name });
		await page.keyboard.press("Escape");
	}
	const thrown = await leave(state, browser, page);
	console.log(`SHOT ${name}`);
	if (thrown.length > 0) process.exit(1);
}

const inNote = (selector: string): Where => ({
	reading: `${reading} ${selector}`,
	live: `${live} ${selector}`,
});

type Part = {
	id: string;
	note: string;
	root: Where;
	on?: Layout[];
	last?: boolean;
	pad: [number, number, number, number];
	rightEdge?: number;
	maxHeight?: number;
	measure: Record<string, string>;
};

const parts: Part[] = [
	{
		id: "sidebar-tabs",
		note: "lab-note-ko",
		root: ".mod-left-split .workspace-tab-header-container",
		pad: [0, 0, 8, 0],
		measure: {
			tabs: ".workspace-tab-header-container-inner",
			active: ".workspace-tab-header.is-active",
		},
	},
	{
		id: "nav-header",
		note: "lab-note-ko",
		root: ".mod-left-split .nav-header",
		pad: [4, 24, 12, 24],
		measure: { buttons: ".nav-buttons-container" },
	},
	{
		id: "nav-active",
		note: "lab-note-ko",
		root: ".nav-files-container .nav-file-title.is-active",
		pad: [6, 8, 6, 40],
		measure: { label: ".nav-file-title-content" },
	},
	{
		id: "folder-row",
		note: "lab-note-ko",
		root: '.nav-files-container .nav-folder-title[data-path="protocols"]',
		pad: [6, 8, 6, 40],
		measure: {
			icon: ".collapse-icon",
			label: ".nav-folder-title-content",
		},
	},
	{
		id: "split-edge",
		note: "lab-note-ko",
		root: ".workspace-split.mod-left-split",
		pad: [0, 24, 0, 0],
		rightEdge: 72,
		maxHeight: 160,
		measure: {
			handle: ":scope > .workspace-leaf-resize-handle",
			tabs: ":scope > .workspace-tabs",
		},
	},
	{
		id: "ribbon",
		note: "lab-note-ko",
		root: ".workspace-ribbon.mod-primary",
		pad: [0, 8, 0, 0],
		maxHeight: 280,
		measure: {
			first: ".side-dock-ribbon-action",
			icon: ".side-dock-ribbon-action svg",
		},
	},
	{
		id: "view-header",
		note: "lab-note-ko",
		root: `.mod-root ${leaf} .view-header`,
		pad: [0, 0, 0, 0],
		measure: {
			back: ".view-header-nav-buttons .clickable-icon",
			title: ".view-header-title-container",
			actions: ".view-actions",
		},
	},
	{
		id: "vault-bar",
		note: "lab-note-ko",
		root: ".workspace-sidedock-vault-profile",
		pad: [8, 24, 4, 8],
		measure: {
			switcher: ".workspace-drawer-vault-switcher",
			actions: ".workspace-drawer-vault-actions",
		},
	},
	{
		id: "doc-tab",
		note: "lab-note-ko",
		root: ".mod-root .workspace-tab-header.is-active",
		pad: [4, 12, 4, 12],
		measure: { title: ".workspace-tab-header-inner-title" },
	},
	{
		id: "title-rule",
		note: "lab-note-ko",
		root: inNote(".inline-title"),
		on: everywhere,
		pad: [8, 24, 28, 8],
		measure: {},
	},
	{
		id: "properties",
		note: "elements-ko",
		root: inNote(".metadata-properties"),
		on: everywhere,
		pad: [8, 8, 8, 8],
		measure: {
			key: ".metadata-property-key",
			icon: ".metadata-property-icon",
			tagPill:
				'.metadata-property[data-property-key="tags"] .multi-select-pill',
			aliasPill:
				'.metadata-property[data-property-key="aliases"] .multi-select-pill',
		},
	},
	{
		id: "tasks",
		note: "elements-ko",
		root: { reading: `${reading} ul.contains-task-list` },
		on: everywhere,
		last: true,
		pad: [6, 8, 6, 40],
		measure: {
			item: "li:nth-child(1)",
			box: "li:nth-child(1) .task-list-item-checkbox",
			doneBox: "li.is-checked .task-list-item-checkbox",
		},
	},
	{
		id: "task-line",
		note: "elements-ko",
		root: { live: `${live} .HyperMD-task-line` },
		on: everywhere,
		pad: [6, 8, 60, 40],
		measure: {
			label: ".task-list-label",
			box: ".task-list-item-checkbox",
		},
	},
	{
		id: "heading",
		note: "lab-note-ko",
		root: { reading: `${reading} h2`, live: `${live} .HyperMD-header-2` },
		on: everywhere,
		pad: [8, 8, 8, 32],
		measure: {},
	},
	{
		id: "code-top",
		note: "lab-note-ko",
		root: {
			reading: `${reading} .el-pre:not(.mod-frontmatter) pre`,
			live: `${live} .HyperMD-codeblock-begin`,
		},
		on: everywhere,
		pad: [12, 12, 32, 12],
		maxHeight: 64,
		measure: {},
	},
	{
		id: "callout",
		note: "lab-note-ko",
		root: {
			reading: `${reading} .callout`,
			live: `${live} .cm-callout .callout`,
		},
		on: everywhere,
		pad: [12, 12, 12, 12],
		measure: {},
	},
	{
		id: "table",
		note: "lab-note-ko",
		root: {
			reading: `${reading} table`,
			live: `${live} .cm-table-widget table`,
		},
		on: everywhere,
		pad: [8, 8, 8, 8],
		measure: { head: "thead th", cell: "tbody td" },
	},
	{
		id: "navbar",
		note: "lab-note-ko",
		root: { reading: ".mobile-navbar" },
		on: mobileOnly,
		pad: [8, 8, 8, 8],
		measure: {
			actions: ".mobile-navbar-actions",
			back: ".mobile-navbar-action-back",
			icon: ".mobile-navbar-action-back svg",
		},
	},
	{
		id: "top-buttons",
		note: "lab-note-ko",
		root: { reading: `${leaf} .view-header` },
		on: mobileOnly,
		pad: [4, 0, 8, 0],
		measure: {
			sidebar: ".mod-left-split-toggle",
			actions: ".view-actions",
			more: ".view-actions .view-action:last-child",
		},
	},
];

async function measurePart(
	page: Page,
	part: Part,
	selector: string,
): Promise<Measured | null> {
	await installFind(page);
	return page.evaluate(
		async ({ p, selector }) => {
			const root = await window.__wgFind(selector, p.last);
			if (!root) return null;
			root.scrollIntoView({ block: "center" });
			await new Promise((r) => setTimeout(r, 400));
			const box = (r: DOMRect): Box => ({
				x: r.x,
				y: r.y,
				w: r.width,
				h: r.height,
			});
			const rootRect = root.getBoundingClientRect();
			const boxes: Measured["boxes"] = {};
			for (const [label, selector] of Object.entries(p.measure)) {
				const el = root.querySelector(selector);
				if (!el) {
					boxes[label] = null;
					continue;
				}
				const r = el.getBoundingClientRect();
				boxes[label] = {
					x: r.x - rootRect.x,
					y: r.y - rootRect.y,
					w: r.width,
					h: r.height,
				};
			}
			return { root: box(rootRect), boxes };
		},
		{ p: part, selector },
	);
}

function clipFor(part: Part, root: Box, width: number, height: number): Box {
	const [top, right, bottom, left] = part.pad;
	let x = root.x - left;
	let w = root.w + left + right;
	if (part.rightEdge !== undefined) {
		x = root.x + root.w - part.rightEdge;
		w = part.rightEdge + right;
	}
	const y = root.y - top;
	const h = Math.min(
		root.h + top + bottom,
		part.maxHeight ?? Number.POSITIVE_INFINITY,
	);
	const cx = Math.max(0, x);
	const cy = Math.max(0, y);
	return {
		x: cx,
		y: cy,
		w: Math.min(w - (cx - x), width - cx),
		h: Math.min(h - (cy - y), height - cy),
	};
}

async function compare(args: string[]): Promise<void> {
	const { values } = parseArgs({
		args,
		options: {
			base: { type: "string", default: "stock" },
			run: runOption,
			scheme: { type: "string", default: "light" },
			part: { type: "string", multiple: true, default: [] },
			view: { type: "string", default: "reading" },
			mobile: { type: "boolean", default: false },
			size: { type: "string" },
		},
	});
	const scheme = parseScheme(values.scheme);
	const { view, layout, mobile, width, height, tag } = placeFor(
		values.view,
		values.mobile,
		values.size,
	);
	const here = placed(parts, (p) => p.root, view, layout);
	const chosen =
		values.part.length > 0
			? here.filter(({ row }) => values.part.includes(row.id))
			: here;
	if (chosen.length === 0)
		fail(
			`no part matches in ${tag}; parts: ${here.map(({ row }) => row.id).join(", ")}`,
		);
	const outDir = join(verifyRoot, "compare", tag, scheme);
	rmSync(outDir, { recursive: true, force: true });
	mkdirSync(outDir, { recursive: true });
	const runs = [values.base, values.run];
	const results: Record<string, Record<string, Measured | null>> = {};
	const thrown: string[] = [];
	for (const run of runs) {
		const state = requireLive(run);
		const { browser, page } = await connect(state);
		const cdp = await page.context().newCDPSession(page);
		results[run] = {};
		for (const { row: part, selector } of chosen) {
			const prepared = await prepare(page, {
				width,
				height,
				mobile,
				note: part.note,
				view,
				scheme,
				open: "none",
				hideRight: true,
			});
			if ("error" in prepared) fail(prepared.error);
			await page.waitForTimeout(500);
			const measured = await measurePart(page, part, selector);
			results[run][part.id] = measured;
			if (!measured) continue;
			const clip = clipFor(part, measured.root, width, height);
			if (clip.w <= 0 || clip.h <= 0)
				fail(
					`${run} ${part.id}: root ${JSON.stringify(measured.root)} is outside the ${width}x${height} viewport`,
				);
			const shot = (await cdp.send("Page.captureScreenshot", {
				format: "png",
				clip: { x: clip.x, y: clip.y, width: clip.w, height: clip.h, scale: 2 },
			})) as { data: string };
			writeFileSync(
				join(outDir, `${part.id}.${run}.png`),
				Buffer.from(shot.data, "base64"),
			);
		}
		thrown.push(...(await leave(state, browser, page)));
	}
	writeFileSync(join(outDir, "metrics.json"), JSON.stringify(results, null, 2));
	const round = (n: number) => Math.round(n * 2) / 2;
	const lines: string[] = [];
	const rows: string[] = [];
	for (const { row: part } of chosen) {
		const a = results[values.base]?.[part.id];
		const b = results[values.run]?.[part.id];
		const diffs: string[] = [];
		if (!a || !b) diffs.push(`missing in ${!a ? values.base : values.run}`);
		else {
			for (const k of ["w", "h"] as const) {
				const d = round(b.root[k] - a.root[k]);
				if (Math.abs(d) >= 1)
					diffs.push(`root.${k} ${round(a.root[k])} -> ${round(b.root[k])}`);
			}
			for (const label of Object.keys(part.measure)) {
				const ba = a.boxes[label];
				const bb = b.boxes[label];
				if (!ba || !bb) {
					if (ba !== bb)
						diffs.push(`${label} missing in ${!ba ? values.base : values.run}`);
					continue;
				}
				for (const k of ["x", "y", "w", "h"] as const) {
					const d = round(bb[k] - ba[k]);
					if (Math.abs(d) >= 1)
						diffs.push(`${label}.${k} ${round(ba[k])} -> ${round(bb[k])}`);
				}
			}
		}
		lines.push(
			`${part.id}: ${diffs.length === 0 ? "same geometry" : diffs.join(", ")}`,
		);
		rows.push(
			`<tr><th>${part.id}</th><td><img src="${part.id}.${values.base}.png"></td><td><img src="${part.id}.${values.run}.png"></td><td>${diffs.join("<br>") || "same geometry"}</td></tr>`,
		);
	}
	const html = `<!doctype html><meta charset="utf-8"><style>body{font:13px system-ui;margin:16px;background:#fff}td,th{vertical-align:top;padding:8px;border-bottom:1px solid #ddd;text-align:left}img{max-width:560px;outline:1px solid #eee}</style><table><tr><th>part</th><th>${values.base}</th><th>${values.run}</th><th>${values.run} vs ${values.base}, CSS px</th></tr>${rows.join("")}</table>`;
	const index = join(outDir, "index.html");
	writeFileSync(index, html);
	const executablePath = process.env.IMPECCABLE_BROWSER;
	if (executablePath) {
		const viewer = await chromium.launch({ executablePath });
		const page = await viewer.newPage({
			viewport: { width: 1500, height: 800 },
		});
		await page.goto(`file://${index}`);
		await page.screenshot({
			path: join(outDir, "compare.png"),
			fullPage: true,
		});
		await viewer.close();
	}
	console.log(lines.join("\n"));
	console.log(`COMPARE ${outDir}`);
	if (thrown.length > 0) process.exit(1);
}

type Region = {
	id: string;
	selector: Where;
	on?: Layout[];
	palette?: boolean;
};

const regions: Region[] = [
	{ id: "ribbon", selector: ".workspace-ribbon.mod-primary" },
	{
		id: "sidebar-tabs",
		selector: ".mod-left-split .workspace-tab-header-container",
	},
	{ id: "sidebar", selector: ".mod-left-split .nav-files-container" },
	{ id: "vault-bar", selector: ".workspace-sidedock-vault-profile" },
	{ id: "tab-strip", selector: ".mod-root .workspace-tab-header-container" },
	{ id: "active-tab", selector: ".mod-root .workspace-tab-header.is-active" },
	{ id: "view-header", selector: `.mod-root ${leaf} .view-header` },
	{
		id: "note",
		selector: {
			reading: `${reading} ${scroller.reading}`,
			live: `${live} ${scroller.live}`,
		},
		on: everywhere,
	},
	{ id: "status-bar", selector: ".status-bar" },
	{
		id: "code",
		selector: {
			reading: `${reading} .el-pre:not(.mod-frontmatter) pre`,
			live: `${live} .HyperMD-codeblock-bg:not(.HyperMD-codeblock-begin)`,
		},
		on: everywhere,
	},
	{
		id: "inline-code",
		selector: { reading: `${reading} p code`, live: `${live} .cm-inline-code` },
		on: everywhere,
	},
	{
		id: "table-head",
		selector: {
			reading: `${reading} thead th`,
			live: `${live} .cm-table-widget thead th`,
		},
		on: everywhere,
	},
	{
		id: "callout",
		selector: {
			reading: `${reading} .callout`,
			live: `${live} .cm-callout .callout`,
		},
		on: everywhere,
	},
	{ id: "navbar", selector: { reading: ".mobile-navbar" }, on: mobileOnly },
	{
		id: "top-buttons",
		selector: { reading: `${leaf} .view-actions` },
		on: mobileOnly,
	},
	{ id: "palette", selector: ".prompt", palette: true, on: everywhere },
];

const boundaries: [string, string][] = [
	["ribbon", "sidebar"],
	["sidebar-tabs", "sidebar"],
	["sidebar", "vault-bar"],
	["sidebar", "note"],
	["tab-strip", "active-tab"],
	["tab-strip", "view-header"],
	["view-header", "note"],
	["note", "status-bar"],
	["note", "code"],
	["note", "inline-code"],
	["note", "table-head"],
	["note", "callout"],
	["callout", "code"],
	["note", "navbar"],
	["note", "top-buttons"],
	["note", "palette"],
];

type Side = { width: number; color: Rgba } | null;
type RegionStyle = {
	background: Rgba;
	own: Rgba;
	sides: Record<"top" | "right" | "bottom" | "left", Side>;
	shadow: string;
};

async function readRegion(
	page: Page,
	selector: string,
): Promise<RegionStyle | null> {
	await installFind(page);
	await installPaint(page);
	return page.evaluate(async (sel) => {
		const w = window;
		const el = await w.__wgFind(sel);
		if (!el) return null;
		const parse = w.__wgParse;
		const cs = getComputedStyle(el);
		const side = (name: string) => {
			const width = Number.parseFloat(
				cs.getPropertyValue(`border-${name}-width`),
			);
			const style = cs.getPropertyValue(`border-${name}-style`);
			if (!width || style === "none" || style === "hidden") return null;
			const color = parse(cs.getPropertyValue(`border-${name}-color`));
			return color[3] === 0 ? null : { width, color };
		};
		return {
			background: w.__wgGround(el),
			own: parse(cs.backgroundColor),
			sides: {
				top: side("top"),
				right: side("right"),
				bottom: side("bottom"),
				left: side("left"),
			},
			shadow: cs.boxShadow,
		};
	}, selector);
}

async function layers(args: string[]): Promise<void> {
	const { values } = parseArgs({
		args,
		options: {
			run: runOption,
			scheme: { type: "string", default: "light" },
			note: { type: "string", default: "lab-note-ko" },
			view: { type: "string", default: "reading" },
			mobile: { type: "boolean", default: false },
			threshold: { type: "string", default: "0.025" },
		},
	});
	const scheme = parseScheme(values.scheme);
	const { view, layout, mobile, width, height, tag } = placeFor(
		values.view,
		values.mobile,
	);
	const here = placed(regions, (r) => r.selector, view, layout);
	const state = requireLive(values.run);
	const { browser, page } = await connect(state);
	const base = {
		width,
		height,
		mobile,
		note: values.note,
		view,
		scheme,
		hideRight: true,
	};
	const found: Record<string, RegionStyle | null> = {};
	for (const palette of [false, true]) {
		const prepared = await prepare(page, {
			...base,
			open: palette ? "palette" : "none",
		});
		if ("error" in prepared) fail(prepared.error);
		await page.waitForTimeout(500);
		for (const { row, selector } of here)
			if (!!row.palette === palette)
				found[row.id] = await readRegion(page, selector);
	}
	await page.keyboard.press("Escape");
	const thrown = await leave(state, browser, page);

	const threshold = Number(values.threshold);
	const lines: string[] = [
		`regions (${values.run}, ${tag}, ${scheme}): background, L, borders`,
	];
	for (const { row: r } of here) {
		const s = found[r.id];
		if (!s) {
			lines.push(`  ${r.id.padEnd(13)} not found`);
			continue;
		}
		const borders = Object.entries(s.sides)
			.filter(([, v]) => v)
			.map(([k, v]) => `${k} ${v?.width}px ${hex(v?.color as Rgba)}`)
			.join(", ");
		const shadow = s.shadow === "none" ? "" : ` shadow ${s.shadow}`;
		lines.push(
			`  ${r.id.padEnd(13)} ${hex(s.background)} L ${oklchL(s.background).toFixed(3)}${borders ? ` | ${borders}` : ""}${shadow}`,
		);
	}
	lines.push(`boundaries: dL (flag below ${threshold})`);
	const pairs = boundaries
		.filter(([a, b]) => a in found && b in found)
		.map(([a, b]) => {
			const sa = found[a];
			const sb = found[b];
			const dL =
				sa && sb
					? Math.abs(oklchL(sa.background) - oklchL(sb.background))
					: null;
			return { a, b, dL };
		});
	for (const { a, b, dL } of pairs)
		lines.push(
			`  ${`${a} | ${b}`.padEnd(26)} ${dL === null ? "missing" : `${dL.toFixed(3)}${dL < threshold ? "  < threshold" : ""}`}`,
		);
	const outDir = join(verifyRoot, "layers");
	mkdirSync(outDir, { recursive: true });
	writeFileSync(
		join(outDir, `${values.run}-${tag}-${scheme}.json`),
		JSON.stringify(
			{ view, layout, regions: found, boundaries: pairs },
			null,
			2,
		),
	);
	console.log(lines.join("\n"));
	if (thrown.length > 0) process.exit(1);
}

type Join = { id: string; notes: string[]; root: Where; on?: Layout[] } & (
	| { kind: "mark"; colour: string }
	| { kind: "cut" }
);

const joins: Join[] = [
	{
		id: "delete-loop",
		notes: ["elements-ko", "elements-en"],
		root: { reading: `${reading} del`, live: `${live} .cm-strikethrough` },
		on: everywhere,
		colour: "var(--wg-proof)",
		kind: "mark",
	},
	{
		id: "cut",
		notes: ["lab-note-ko", "elements-ko", "long-note", "sequences"],
		root: ".workspace",
		on: everywhere,
		kind: "cut",
	},
];

const installJoins = (page: Page) =>
	page.evaluate(() => {
		const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
		const split = (list: string) => {
			const parts: string[] = [];
			let depth = 0;
			let start = 0;
			for (let i = 0; i < list.length; i++) {
				if (list[i] === "(") depth++;
				else if (list[i] === ")") depth--;
				else if (list[i] === "," && depth === 0) {
					parts.push(list.slice(start, i).trim());
					start = i + 1;
				}
			}
			parts.push(list.slice(start).trim());
			return parts;
		};
		type Frame = {
			el: HTMLElement;
			box: string | null;
			colour: string;
			cut: number;
		};
		const cutOf = (el: HTMLElement, box: string | null): Frame | null => {
			const style = getComputedStyle(el, box);
			if (box && style.content === "none") return null;
			const layers = split(style.backgroundImage);
			const layer = layers.findIndex((l) =>
				l.startsWith("linear-gradient(225deg,"),
			);
			if (layer < 0) return null;
			const colour = split(layers[layer].slice("linear-gradient(".length, -1))
				.slice(1)
				.map((stop) => stop.replace(/(\s+-?[\d.]+(px|%))+$/, ""))
				.find((c) => c !== "transparent" && !/[,/]\s*0\)$/.test(c));
			const sizes = split(style.backgroundSize);
			const cut = Number.parseFloat(sizes[layer % sizes.length]);
			return colour && cut > 0 ? { el, box, colour, cut } : null;
		};
		const frames = (scope: string): Frame[] =>
			[...document.querySelectorAll<HTMLElement>(`${scope} *`)].flatMap((el) =>
				[null, "::before", "::after"].flatMap((box) => {
					const frame = cutOf(el, box);
					return frame ? [frame] : [];
				}),
			);
		const marks = (selector: string, colour: string): Frame[] =>
			[...document.querySelectorAll<HTMLElement>(selector)]
				.filter((el) => getComputedStyle(el, "::after").content !== "none")
				.map((el) => ({ el, box: null, colour, cut: 0 }));
		const locate = (
			kind: JoinKind,
			{ el, box, colour, cut }: Frame,
		): Omit<JoinSite, "key"> => {
			const probe = document.createElement("span");
			probe.style.color = colour;
			el.append(probe);
			const rgb = getComputedStyle(probe).color;
			probe.remove();
			const label = (el.textContent ?? "").trim().slice(0, 24);
			if (kind === "mark") {
				const lines = [...el.getClientRects()];
				const line = lines[lines.length - 1];
				const after = getComputedStyle(el, "::after");
				const mark = Number.parseFloat(after.width);
				const text = document.createRange();
				text.selectNodeContents(el);
				const ends = [...text.getClientRects()];
				const end = ends[ends.length - 1].right;
				const join = end + Number.parseFloat(after.marginLeft);
				return {
					label,
					colour: rgb,
					join,
					before: [join - 0.6 * mark, join - 0.05 * mark],
					after: [Math.max(join, end) + 0.05 * mark, join + 0.3 * mark],
					top: line.top,
					bottom: line.bottom,
					slope: 0,
				};
			}
			let r = el.getBoundingClientRect();
			if (box) {
				const ps = getComputedStyle(el, box);
				r = new DOMRect(
					r.left + Number.parseFloat(ps.left),
					r.top + Number.parseFloat(ps.top),
					Number.parseFloat(ps.width),
					Number.parseFloat(ps.height),
				);
			}
			const join = r.right - cut;
			return {
				label: `${el.tagName.toLowerCase()}${[...el.classList].map((c) => `.${c}`).join("")}${box ?? ""} ${label}`,
				colour: rgb,
				join,
				before: [join - 5, join - 3],
				after: [join + 3, join + 5],
				top: r.top,
				bottom: r.top + cut,
				slope: 1,
			};
		};
		window.__wgJoinNext = async (
			selector: string,
			kind: JoinKind,
			colour: string,
			seen: string[],
		) => {
			const scroller =
				[
					...document.querySelectorAll<HTMLElement>(
						".workspace-leaf.mod-active .markdown-preview-view, .workspace-leaf.mod-active .cm-scroller",
					),
				].find((e) => e.checkVisibility()) ?? null;
			if (seen.length === 0 && scroller) {
				scroller.scrollTop = 0;
				await wait(300);
			}
			const keyOf = ({ el, box }: Frame) =>
				`${Math.round(el.getBoundingClientRect().left)}:${box}:${el.textContent}`;
			for (;;) {
				const next = (
					kind === "mark" ? marks(selector, colour) : frames(selector)
				).find((f) => f.el.checkVisibility() && !seen.includes(keyOf(f)));
				if (next) {
					const key = keyOf(next);
					next.el.scrollIntoView({ block: "center" });
					await wait(400);
					return { key, ...locate(kind, next) };
				}
				if (!scroller) return null;
				const before = scroller.scrollTop;
				scroller.scrollTop += scroller.clientHeight * 0.7;
				await wait(250);
				if (scroller.scrollTop === before) return null;
			}
		};
		window.__wgJoinBands = async (
			data: string,
			clip: { x: number; y: number; width: number },
			site: JoinSite,
		) => {
			const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
			const bitmap = await createImageBitmap(
				new Blob([bytes], { type: "image/png" }),
			);
			const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
			const ctx = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
			ctx.drawImage(bitmap, 0, 0);
			const scale = bitmap.width / clip.width;
			const {
				data: px,
				width,
				height,
			} = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
			const target = (site.colour.match(/[\d.]+/g) ?? [])
				.slice(0, 3)
				.map(Number);
			const at = (c: number, r: number) =>
				[0, 1, 2].map((k) => px[(r * width + c) * 4 + k]);
			const dist = (a: number[], b: number[]) =>
				Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
			const coverage = (c: number) => {
				const column = Array.from({ length: height }, (_, r) => at(c, r));
				const paper = column.reduce((far, p) =>
					dist(p, target) > dist(far, target) ? p : far,
				);
				const span = target.map((t, k) => t - paper[k]);
				const norm = Math.hypot(...span);
				return column.map((p) => {
					const d = p.map((v, k) => v - paper[k]);
					const a =
						(d[0] * span[0] + d[1] * span[1] + d[2] * span[2]) / norm ** 2;
					const off = Math.hypot(...d.map((v, k) => v - a * span[k]));
					return a > 0 && off <= 0.2 * a * norm ? Math.min(1, a) : 0;
				});
			};
			const r0 = Math.max(0, Math.floor((site.top - clip.y) * scale));
			const r1 = Math.min(height, Math.ceil((site.bottom - clip.y) * scale));
			const band = (
				[x0, x1]: [number, number],
				slope: number,
				near: number | null,
			): Band | null => {
				const cov = new Array(height).fill(0);
				const c0 = Math.max(0, Math.ceil((x0 - clip.x) * scale));
				const c1 = Math.min(width - 1, Math.floor((x1 - clip.x) * scale));
				for (let c = c0; c <= c1; c++) {
					const column = coverage(c);
					const x = clip.x + (c + 0.5) / scale;
					const shift = Math.round(slope * (x - site.join) * scale);
					for (let r = r0; r < r1; r++) {
						const v = column[r + shift] ?? 0;
						if (v > cov[r]) cov[r] = v;
					}
				}
				const runs: { start: number; end: number; sum: number }[] = [];
				for (let r = r0; r < r1; r++) {
					if (cov[r] < 0.2) continue;
					const last = runs[runs.length - 1];
					if (last && last.end === r - 1) {
						last.end = r;
						last.sum += cov[r];
					} else runs.push({ start: r, end: r, sum: cov[r] });
				}
				if (runs.length === 0) return null;
				const edges = (run: { start: number; end: number }) => ({
					top: clip.y + (run.start + 1 - cov[run.start]) / scale - site.top,
					bottom: clip.y + (run.end + cov[run.end]) / scale - site.top,
				});
				const pick =
					near === null
						? runs.reduce((a, b) => (b.sum > a.sum ? b : a))
						: runs.reduce((a, b) =>
								Math.abs(edges(b).top - near) < Math.abs(edges(a).top - near)
									? b
									: a,
							);
				return edges(pick);
			};
			const before = band(site.before, 0, null);
			const after = band(site.after, site.slope, before?.top ?? null);
			return { before, after };
		};
	});

const joinEdges: Record<JoinKind, (keyof Band)[]> = {
	cut: ["top"],
	mark: ["top", "bottom"],
};

async function checkJoins(args: string[]): Promise<void> {
	const { values } = parseArgs({
		args,
		options: {
			run: runOption,
			scheme: { type: "string", default: "light" },
			view: { type: "string", default: "reading" },
			mobile: { type: "boolean", default: false },
		},
	});
	const scheme = parseScheme(values.scheme);
	const { view, layout, mobile, width, height, tag } = placeFor(
		values.view,
		values.mobile,
	);
	const here = placed(joins, (j) => j.root, view, layout);
	const state = requireLive(values.run);
	const outDir = join(verifyRoot, "joins", `${values.run}-${tag}-${scheme}`);
	rmSync(outDir, { recursive: true, force: true });
	mkdirSync(outDir, { recursive: true });
	const { browser, page } = await connect(state);
	const cdp = await page.context().newCDPSession(page);
	const report: {
		id: string;
		note: string;
		label: string;
		pass: boolean;
		before: Band | null;
		after: Band | null;
		shot: string;
	}[] = [];
	const lines: string[] = [];
	for (const { row, selector } of here) {
		for (const note of row.notes) {
			const prepared = await prepare(page, {
				width,
				height,
				mobile,
				note,
				view,
				scheme,
				open: "none",
				hideRight: true,
			});
			if ("error" in prepared) fail(prepared.error);
			await page.waitForTimeout(500);
			await installJoins(page);
			const seen: string[] = [];
			for (;;) {
				const site = await page.evaluate(
					([s, k, c, seen]) => window.__wgJoinNext(s, k, c, seen),
					[
						selector,
						row.kind,
						row.kind === "mark" ? row.colour : "",
						seen,
					] as const,
				);
				if (!site) break;
				seen.push(site.key);
				const x = Math.max(
					0,
					Math.floor(Math.min(site.before[0], site.join - 24)),
				);
				const y = Math.max(0, Math.floor(site.top - 8));
				const clip = {
					x,
					y,
					width:
						Math.min(
							width,
							Math.ceil(Math.max(site.after[1], site.join + 24)),
						) - x,
					height: Math.min(height, Math.ceil(site.bottom + 8)) - y,
					scale: 2,
				};
				const { data } = (await cdp.send("Page.captureScreenshot", {
					format: "png",
					clip,
				})) as { data: string };
				const shot = join(
					outDir,
					`${row.id}-${note.replace("/", "-")}-${seen.length}.png`,
				);
				writeFileSync(shot, Buffer.from(data, "base64"));
				const { before, after } = await page.evaluate(
					([d, c, s]) => window.__wgJoinBands(d, c, s),
					[data, clip, site] as const,
				);
				const deltas = joinEdges[row.kind].map((edge) =>
					before && after ? after[edge] - before[edge] : Number.NaN,
				);
				const pass = deltas.every((d) => Math.abs(d) <= 0.5);
				const fmt = (b: Band | null) =>
					b ? `${b.top.toFixed(2)}..${b.bottom.toFixed(2)}` : "none";
				lines.push(
					`${pass ? "ok  " : "FAIL"} ${row.id} ${note}#${seen.length} "${site.label}": before ${fmt(before)}, after ${fmt(after)}, ${joinEdges[
						row.kind
					]
						.map((edge, i) => `${edge} ${deltas[i].toFixed(2)}`)
						.join(" ")}`,
				);
				report.push({
					id: row.id,
					note,
					label: site.label,
					pass,
					before,
					after,
					shot,
				});
			}
			if (seen.length === 0) {
				lines.push(
					`FAIL ${row.id} ${note}: no ${row.kind === "mark" ? `${selector} with a mark` : `frame cut at 45° in ${selector}`}`,
				);
				report.push({
					id: row.id,
					note,
					label: "",
					pass: false,
					before: null,
					after: null,
					shot: "",
				});
			}
		}
	}
	await page.keyboard.press("Escape");
	const thrown = await leave(state, browser, page);
	const path = join(outDir, "joins.json");
	writeFileSync(path, JSON.stringify(report, null, 2));
	const failed = report.filter((r) => !r.pass).length + thrown.length;
	console.log(lines.join("\n"));
	console.log(`REPORT ${path}`);
	console.log(failed === 0 ? "JOINS ok" : `JOINS fail ${failed}`);
	if (failed > 0) process.exit(1);
}

type Clip = { x: number; y: number; width: number; height: number };

async function drive(args: string[]): Promise<void> {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		options: {
			run: runOption,
			note: { type: "string" },
			view: { type: "string", default: "reading" },
			scheme: { type: "string", default: "light" },
			size: { type: "string" },
			mobile: { type: "boolean", default: false },
			"hide-right": { type: "boolean", default: false },
		},
	});
	const scheme = parseScheme(values.scheme);
	const [file, ...rest] = positionals;
	if (!file) fail("usage: obsidian.ts drive [options] <probe.ts> [args]");
	const { width, height } = screenFor(values.mobile, values.size);
	const state = requireLive(values.run);
	const module = await import(pathToFileURL(resolve(file)).href);
	if (typeof module.default !== "function")
		fail(`${file} has no default export to call`);
	const before = vaultFiles(state.vault);
	const { browser, page } = await connect(state);
	const cdp = await page.context().newCDPSession(page);
	const frame: Prepare = {
		width,
		height,
		mobile: values.mobile,
		note: values.note ?? null,
		view: values.view,
		scheme,
		open: "none",
		hideRight: values["hide-right"],
	};
	let threw: unknown;
	try {
		if (values.note) {
			const prepared = await prepare(page, frame);
			if ("error" in prepared) fail(prepared.error);
		}
		const result = await module.default({
			page,
			cdp,
			browser,
			state,
			args: rest,
			prepare: (o: Partial<Prepare>) => prepare(page, { ...frame, ...o }),
			capture: async (name: string, clip?: Clip) => {
				const path = isAbsolute(name)
					? name
					: join(state.runDir, "shots", name);
				const { data } = await cdp.send("Page.captureScreenshot", {
					format: "png",
					...(clip ? { clip: { ...clip, scale: 2 } } : {}),
				});
				mkdirSync(dirname(path), { recursive: true });
				writeFileSync(path, Buffer.from(data, "base64"));
				return path;
			},
		});
		if (result !== undefined) console.log(JSON.stringify(result, null, 2));
	} catch (error) {
		threw = error;
	}
	for (const line of await restoreVault(page, state.vault, before))
		console.log(`VAULT ${line}`);
	const thrown = await leave(state, browser, page);
	if (threw !== undefined)
		console.error(
			threw instanceof Error ? (threw.stack ?? threw.message) : threw,
		);
	const ok = threw === undefined && thrown.length === 0;
	console.log(ok ? "DRIVE ok" : "DRIVE fail");
	if (!ok) process.exit(1);
}

const [command, ...rest] = process.argv.slice(2);
switch (command) {
	case "launch":
		await launch(rest);
		break;
	case "doctor":
		await doctor(rest);
		break;
	case "shot":
		await shot(rest);
		break;
	case "layers":
		await layers(rest);
		break;
	case "joins":
		await checkJoins(rest);
		break;
	case "editcheck":
		await editcheck(rest);
		break;
	case "pairs":
		await checkPairs(rest);
		break;
	case "compare":
		await compare(rest);
		break;
	case "sync":
		await sync(rest);
		break;
	case "seqcheck":
		await seqcheck(rest);
		break;
	case "drive":
		await drive(rest);
		break;
	case "stop":
		stop(rest);
		break;
	default:
		fail(
			"usage: obsidian.ts <launch|doctor|shot|drive|compare|layers|joins|editcheck|pairs|seqcheck|sync|stop> [options]",
		);
}
