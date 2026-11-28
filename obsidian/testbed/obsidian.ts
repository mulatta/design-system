import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { chromium, errors, type Page } from "playwright-core";
import { doctor, launch, stop, sync } from "./lifecycle.ts";
import type {
	Band,
	Box,
	CodeBlock,
	CodeSpan,
	JoinKind,
	JoinSite,
	Measured,
	PairItem,
	PairProbe,
	PairRow,
	Rgba,
} from "./page.d.ts";
import {
	conceal,
	connect,
	everywhere,
	fail,
	installFind,
	installPaint,
	isPanel,
	type Layout,
	leaf,
	leave,
	live,
	mobileOnly,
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
	runsOn,
	screenFor,
	scroller,
	settingsPage,
	type View,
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

const linear = (c: number) => {
	const v = c / 255;
	return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

function contrast(a: Rgba, b: Rgba): number {
	const luminance = ([r, g, b]: Rgba) =>
		0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

function oklchL([r, g, b]: Rgba): number {
	const [R, G, B] = [linear(r), linear(g), linear(b)];
	const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
	const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
	const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
	return 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
}

const hex = ([r, g, b]: Rgba) =>
	`#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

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

type Outcome = {
	pass: boolean;
	reason: string;
	facts: Record<string, unknown>;
};

type EditCheck = {
	id: string;
	view: View;
	on?: Layout[];
	open?: Panel;
	shot: string;
	run: (page: Page) => Promise<Outcome>;
};

const drawsOutline = (o: { style: string; width: number }) =>
	o.style !== "none" && o.width > 0;

const installRing = (page: Page) =>
	page.evaluate(() => {
		const w = window;
		w.__ring = (el: Element) => {
			const cs = getComputedStyle(el);
			const outline =
				cs.outlineStyle !== "none" && Number.parseFloat(cs.outlineWidth) > 0
					? `outline ${cs.outlineWidth} ${cs.outlineColor}`
					: "";
			const shadow = /(^|[\s(,])(0?\.\d*[1-9]|[1-9][\d.]*)px/.test(cs.boxShadow)
				? `box-shadow ${cs.boxShadow}`
				: "";
			return [outline, shadow].filter(Boolean).join(", ");
		};
	});

const selectRows = async (page: Page): Promise<Outcome> => {
	await installRing(page);
	const rows = await page.evaluate(() => {
		const rows = [
			...document.querySelectorAll(
				".workspace-leaf.mod-active .metadata-property",
			),
		].filter((el) => el.checkVisibility());
		for (const [i, el] of rows.entries())
			el.setAttribute("data-ring-target", String(i));
		return rows.length;
	});
	const problems: string[] = [];
	const facts: Record<string, unknown>[] = [];
	for (let i = 0; i < rows; i++) {
		await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
		await page.mouse.move(-10, -10);
		await page.waitForTimeout(150);
		const row = page.locator(`[data-ring-target="${i}"]`);
		const rest = await row.evaluate((el) => {
			const w = window;
			const value = el.querySelector(".metadata-property-value");
			if (!value) return null;
			el.scrollIntoView({ block: "center" });
			const r = value.getBoundingClientRect();
			const y = r.y + r.height / 2;
			for (let x = r.right - 6; x > r.x; x -= 12) {
				const hit = document.elementFromPoint(x, y);
				if (hit === value || hit === el) {
					const label = el.querySelector(".metadata-property-key");
					if (!label) return null;
					const k = label.getBoundingClientRect();
					return {
						key: el.getAttribute("data-property-key"),
						x,
						y,
						labelX: k.x + k.width * 0.6,
						labelY: k.y + k.height / 2,
						ring: w.__ring(el),
						background: getComputedStyle(el).backgroundColor,
						labelBackground: getComputedStyle(label).backgroundColor,
					};
				}
			}
			return null;
		});
		if (!rest) continue;
		const state = () =>
			row.evaluate((el) => ({
				ring: window.__ring(el),
				background: getComputedStyle(el).backgroundColor,
				labelBackground: getComputedStyle(
					el.querySelector(".metadata-property-key") ?? el,
				).backgroundColor,
				selected: document.activeElement === el,
			}));
		const unchanged = (s: Awaited<ReturnType<typeof state>>) =>
			s.ring === rest.ring &&
			s.background === rest.background &&
			s.labelBackground === rest.labelBackground;
		const reaches = async (pseudo: ":hover" | ":active") =>
			row.evaluate(
				(el, pseudo) =>
					new Promise<boolean>((done) => {
						const start = performance.now();
						const poll = () =>
							el.matches(pseudo)
								? done(true)
								: performance.now() - start > 2000
									? done(false)
									: setTimeout(poll, 25);
						poll();
					}),
				pseudo,
			);
		const points = [
			[-10, -10],
			[rest.labelX, rest.labelY],
			[rest.x, rest.y],
			[rest.labelX + 1, rest.labelY],
			[rest.x + 1, rest.y],
		];
		let measured: { fact: Record<string, unknown>; found: string[] } | null =
			null;
		for (let attempt = 0; attempt < 5 && !measured; attempt++) {
			await page.evaluate(() =>
				(document.activeElement as HTMLElement)?.blur(),
			);
			await page.mouse.move(-10, -10);
			await page.waitForTimeout(150);
			await page.evaluate((points) => {
				const w = window;
				w.__wgUnwatch?.();
				w.__wgForeign = 0;
				const own = (e: MouseEvent) =>
					points.some(
						([x, y]) =>
							Math.abs(e.clientX - x) < 3 && Math.abs(e.clientY - y) < 3,
					);
				const count = (e: Event) => {
					if (!own(e as MouseEvent)) w.__wgForeign += 1;
				};
				const types = ["mousemove", "mouseover", "mouseout"];
				for (const t of types) document.addEventListener(t, count, true);
				w.__wgUnwatch = () => {
					for (const t of types) document.removeEventListener(t, count, true);
				};
			}, points);
			await page.evaluate(async () => {
				const w = window;
				const start = performance.now();
				do {
					w.__wgForeign = 0;
					await new Promise((r) => setTimeout(r, 600));
				} while (w.__wgForeign > 0 && performance.now() - start < 10000);
				w.__wgForeign = 0;
			});
			const found: string[] = [];
			const hovers: Record<string, Awaited<ReturnType<typeof state>>> = {};
			for (const [part, x, y] of [
				["name", rest.labelX, rest.labelY],
				["value", rest.x, rest.y],
			] as const) {
				await page.mouse.move(x, y);
				if (!(await reaches(":hover"))) {
					await page.mouse.move(x + 1, y);
					if (!(await reaches(":hover"))) {
						found.push(
							`the window never marked ${rest.key}'s ${part} as hovered, so nothing was measured`,
						);
						continue;
					}
				}
				await page.waitForTimeout(250);
				hovers[part] = await state();
				if (!unchanged(hovers[part]))
					found.push(
						`hovering ${rest.key}'s ${part} changes the row: ${JSON.stringify(hovers[part])}`,
					);
			}
			await page.mouse.down();
			if (!(await reaches(":active")))
				found.push(
					`the window never marked ${rest.key}'s row as pressed, so the press was not measured`,
				);
			await page.waitForTimeout(150);
			const pressed = await state();
			await page.mouse.up();
			await page.mouse.move(-10, -10);
			await page.waitForTimeout(250);
			const chosen = await state();
			if (pressed.background !== rest.background)
				found.push(
					`pressing beside ${rest.key}'s value tints the row before release: ${pressed.background}`,
				);
			if (!chosen.selected)
				found.push(
					`clicking beside ${rest.key}'s value did not select the row`,
				);
			else if (chosen.ring !== rest.ring)
				found.push(`selecting ${rest.key} rings it: ${chosen.ring}`);
			else if (chosen.background === rest.background)
				found.push(
					`selecting ${rest.key} leaves its background ${rest.background}`,
				);
			const foreign = await page.evaluate(() => {
				const w = window;
				w.__wgUnwatch?.();
				return w.__wgForeign;
			});
			if (foreign === 0)
				measured = {
					fact: { ...rest, hovers, pressed, chosen, attempts: attempt + 1 },
					found,
				};
		}
		if (!measured) {
			problems.push(
				`the real pointer moved over the window in each of 5 tries on ${rest.key}, so it was not measured`,
			);
			continue;
		}
		facts.push(measured.fact);
		problems.push(...measured.found);
	}
	await page.evaluate(() => {
		for (const el of document.querySelectorAll("[data-ring-target]"))
			el.removeAttribute("data-ring-target");
	});
	if (facts.length === 0)
		return {
			pass: false,
			reason: "no property row with an empty value area",
			facts: {},
		};
	return {
		pass: problems.length === 0,
		reason:
			problems.length === 0
				? `hovering, pressing, and selecting ${facts.map((f) => f.key).join(", ")} draw no ring; only a released selection tints the row`
				: problems.join(" | "),
		facts: { rows: facts },
	};
};

const ringsOnClick = async (page: Page, selector: string): Promise<Outcome> => {
	const clicked: {
		focused: string;
		editable: boolean;
		rings: string[];
		fills: string[];
	}[] = [];
	let left = 0;
	let covered = 0;
	page.setDefaultTimeout(2000);
	const count = await page.evaluate((selector) => {
		const targets = [...document.querySelectorAll(selector)].filter(
			(el) => el.checkVisibility() && !el.parentElement?.matches(":read-write"),
		);
		for (const [i, el] of targets.entries())
			el.setAttribute("data-ring-target", String(i));
		return targets.length;
	}, selector);
	for (let i = 0; i < count; i++) {
		const target = page.locator(`[data-ring-target="${i}"]`);
		if ((await target.count()) === 0) {
			left++;
			continue;
		}
		try {
			await page.evaluate(() =>
				(document.activeElement as HTMLElement)?.blur(),
			);
			await installRing(page);
			await target.evaluate((el) => {
				const w = window;
				w.__before = new WeakMap();
				for (let e: Element | null = el; e; e = e.parentElement)
					w.__before.set(e, {
						ring: w.__ring(e),
						background: getComputedStyle(e).backgroundColor,
					});
			});
			await target.evaluate((el) =>
				el.scrollIntoView({
					block:
						el.getBoundingClientRect().height > innerHeight / 2
							? "start"
							: "center",
				}),
			);
			const point = await target.evaluate((el) => {
				const r = el.getBoundingClientRect();
				const y = r.y + Math.min(12, r.height / 2);
				for (const x of [r.x + 4, r.right - 4, r.x + r.width / 2]) {
					const hit = document.elementFromPoint(x, y);
					let plain = hit !== null && el.contains(hit);
					for (let e = hit; plain && e && e !== el; e = e.parentElement)
						if (
							e.matches(
								"a, button, input, .cm-underline, [contenteditable=false]",
							)
						)
							plain = false;
					if (plain) return { x, y };
				}
				return null;
			});
			if (!point) {
				covered++;
				continue;
			}
			await page.mouse.click(point.x, point.y);
			await page.mouse.move(-10, -10);
			await page.waitForTimeout(250);
			clicked.push(
				await page.evaluate(() => {
					const w = window;
					const active = document.activeElement as HTMLElement | null;
					const label = (e: Element) =>
						`${e.tagName.toLowerCase()}.${[...e.classList].slice(0, 2).join(".")}`;
					const rings: string[] = [];
					const fills: string[] = [];
					for (
						let e: Element | null = active;
						e && e !== document.body;
						e = e.parentElement
					) {
						const before = w.__before.get(e) ?? { ring: "", background: "" };
						const ring = w.__ring(e);
						if (ring && ring !== before.ring)
							rings.push(`${label(e)}: ${ring}`);
						const background = getComputedStyle(e).backgroundColor;
						if (before.background && background !== before.background)
							fills.push(`${label(e)}: ${before.background} to ${background}`);
					}
					return {
						focused: active ? label(active) : "none",
						editable: active?.matches(":read-write") ?? false,
						rings,
						fills,
					};
				}),
			);
		} catch (error) {
			if (!(error instanceof errors.TimeoutError)) throw error;
			left++;
		}
	}
	page.setDefaultTimeout(30000);
	await page.evaluate(() => {
		for (const el of document.querySelectorAll("[data-ring-target]"))
			el.removeAttribute("data-ring-target");
	});
	const problems = clicked.flatMap((c) => [
		...(c.editable ? [] : [`clicking reached ${c.focused}, not editable text`]),
		...c.rings.map((r) => `clicking ${c.focused} rings ${r}`),
		...c.fills.map((f) => `clicking ${c.focused} fills ${f}`),
	]);
	if (clicked.length === 0)
		return { pass: false, reason: `no visible ${selector}`, facts: {} };
	return {
		pass: problems.length === 0,
		reason:
			problems.length === 0
				? `no ring or fill around ${clicked.map((c) => c.focused).join(", ")}${left ? `; ${left} left the DOM before their click` : ""}${covered ? `; ${covered} covered by another element` : ""}`
				: problems.join(" | "),
		facts: { clicked, left, covered },
	};
};

const tableFits = async (page: Page, table: string, column: string) => {
	const m = await page.evaluate(
		async ({ table, column }) => {
			const scroller = [
				...document.querySelectorAll<HTMLElement>(
					".workspace-leaf.mod-active .markdown-preview-view, .workspace-leaf.mod-active .cm-scroller",
				),
			].find((e) => e.checkVisibility());
			if (!scroller) return null;
			const round = (n: number) => Math.round(n * 10) / 10;
			const seen = new Map<string, Record<string, number | string>>();
			let col = 0;
			const measure = () => {
				const c = document.querySelector(column);
				if (c) col = round(c.getBoundingClientRect().width);
				if (!col) return;
				for (const t of document.querySelectorAll<HTMLElement>(table)) {
					if (!t.checkVisibility()) continue;
					const id = (t.querySelector("th")?.textContent ?? "").trim();
					if (seen.has(id)) continue;
					const sized = (width: string) => {
						const copy = t.cloneNode(true) as HTMLElement;
						copy.style.cssText = `position:absolute;visibility:hidden;max-width:none;width:${width}`;
						t.parentElement?.append(copy);
						const w = copy.getBoundingClientRect().width;
						copy.remove();
						return round(w);
					};
					let box: HTMLElement | null = t.parentElement;
					while (
						box &&
						!["auto", "scroll"].includes(getComputedStyle(box).overflowX)
					)
						box = box.parentElement;
					const pad = box
						? Number.parseFloat(getComputedStyle(box).paddingLeft) +
							Number.parseFloat(getComputedStyle(box).paddingRight)
						: 0;
					seen.set(id, {
						table: id,
						width: round(t.getBoundingClientRect().width),
						content: sized("max-content"),
						least: sized("min-content"),
						column: col,
						box: box ? round(box.clientWidth - pad) : -1,
					});
				}
			};
			for (let y = 0; ; y += scroller.clientHeight * 0.7) {
				scroller.scrollTop = y;
				await new Promise((r) => setTimeout(r, 200));
				measure();
				if (y >= scroller.scrollHeight - scroller.clientHeight) break;
			}
			await new Promise((r) => setTimeout(r, 600));
			measure();
			const first = document.querySelector<HTMLElement>(table);
			if (first)
				scroller.scrollTop +=
					first.getBoundingClientRect().top -
					scroller.getBoundingClientRect().top -
					scroller.clientHeight / 3;
			return [...seen.values()];
		},
		{ table, column },
	);
	if (!m || m.length === 0)
		return { pass: false, reason: `no ${table} in the note`, facts: {} };
	const problems: string[] = [];
	const lines = m.map((t) => {
		const width = Number(t.width);
		const content = Number(t.content);
		const least = Number(t.least);
		const column = Number(t.column);
		const box = Number(t.box);
		const expected = Math.max(Math.min(content, column), least);
		if (Math.abs(width - expected) > 1)
			problems.push(
				`"${t.table}" table ${width}px, content ${content}px, column ${column}px, expected ${expected}px`,
			);
		if (width > column + 1 && (box < 0 || box > column + 1))
			problems.push(
				`"${t.table}" is ${width}px in a ${column}px column and does not scroll in a box of its own`,
			);
		return `"${t.table}" ${width}/${column}px`;
	});
	return {
		pass: problems.length === 0,
		reason:
			problems.length === 0
				? `${m.length} tables sized to their content within the column: ${lines.join(", ")}`
				: problems.join(" | "),
		facts: { tables: m },
	};
};

const columnEdges = async (page: Page, view: View): Promise<Outcome> => {
	const frame = await page.evaluate((view) => {
		const leaf = ".workspace-leaf.mod-active";
		const root = document.querySelector(
			view === "live"
				? `${leaf} .markdown-source-view.is-live-preview`
				: `${leaf} .markdown-reading-view`,
		);
		const column = root?.querySelector<HTMLElement>(
			view === "live" ? ".cm-sizer" : ".markdown-preview-sizer",
		);
		const scroller = root?.querySelector<HTMLElement>(
			view === "live" ? ".cm-scroller" : ".markdown-preview-view",
		);
		if (!column || !scroller) return null;
		const token = (name: string) => {
			const probe = document.createElement("i");
			probe.style.color = `var(--wg-${name})`;
			document.body.append(probe);
			const rgb = (getComputedStyle(probe).color.match(/[\d.]+/g) ?? [])
				.slice(0, 3)
				.map(Number);
			probe.remove();
			return rgb;
		};
		const box = scroller.getBoundingClientRect();
		const col = column.getBoundingClientRect();
		return {
			x: box.left,
			y: box.top,
			width: scroller.clientWidth,
			height: scroller.clientHeight,
			left: col.left,
			right: col.right,
			cell: Number.parseFloat(
				getComputedStyle(document.body).getPropertyValue("--wg-cell"),
			),
			sideways: scroller.scrollWidth - scroller.clientWidth,
			pale: token("pale"),
			paper: token("paper"),
		};
	}, view);
	if (!frame)
		return { pass: false, reason: "no note column is open", facts: {} };
	const clip = {
		x: frame.x,
		y: frame.y,
		width: frame.width,
		height: frame.height,
		scale: 2,
	};
	const cdp = await page.context().newCDPSession(page);
	const { data } = (await cdp.send("Page.captureScreenshot", {
		format: "png",
		clip,
	})) as { data: string };
	await cdp.detach();
	const lines = await page.evaluate(
		async ([data, f]) => {
			const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
			const bitmap = await createImageBitmap(
				new Blob([bytes], { type: "image/png" }),
			);
			const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
			const ctx = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
			ctx.drawImage(bitmap, 0, 0);
			const scale = bitmap.width / f.width;
			const {
				data: px,
				width,
				height,
			} = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
			const rows = [0.1, 0.5, 0.9].map((t) => Math.floor(height * t));
			const far = (c: number, r: number, from: number[]) =>
				Math.hypot(
					...[0, 1, 2].map((k) => px[(r * width + c) * 4 + k] - from[k]),
				);
			const found: { x: number; width: number; pale: boolean }[] = [];
			let start = -1;
			for (let c = 0; c <= width; c++) {
				const x = f.x + c / scale;
				const beside = x < f.left - 1 || x > f.right + 1;
				const drawn =
					c < width && beside && rows.every((r) => far(c, r, f.paper) > 8);
				if (drawn && start < 0) start = c;
				if (!drawn && start >= 0) {
					found.push({
						x: f.x + start / scale,
						width: (c - start) / scale,
						pale: rows.every((r) => far(start, r, f.pale) <= 12),
					});
					start = -1;
				}
			}
			return found;
		},
		[data, frame] as const,
	);
	const out = 3 * frame.cell;
	const room =
		frame.left - frame.x >= out && frame.x + frame.width - frame.right >= out;
	const want = room ? [frame.left - out, frame.right + out - 1] : [];
	const said = lines
		.map(
			(l) =>
				`x ${l.x.toFixed(1)} ${l.width.toFixed(1)}px${l.pale ? "" : " not pale"}`,
		)
		.join(", ");
	const placed =
		lines.length === want.length &&
		lines.every(
			(l, i) => l.pale && l.width <= 1.5 && Math.abs(l.x - want[i]) <= 1,
		);
	const pass = placed && frame.sideways === 0;
	return {
		pass,
		reason: pass
			? room
				? `a pale line stands ${out}px, three cells, outside each edge of the column`
				: "the pane has no room for three cells beside the column, and no line is drawn"
			: frame.sideways !== 0
				? `the note scrolls ${frame.sideways}px sideways`
				: `expected ${want.length ? `lines at x ${want.map((x) => x.toFixed(1)).join(" and ")}` : "no line beside the column"}, found ${said || "none"}`,
		facts: { frame: { ...frame }, lines },
	};
};

const insideColumn = async (page: Page, view: View): Promise<Outcome> => {
	const m = await page.evaluate(async (view) => {
		const leaf = ".workspace-leaf.mod-active";
		const root = document.querySelector(
			view === "live"
				? `${leaf} .markdown-source-view.is-live-preview`
				: `${leaf} .markdown-reading-view`,
		);
		const column = root?.querySelector<HTMLElement>(
			view === "live" ? ".cm-sizer" : ".markdown-preview-sizer",
		);
		const scroller = root?.querySelector<HTMLElement>(
			view === "live" ? ".cm-scroller" : ".markdown-preview-view",
		);
		if (!column || !scroller) return null;
		for (const el of document.querySelectorAll("[data-column-shot]"))
			el.removeAttribute("data-column-shot");
		const clear = (c: string) => c === "transparent" || /, 0\)$/.test(c);
		const paints = (el: Element, cs: CSSStyleDeclaration) =>
			el.matches("input, img, svg, canvas, video, iframe, hr") ||
			cs.boxShadow !== "none" ||
			cs.backgroundImage !== "none" ||
			!clear(cs.backgroundColor) ||
			(["top", "right", "bottom", "left"] as const).some(
				(s) =>
					Number.parseFloat(cs.getPropertyValue(`border-${s}-width`)) > 0 &&
					!["none", "hidden"].includes(
						cs.getPropertyValue(`border-${s}-style`),
					) &&
					!clear(cs.getPropertyValue(`border-${s}-color`)),
			);
		const name = (el: Element) =>
			el.tagName.toLowerCase() +
			[...el.classList]
				.slice(0, 2)
				.map((c) => `.${c}`)
				.join("");
		const out = new Map<string, { dx: number; els: Set<Element> }>();
		const checked = new Set<Element>();
		const boxes = new Set<Element>();
		const measure = () => {
			const cs = getComputedStyle(column);
			const edge =
				column.getBoundingClientRect().left +
				Number.parseFloat(cs.borderLeftWidth) +
				Number.parseFloat(cs.paddingLeft);
			const note = (what: string, el: Element, left: number) => {
				checked.add(el);
				const dx = Math.round((left - edge) * 10) / 10;
				if (dx >= -0.5) return;
				const key = `${what} ${dx}`;
				const seen = out.get(key) ?? { dx, els: new Set<Element>() };
				out.set(key, { dx, els: seen.els.add(el) });
			};
			const walk = (el: Element, clip: number) => {
				const cs = getComputedStyle(el);
				if (cs.display === "none" || cs.visibility === "hidden") return;
				if (Number.parseFloat(cs.opacity) === 0) return;
				if (el.matches(".collapse-indicator")) return;
				const r = el.getBoundingClientRect();
				if (el.matches(".task-list-item-checkbox")) boxes.add(el);
				if (r.width > 0 && r.height > 0 && paints(el, cs))
					note(name(el), el, Math.max(r.left, clip));
				const inner =
					cs.overflowX === "visible"
						? clip
						: Math.max(clip, r.left + el.clientLeft);
				for (const n of el.childNodes) {
					if (n.nodeType === Node.ELEMENT_NODE) walk(n as Element, inner);
					else if (n.nodeType === Node.TEXT_NODE && n.textContent?.trim()) {
						const range = document.createRange();
						range.selectNodeContents(n);
						for (const t of range.getClientRects())
							if (t.width > 0)
								note(`${name(el)} text`, el, Math.max(t.left, inner));
					}
				}
			};
			walk(column, Number.NEGATIVE_INFINITY);
		};
		for (let y = 0; ; y += scroller.clientHeight * 0.7) {
			scroller.scrollTop = y;
			await new Promise((r) => setTimeout(r, 200));
			measure();
			if (y >= scroller.scrollHeight - scroller.clientHeight) break;
		}
		const worst = [...out.entries()].sort((a, b) => a[1].dx - b[1].dx);
		const shot =
			worst[0]?.[1].els.values().next().value ??
			column.querySelector(".task-list-item-checkbox");
		shot?.setAttribute("data-column-shot", "");
		shot?.scrollIntoView({ block: "center" });
		return {
			checked: checked.size,
			boxes: boxes.size,
			outside: worst.map(
				([what, o]) =>
					`${what.replace(/ -?[\d.]+$/, "")} ${o.dx}px${o.els.size > 1 ? ` (x${o.els.size})` : ""}`,
			),
		};
	}, view);
	if (!m)
		return { pass: false, reason: `no note column in ${view}`, facts: {} };
	return {
		pass: m.outside.length === 0,
		reason:
			m.outside.length === 0
				? `${m.checked} painted elements, ${m.boxes} task boxes among them, start at or right of the column edge`
				: `left of the column edge: ${m.outside.join(", ")}`,
		facts: m,
	};
};

const floatingHeaderLines = async (page: Page): Promise<Outcome> => {
	const headers = await page.evaluate(() =>
		[...document.querySelectorAll(".view-header")]
			.filter(
				(el) =>
					el.checkVisibility() && getComputedStyle(el).position === "fixed",
			)
			.map((el) => {
				const lines = [null, "::before", "::after"].flatMap((pseudo) => {
					const cs = getComputedStyle(el, pseudo);
					if (pseudo && cs.content === "none") return [];
					const at = pseudo ?? "";
					const sides = (["top", "right", "bottom", "left"] as const).flatMap(
						(s) => {
							const width = Number.parseFloat(
								cs.getPropertyValue(`border-${s}-width`),
							);
							const style = cs.getPropertyValue(`border-${s}-style`);
							const color = cs.getPropertyValue(`border-${s}-color`);
							return width > 0 &&
								style !== "none" &&
								style !== "hidden" &&
								color !== "transparent" &&
								!/, 0\)$/.test(color)
								? [`${at} border-${s} ${width}px ${color}`]
								: [];
						},
					);
					return cs.boxShadow === "none"
						? sides
						: [...sides, `${at} box-shadow ${cs.boxShadow}`];
				});
				return {
					header: el.closest(".workspace-leaf.mod-active")
						? "active view header"
						: "view header",
					lines: lines.map((l) => l.trim()),
				};
			}),
	);
	if (headers.length === 0)
		return { pass: false, reason: "no floating view header", facts: {} };
	const drawn = headers.filter((h) => h.lines.length > 0);
	return {
		pass: drawn.length === 0,
		reason:
			drawn.length === 0
				? `${headers.length} floating view header(s) draw no border or shadow`
				: drawn.map((h) => `${h.header}: ${h.lines.join(", ")}`).join(" | "),
		facts: { headers },
	};
};

const paneRuleSlack = 4;

const paneRules = async (page: Page): Promise<Outcome> => {
	const rules = await page.evaluate(async () => {
		const right = document.querySelector<HTMLElement>(
			".workspace-split.mod-right-split",
		);
		const hidden = right?.style.display ?? "";
		if (right) right.style.display = "";
		await new Promise((r) =>
			requestAnimationFrame(() => requestAnimationFrame(r)),
		);
		const drawn = (colour: string) =>
			colour !== "transparent" && !/, 0\)$/.test(colour);
		const found = [
			...document.querySelectorAll<HTMLElement>(".workspace-tabs"),
		].flatMap((pane, index) => {
			const frame = pane.getBoundingClientRect();
			const side = pane.closest(".mod-left-split")
				? "left sidebar"
				: pane.closest(".mod-right-split")
					? "right sidebar"
					: "note pane";
			const all = [...pane.querySelectorAll<HTMLElement>("*")];
			const scrollers = all.filter((el) =>
				/auto|scroll/.test(getComputedStyle(el).overflowY),
			);
			return all.flatMap((el) => {
				const box = el.getBoundingClientRect();
				if (
					!el.checkVisibility() ||
					box.width < frame.width * 0.9 ||
					scrollers.some((s) => s !== el && s.contains(el))
				)
					return [];
				const cs = getComputedStyle(el);
				const ys: number[] = [];
				const top = Number.parseFloat(cs.borderTopWidth);
				if (top > 0 && cs.borderTopStyle !== "none" && drawn(cs.borderTopColor))
					ys.push(box.top + top);
				if (
					Number.parseFloat(cs.borderBottomWidth) > 0 &&
					cs.borderBottomStyle !== "none" &&
					drawn(cs.borderBottomColor)
				)
					ys.push(box.bottom);
				for (const shadow of cs.boxShadow.split(/,(?![^(]*\))/)) {
					const m = shadow.match(
						/^\s*(.+?)\s+(-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px ([\d.]+)px( inset)?\s*$/,
					);
					if (!m || !drawn(m[1]) || Number(m[4]) > 0 || Number(m[5]) > 0)
						continue;
					const dy = Number(m[3]);
					if (dy === 0) continue;
					if (m[6]) ys.push(dy < 0 ? box.bottom : box.top + dy);
					else ys.push(dy > 0 ? box.bottom + dy : box.top);
				}
				const name = `${side} ${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 2).join(".")}`;
				return ys.map((y) => ({ pane: index, name, y }));
			});
		});
		if (right) right.style.display = hidden;
		return found;
	});
	const panes = new Set(rules.map((r) => r.pane)).size;
	if (panes < 2)
		return {
			pass: false,
			reason: `${panes} pane(s) draw a horizontal rule, so there is no pair to compare`,
			facts: { rules },
		};
	const pairs = rules.flatMap((a, i) =>
		rules
			.slice(i + 1)
			.filter((b) => b.pane !== a.pane && Math.abs(a.y - b.y) < paneRuleSlack)
			.map((b) => ({ a, b, apart: Math.abs(a.y - b.y) })),
	);
	const missed = pairs.filter((p) => p.apart >= 0.1);
	return {
		pass: missed.length === 0,
		reason:
			missed.length === 0
				? `${rules.length} rules in ${panes} panes; the ${pairs.length} pair(s) within ${paneRuleSlack}px share a line`
				: missed
						.map(
							(p) =>
								`${p.a.name} ends at y ${p.a.y.toFixed(2)}, ${p.b.name} at y ${p.b.y.toFixed(2)}, ${p.apart.toFixed(2)}px apart`,
						)
						.join(" | "),
		facts: { rules, pairs },
	};
};

const toggleStep = 0.1;
const thumbContrast = 3;

const toggleStates = async (page: Page): Promise<Outcome> => {
	await installPaint(page);
	const toggles = await page.evaluate(() => {
		const w = window;
		return [
			...document.querySelectorAll(
				".mod-settings .checkbox-container:not(.is-disabled)",
			),
		]
			.filter((el) => el.checkVisibility())
			.map((el) => {
				const state = (on: boolean) => {
					const copy = el.cloneNode(true) as Element;
					copy.classList.toggle("is-enabled", on);
					el.after(copy);
					const track = w.__wgGround(copy);
					const thumb = w.__wgOver(
						w.__wgParse(getComputedStyle(copy, "::after").backgroundColor),
						track,
					);
					copy.remove();
					return { track, thumb };
				};
				return { off: state(false), on: state(true) };
			});
	});
	if (toggles.length === 0)
		return {
			pass: false,
			reason: "no toggle in the settings window",
			facts: {},
		};
	const gap = (a: Rgba, b: Rgba) => Math.abs(oklchL(a) - oklchL(b));
	const measured = toggles.map((t) => ({
		on: hex(t.on.track),
		off: hex(t.off.track),
		thumb: hex(t.on.thumb),
		track: gap(t.on.track, t.off.track),
		thumbOn: contrast(t.on.thumb, t.on.track),
		thumbOff: gap(t.off.thumb, t.off.track),
	}));
	const worst = (key: "track" | "thumbOn" | "thumbOff") =>
		measured.reduce((a, b) => (b[key] < a[key] ? b : a));
	const track = worst("track");
	const thumbOn = worst("thumbOn");
	const thumbOff = worst("thumbOff");
	const problems = [
		track.track < toggleStep &&
			`track on ${track.on} and off ${track.off} differ by ${track.track.toFixed(3)} OKLCH L, below ${toggleStep}`,
		thumbOn.thumbOn < thumbContrast &&
			`thumb ${thumbOn.thumb} on the on track ${thumbOn.on} is ${thumbOn.thumbOn.toFixed(2)}:1, below ${thumbContrast}:1`,
		thumbOff.thumbOff < toggleStep &&
			`thumb on the off track ${thumbOff.off} differs by ${thumbOff.thumbOff.toFixed(3)} OKLCH L, below ${toggleStep}`,
	].filter(Boolean);
	return {
		pass: problems.length === 0,
		reason:
			problems.length === 0
				? `${measured.length} toggles: track on ${track.on} and off ${track.off} differ by ${track.track.toFixed(3)} OKLCH L, thumb ${thumbOn.thumb} is ${thumbOn.thumbOn.toFixed(2)}:1 on the on track and ${thumbOff.thumbOff.toFixed(3)} from the off track`
				: problems.join(" | "),
		facts: { measured },
	};
};

const embedHover = async (page: Page): Promise<Outcome> => {
	await installRing(page);
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("DOM.enable");
	await cdp.send("CSS.enable");
	await page.evaluate(() => {
		const w = window;
		w.__embedAt = (pos: number) =>
			[
				...document.querySelectorAll(
					".workspace-leaf.mod-active .cm-content > .cm-embed-block",
				),
			].find(
				(el) => w.app.workspace.activeLeaf.view.editor.cm.posAtDOM(el) === pos,
			) ?? null;
	});
	const hover = async (expression: string, on: boolean) => {
		const { result } = await cdp.send("Runtime.evaluate", { expression });
		if (!result.objectId) return;
		const { nodeId } = await cdp.send("DOM.requestNode", {
			objectId: result.objectId,
		});
		await cdp.send("CSS.forcePseudoState", {
			nodeId,
			forcedPseudoClasses: on ? ["hover"] : [],
		});
	};
	const hoverAll = async (pos: number, on: boolean) => {
		await cdp.send("DOM.getDocument", { depth: 0 });
		await hover(`__embedAt(${pos})`, on);
		await hover(`__embedAt(${pos})?.querySelector(".embed-action")`, on);
	};
	const measure = (pos: number) =>
		page.evaluate(async (pos) => {
			const w = window;
			const el = w.__embedAt(pos);
			if (!el) return null;
			const r1 = (n: number) => Math.round(n * 10) / 10;
			const name = (e: Element) =>
				e.tagName.toLowerCase() +
				[...e.classList]
					.slice(0, 2)
					.map((c) => `.${c}`)
					.join("");
			const clear = (c: string) => c === "transparent" || /, 0\)$/.test(c);
			const paints = (e: Element) => {
				const s = getComputedStyle(e);
				return (
					s.backgroundImage !== "none" ||
					!clear(s.backgroundColor) ||
					(Number.parseFloat(s.borderTopWidth) > 0 &&
						s.borderTopStyle !== "none" &&
						!clear(s.borderTopColor))
				);
			};
			const frame =
				[el, ...el.querySelectorAll("*")].find(
					(e) => !e.closest(".embed-actions") && paints(e),
				) ?? el;
			const chain: Element[] = [];
			for (
				let e: Element | null = frame;
				e && e !== el.parentElement;
				e = e.parentElement
			)
				chain.push(e);
			const rings = chain
				.map((e) => [name(e), w.__ring(e)])
				.filter(([, ring]) => ring)
				.map(([e, ring]) => `${e} ${ring}`);
			const f = frame.getBoundingClientRect();
			const fs = getComputedStyle(frame);
			const rule =
				fs.borderTopStyle === "none" ? 0 : Number.parseFloat(fs.borderTopWidth);
			const cut =
				fs.clipPath === "none"
					? 0
					: Number.parseFloat(fs.getPropertyValue("--wg-cut")) || 0;
			const action = el.querySelector(".embed-action");
			const t = action?.getBoundingClientRect();
			const tile =
				t && t.width > 0
					? {
							top: r1(t.top - f.top),
							right: r1(f.right - t.right),
							bottom: r1(f.bottom - t.bottom),
							left: r1(t.left - f.left),
						}
					: null;
			const cm = w.app.workspace.activeLeaf.view.editor.cm;
			return {
				line: cm.state.doc.lineAt(pos).number,
				kind: [...el.classList].filter((c) => c !== "cm-embed-block").join("."),
				frame: name(frame),
				rule,
				cut,
				rings,
				tile,
			};
		}, pos);
	const seen = new Set<number>();
	const found: (NonNullable<Awaited<ReturnType<typeof measure>>> & {
		pos: number;
	})[] = [];
	const problems: string[] = [];
	const failed = new Set<number>();
	for (let y = 0; ; ) {
		const view = await page.evaluate(async (y) => {
			const w = window;
			const sc = document.querySelector(
				".workspace-leaf.mod-active .cm-scroller",
			) as HTMLElement;
			sc.scrollTop = y;
			await new Promise((r) => setTimeout(r, 250));
			const box = sc.getBoundingClientRect();
			const cm = w.app.workspace.activeLeaf.view.editor.cm;
			return {
				shown: [
					...document.querySelectorAll(
						".workspace-leaf.mod-active .cm-content > .cm-embed-block",
					),
				]
					.filter((el) => {
						const r = el.getBoundingClientRect();
						return r.height > 0 && r.bottom > box.top && r.top < box.bottom;
					})
					.map((el) => cm.posAtDOM(el)),
				next: y + sc.clientHeight * 0.7,
				end: y >= sc.scrollHeight - sc.clientHeight,
			};
		}, y);
		for (const pos of view.shown) {
			if (seen.has(pos)) continue;
			seen.add(pos);
			await page.evaluate(async (pos) => {
				window.__embedAt(pos)?.scrollIntoView({ block: "center" });
				await new Promise((r) => setTimeout(r, 250));
			}, pos);
			await hoverAll(pos, true);
			await page.waitForTimeout(150);
			const m = await measure(pos);
			await hoverAll(pos, false);
			if (!m) continue;
			found.push({ ...m, pos });
			const at = `${m.kind} at line ${m.line}`;
			const wrong = m.rings.map((ring) => `hover draws ${ring}`);
			if (m.tile) {
				const { top, right, bottom, left } = m.tile;
				if (left < -0.5 || right < -0.5 || bottom < -0.5)
					wrong.push(`edit button leaves ${m.frame}`);
				if (top < m.rule - 0.5)
					wrong.push(
						`edit button top ${top}px from ${m.frame}'s top, over its ${m.rule}px top rule`,
					);
				if (m.cut > 0 && top + right < m.cut - 0.5)
					wrong.push(
						`edit button ${right}px from the right and ${top}px from the top reaches into the ${m.cut}px cut`,
					);
			}
			if (wrong.length > 0) failed.add(pos);
			for (const w of wrong) problems.push(`${at}: ${w}`);
		}
		if (view.end) break;
		y = view.next;
	}
	const shotPos = (
		found.find((m) => failed.has(m.pos)) ??
		found.find((m) => m.tile) ??
		found[0]
	)?.pos;
	if (shotPos !== undefined) {
		await page.evaluate(async (pos) => {
			for (const el of document.querySelectorAll("[data-embed-hover-shot]"))
				el.removeAttribute("data-embed-hover-shot");
			const el = window.__embedAt(pos);
			el?.setAttribute("data-embed-hover-shot", "");
			el?.scrollIntoView({ block: "center" });
			await new Promise((r) => setTimeout(r, 250));
		}, shotPos);
		await hoverAll(shotPos, true);
	}
	const kinds = [...new Set(found.map((m) => m.kind))];
	const buttons = found.filter((m) => m.tile).length;
	if (found.length === 0)
		return {
			pass: false,
			reason: "no Live Preview embed widget in the note",
			facts: {},
		};
	return {
		pass: problems.length === 0,
		reason:
			problems.length === 0
				? `${found.length} hovered widgets (${kinds.join(", ")}) draw no ring, and ${buttons} edit buttons sit inside their frame, below its top rule and clear of its cut`
				: problems.join(" | "),
		facts: { widgets: found },
	};
};

const editChecks: EditCheck[] = [
	{
		id: "text-focus",
		view: "live",
		on: everywhere,
		open: "search",
		shot: ":focus",
		run: (page) => ringsOnClick(page, ":read-write"),
	},
	{
		id: "note-text-focus",
		view: "live",
		on: mobileOnly,
		shot: ":focus",
		run: (page) => ringsOnClick(page, ":read-write"),
	},
	{
		id: "pane-rules",
		view: "reading",
		shot: `.mod-root ${leaf} .view-header`,
		run: paneRules,
	},
	{
		id: "property-select",
		view: "live",
		on: everywhere,
		shot: `${leaf} .metadata-container`,
		run: selectRows,
	},
	{
		id: "raised-surfaces",
		view: "live",
		on: everywhere,
		open: "palette",
		shot: ".prompt",
		run: async (page) => {
			const found = await page.evaluate(() => {
				const probe = document.createElement("div");
				probe.style.cssText =
					"position:absolute;visibility:hidden;background:var(--wg-paper);box-shadow:var(--wg-shadow);border:1px solid var(--wg-rule)";
				document.body.append(probe);
				const want = getComputedStyle(probe);
				const expected = {
					background: want.backgroundColor,
					shadow: want.boxShadow,
					border: `${want.borderTopWidth} ${want.borderTopColor}`,
				};
				const surfaces = [
					...document.querySelectorAll(
						".prompt, .modal, .menu, .suggestion-container, .popover",
					),
				]
					.filter((el) => el.checkVisibility())
					.map((el) => {
						const cs = getComputedStyle(el);
						const round = [el, ...el.querySelectorAll("*")]
							.filter((e) => {
								const s = getComputedStyle(e);
								const drawn =
									s.borderTopStyle !== "none" ||
									!/, 0\)$|transparent/.test(s.backgroundColor);
								return (
									e.checkVisibility() &&
									drawn &&
									[
										s.borderTopLeftRadius,
										s.borderTopRightRadius,
										s.borderBottomLeftRadius,
										s.borderBottomRightRadius,
									].some((r) => Number.parseFloat(r) > 0)
								);
							})
							.map(
								(e) =>
									`${e.tagName.toLowerCase()}.${[...e.classList].slice(0, 2).join(".")} ${getComputedStyle(e).borderRadius}`,
							);
						return {
							el: `${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 2).join(".")}`,
							background: cs.backgroundColor,
							shadow: cs.boxShadow,
							border: `${cs.borderTopWidth} ${cs.borderTopColor}`,
							round,
						};
					});
				probe.remove();
				return { expected, surfaces };
			});
			const problems = found.surfaces.flatMap((s) => [
				...(["background", "shadow", "border"] as const)
					.filter((k) => s[k] !== found.expected[k])
					.map((k) => `${s.el} ${k} ${s[k]}, theme ${found.expected[k]}`),
				...s.round.map((r) => `${s.el} has a rounded corner: ${r}`),
			]);
			if (found.surfaces.length === 0)
				return {
					pass: false,
					reason: "no raised surface on screen",
					facts: found,
				};
			return {
				pass: problems.length === 0,
				reason:
					problems.length === 0
						? `${found.surfaces.map((s) => s.el).join(", ")} paint the theme's paper, shadow, and rule, with square corners`
						: problems.join(" | "),
				facts: found,
			};
		},
	},
	{
		id: "control-focus",
		view: "live",
		shot: ":focus",
		run: async (page) => {
			await page.evaluate(() =>
				(document.activeElement as HTMLElement)?.blur(),
			);
			for (let i = 0; i < 60; i++) {
				await page.keyboard.press("Tab");
				const hit = await page.evaluate(() => {
					const el = document.activeElement as HTMLElement | null;
					if (!el || el === document.body || el.isContentEditable) return null;
					if (el.matches("input, textarea, select")) return null;
					const cs = getComputedStyle(el);
					return {
						element: `${el.tagName.toLowerCase()}.${[...el.classList].join(".")}`,
						focusVisible: el.matches(":focus-visible"),
						style: cs.outlineStyle,
						width: Number.parseFloat(cs.outlineWidth),
					};
				});
				if (hit)
					return {
						pass: drawsOutline(hit),
						reason: drawsOutline(hit)
							? `${hit.element} reached by Tab shows a ${hit.width}px outline`
							: `${hit.element} reached by Tab shows no outline`,
						facts: { ...hit, tabs: i + 1 },
					};
			}
			return {
				pass: false,
				reason: "Tab reached no control in 60 presses",
				facts: {},
			};
		},
	},
	{
		id: "reading-table",
		view: "reading",
		on: everywhere,
		shot: ".markdown-reading-view table",
		run: (page) =>
			tableFits(
				page,
				".markdown-reading-view table",
				".markdown-reading-view .markdown-preview-sizer > div > p",
			),
	},
	{
		id: "live-table",
		view: "live",
		on: everywhere,
		shot: ".cm-content .cm-table-widget table",
		run: (page) =>
			tableFits(
				page,
				".cm-content .cm-table-widget table",
				".cm-content > .cm-line",
			),
	},
	{
		id: "reading-column",
		view: "reading",
		on: everywhere,
		shot: "[data-column-shot]",
		run: (page) => insideColumn(page, "reading"),
	},
	{
		id: "live-column",
		view: "live",
		on: everywhere,
		shot: "[data-column-shot]",
		run: (page) => insideColumn(page, "live"),
	},
	{
		id: "reading-edges",
		view: "reading",
		on: everywhere,
		shot: `${leaf} .markdown-reading-view`,
		run: (page) => columnEdges(page, "reading"),
	},
	{
		id: "live-edges",
		view: "live",
		on: everywhere,
		shot: `${leaf} .markdown-source-view`,
		run: (page) => columnEdges(page, "live"),
	},
	{
		id: "floating-header",
		view: "reading",
		on: mobileOnly,
		shot: `${leaf} .view-header`,
		run: floatingHeaderLines,
	},
	{
		id: "toggle-states",
		view: "reading",
		open: "settings",
		shot: ".mod-settings .checkbox-container",
		run: toggleStates,
	},
	{
		id: "code-active-line",
		view: "live",
		on: everywhere,
		shot: ".cm-line.cm-active",
		run: async (page) => {
			const m = await page.evaluate(async () => {
				const editor = window.app.workspace.activeLeaf.view.editor;
				const lines: string[] = editor.getValue().split("\n");
				const fence = lines.findIndex((l) => /^```\S/.test(l));
				if (fence < 0) return null;
				editor.setCursor({ line: fence + 1, ch: 0 });
				editor.focus();
				await new Promise((r) => setTimeout(r, 400));
				const active = document.querySelector(
					".cm-line.cm-active",
				) as HTMLElement | null;
				const other = document.querySelector(
					".cm-line.HyperMD-codeblock-bg:not(.cm-active)",
				);
				if (!active || !other) return null;
				active.scrollIntoView({ block: "center" });
				return {
					line: fence + 2,
					active: getComputedStyle(active).backgroundColor,
					other: getComputedStyle(other).backgroundColor,
				};
			});
			if (!m)
				return {
					pass: false,
					reason: "no code block line to put the cursor on",
					facts: {},
				};
			return {
				pass: m.active === m.other,
				reason:
					m.active === m.other
						? `the active code line keeps the block's ${m.other}`
						: `the active code line is ${m.active}, the block's other lines ${m.other}`,
				facts: m,
			};
		},
	},
	{
		id: "embed-hover",
		view: "live",
		on: everywhere,
		shot: "[data-embed-hover-shot]",
		run: embedHover,
	},
];

async function editcheck(args: string[]): Promise<void> {
	const { values } = parseArgs({
		args,
		options: {
			run: runOption,
			scheme: { type: "string", default: "light" },
			note: { type: "string", default: "lab-note-ko" },
			mobile: { type: "boolean", default: false },
		},
	});
	const scheme = parseScheme(values.scheme);
	const { layout, mobile, width, height } = screenFor(values.mobile);
	const suffix = mobile ? `${scheme}-mobile` : scheme;
	const state = requireLive(values.run);
	const before = vaultFiles(state.vault);
	const { browser, page } = await connect(state);
	const cdp = await page.context().newCDPSession(page);
	const report: Record<string, Outcome & { shot?: string }> = {};
	let undone: string[] = [];
	try {
		for (const check of editChecks.filter((c) => runsOn(c, layout))) {
			const prepared = await prepare(page, {
				width,
				height,
				mobile,
				note: values.note,
				view: check.view,
				scheme,
				hideRight: true,
				open: check.open ?? "none",
			});
			if ("error" in prepared) fail(prepared.error);
			const target =
				check.open === "settings" ? await settingsPage(browser, page) : page;
			if (!target) fail("settings window did not open");
			if (target !== page) {
				if (state.hidden) await conceal(page);
				await target.setViewportSize({ width, height });
			}
			await target.waitForTimeout(600);
			const outcome = await check.run(target);
			await target.waitForTimeout(200);
			const box = await target.evaluate((s) => {
				const el = document.querySelector(s);
				if (!el) return null;
				const r = el.getBoundingClientRect();
				return { x: r.x, y: r.y, width: r.width, height: r.height };
			}, check.shot);
			const entry: Outcome & { shot?: string } = outcome;
			if (box && box.width > 0) {
				const pad = 24;
				const shot = join(
					state.runDir,
					"shots",
					`editcheck-${suffix}-${check.id}.png`,
				);
				const session =
					target === page ? cdp : await target.context().newCDPSession(target);
				const { data } = await session.send("Page.captureScreenshot", {
					format: "png",
					clip: {
						x: Math.max(0, box.x - pad),
						y: Math.max(0, box.y - pad),
						width: box.width + 2 * pad,
						height: box.height + 2 * pad,
						scale: 2,
					},
				});
				mkdirSync(dirname(shot), { recursive: true });
				writeFileSync(shot, Buffer.from(data, "base64"));
				entry.shot = shot;
			}
			report[check.id] = entry;
			if (target !== page) await target.close();
			await page.evaluate(() =>
				(document.activeElement as HTMLElement)?.blur(),
			);
		}
	} finally {
		undone = await restoreVault(page, state.vault, before);
	}
	await page.keyboard.press("Escape");
	const thrown = await leave(state, browser, page);
	for (const line of undone) console.log(`VAULT ${line}`);
	const path = join(state.runDir, `editcheck-${suffix}.json`);
	writeFileSync(path, JSON.stringify(report, null, 2));
	const failed =
		Object.values(report).filter((o) => !o.pass).length + thrown.length;
	for (const [id, o] of Object.entries(report))
		console.log(`${o.pass ? "ok  " : "FAIL"} ${id}: ${o.reason}`);
	console.log(`REPORT ${path}`);
	console.log(failed === 0 ? "EDITCHECK ok" : `EDITCHECK fail ${failed}`);
	if (failed > 0) process.exit(1);
}

type Pair = {
	id: string;
	reading: PairProbe;
	live: PairProbe;
	props: string[];
	nested?: true;
	hover?: true;
};

type PairDiff = { pair: string; prop: string; reason: string };

const textProps = [
	"color",
	"font-family",
	"font-size",
	"font-weight",
	"font-style",
];
const borderProps = [
	"border-top",
	"border-right",
	"border-bottom",
	"border-left",
];
const frameProps = [
	...borderProps,
	"background-color",
	"background-image",
	"border-radius",
	"clip-path",
	"x",
	"right",
];
const inBoth = (at: string): Pick<Pair, "reading" | "live"> => ({
	reading: { at },
	live: { at },
});
const quoteStart = ".cm-line:not(.HyperMD-quote) + .HyperMD-quote";
const codeStart = ".HyperMD-codeblock-begin";
const codeLine = ".HyperMD-codeblock:not(.HyperMD-codeblock-end)";

const pairs: Pair[] = [
	{
		id: "paragraph",
		reading: { at: ".el-p > p:not(:has(.internal-embed))" },
		live: {
			at: '.cm-line:not([class*="HyperMD-"], .hr, :has(> br:only-child))',
		},
		props: [
			...textProps,
			"line-height",
			"word-break",
			"overflow-wrap",
			"text-x",
		],
	},
	...[1, 2, 3, 4, 5, 6].map(
		(n): Pair => ({
			id: `h${n}`,
			reading: { at: `h${n}` },
			live: { at: `.HyperMD-header-${n}`, on: ".cm-header" },
			props: [...textProps, "line-height", "letter-spacing", "text-x"],
		}),
	),
	{
		id: "h2-marker",
		reading: { at: "h2", pseudo: "::before" },
		live: { at: ".HyperMD-header-2", pseudo: "::before" },
		props: ["content", "width", "height", "background-color"],
	},
	{
		id: "h2-rule",
		reading: { at: "h2", pseudo: "::after" },
		live: { at: ".HyperMD-header-2", pseudo: "::after" },
		props: ["content"],
	},
	{
		id: "bold",
		reading: { at: "strong" },
		live: { at: ".cm-strong:not(.cm-formatting)" },
		props: textProps,
	},
	{
		id: "italic",
		reading: { at: "em" },
		live: { at: ".cm-em:not(.cm-formatting)" },
		props: textProps,
	},
	{
		id: "strikethrough",
		reading: { at: "del" },
		live: { at: ".cm-strikethrough:not(.cm-formatting)" },
		props: [...textProps, "strike"],
	},
	{
		id: "delete-loop",
		reading: { at: "del", pseudo: "::after" },
		live: { at: ".cm-strikethrough:not(.cm-formatting)", pseudo: "::after" },
		props: ["content", "width", "height", "background-color"],
	},
	{
		id: "highlight",
		reading: { at: "mark" },
		live: { at: ".cm-highlight:not(.cm-formatting)" },
		props: [...textProps, "background-color", "box-shadow", "decoration"],
	},
	{
		id: "end-cells",
		reading: { at: ".mod-footer", pseudo: "::before" },
		live: { at: ".cm-content", pseudo: "::after" },
		props: [
			"content",
			"height",
			"margin-top",
			"background-image",
			"mask-image",
		],
	},
	{
		id: "inline-code",
		reading: { at: ":not(pre) > code" },
		live: { at: ".cm-inline-code:not(.cm-formatting)" },
		props: [
			...textProps,
			...borderProps,
			"background-color",
			"border-radius",
			"padding-left",
			"padding-right",
			"height",
		],
	},
	{
		id: "internal-link",
		reading: { at: "a.internal-link:not(.is-unresolved)" },
		live: {
			at: ".cm-hmd-internal-link:not(:has(.is-unresolved))",
			on: ".cm-underline",
		},
		props: [...textProps, "decoration"],
	},
	{
		id: "unresolved-link",
		reading: { at: "a.internal-link.is-unresolved" },
		live: { at: ".cm-hmd-internal-link .is-unresolved", on: ".cm-underline" },
		props: [...textProps, "opacity", "decoration"],
	},
	{
		id: "external-link",
		reading: { at: "a.external-link" },
		live: { at: ".cm-link:not(.cm-hmd-footnote)", on: ".cm-underline" },
		props: [...textProps, "decoration"],
	},
	{
		id: "internal-link-hover",
		hover: true,
		reading: { at: "a.internal-link:not(.is-unresolved):hover" },
		live: {
			at: ".cm-hmd-internal-link:not(:has(.is-unresolved)):hover",
			on: ".cm-underline",
		},
		props: ["color", "decoration", "underlines"],
	},
	{
		id: "external-link-hover",
		hover: true,
		reading: { at: "a.external-link:hover" },
		live: { at: ".cm-link:not(.cm-hmd-footnote):hover", on: ".cm-underline" },
		props: ["color", "decoration", "underlines"],
	},
	{
		id: "external-link-icon",
		reading: { at: "a.external-link" },
		live: { at: ".cm-url.external-link" },
		props: [
			"background-image",
			"background-size",
			"background-position",
			"padding-right",
		],
	},
	{
		id: "tag",
		reading: { at: "a.tag" },
		live: { at: ".cm-hashtag-begin", more: ".cm-hashtag-end" },
		props: [
			...textProps,
			...borderProps,
			"background-color",
			"border-radius",
			"padding-left",
			"padding-right",
			"height",
			"decoration",
		],
	},
	{
		id: "footnote-ref",
		reading: { at: "sup.footnote-ref", on: "a" },
		live: { at: ".cm-footref.cm-formatting-link-start", more: ".cm-footref" },
		props: [...textProps, "decoration", "text"],
	},
	{
		id: "footnote-ref-raise",
		reading: { at: "sup.footnote-ref" },
		live: { at: ".cm-footref.cm-formatting-link-start", more: ".cm-footref" },
		props: ["vertical-align", "line-height", "position"],
	},
	{
		id: "list-item",
		reading: { at: "ul > li:not(.task-list-item), ol > li" },
		live: {
			at: ".HyperMD-list-line:not(.HyperMD-task-line)",
			on: '[class*="cm-list-"]:not(.cm-formatting)',
		},
		props: ["color", "text-x"],
	},
	{
		id: "list-bullet",
		reading: {
			at: "li:not(.task-list-item) > .list-bullet",
			pseudo: "::after",
		},
		live: { at: ".cm-formatting-list-ul .list-bullet", pseudo: "::after" },
		props: ["width", "height", "background-color", "border-radius"],
	},
	{
		id: "list-number",
		reading: { at: "ol > li", pseudo: "::marker" },
		live: { at: ".list-number" },
		props: [...textProps, "font-variant-numeric"],
	},
	{
		id: "task-open",
		...inBoth("input.task-list-item-checkbox:not(:checked)"),
		props: [
			...borderProps,
			"background-color",
			"border-radius",
			"width",
			"height",
			"x",
		],
	},
	{
		id: "task-done",
		...inBoth("input.task-list-item-checkbox:checked"),
		props: [
			...borderProps,
			"background-color",
			"border-radius",
			"width",
			"height",
			"x",
		],
	},
	{
		id: "task-done-mark",
		reading: { at: "input.task-list-item-checkbox:checked", pseudo: "::after" },
		live: { at: "input.task-list-item-checkbox:checked", pseudo: "::after" },
		props: ["background-color", "mask-image", "width", "height"],
	},
	{
		id: "task-done-text",
		reading: { at: "li.task-list-item.is-checked" },
		live: {
			at: '.HyperMD-task-line:is([data-task="x"], [data-task="X"])',
			on: '[class*="cm-list-"]',
		},
		props: ["color", "decoration", "text-x"],
	},
	{
		id: "blockquote",
		reading: { at: ":not(blockquote) > blockquote" },
		live: { at: quoteStart, more: ".HyperMD-quote" },
		props: [
			"border-top",
			"border-right",
			"border-bottom",
			"background-color",
			"background-image",
			"border-radius",
		],
	},
	{
		id: "blockquote-rule",
		reading: { at: ":not(blockquote) > blockquote" },
		live: { at: quoteStart, more: ".HyperMD-quote", pseudo: "::before" },
		props: ["border-left", "x"],
	},
	{
		id: "blockquote-text",
		reading: { at: ":not(blockquote) > blockquote > p" },
		live: { at: ".HyperMD-quote-1 > .cm-quote:not(.cm-formatting)" },
		props: [...textProps, "line-height", "text-x", "wrap-x"],
	},
	{
		id: "nested-quote-rule",
		reading: { at: "blockquote blockquote" },
		live: { at: ".cm-blockquote-border", pseudo: "::before" },
		props: ["border-left", "x"],
	},
	{
		id: "nested-quote-text",
		reading: { at: "blockquote blockquote > p" },
		live: { at: ".HyperMD-quote-2 > .cm-quote-2:not(.cm-formatting)" },
		props: [...textProps, "line-height", "text-x", "wrap-x"],
	},
	{
		id: "divider",
		reading: { at: "hr:not(.footnotes hr)" },
		live: { at: ".cm-line.hr > hr" },
		props: [
			...borderProps,
			"background-color",
			"background-image",
			"background-size",
			"background-position",
			"background-repeat",
			"width",
			"height",
			"x",
		],
	},
	{
		id: "footnote-separator",
		...inBoth(".footnotes hr"),
		nested: true,
		props: [],
	},
	{
		id: "code-block",
		reading: { at: "pre:not(.frontmatter)" },
		live: { at: codeStart, more: ".HyperMD-codeblock" },
		props: [...frameProps, "height"],
	},
	{
		id: "code-text",
		reading: { at: "pre:not(.frontmatter) > code" },
		live: { at: `${codeStart} + ${codeLine}`, more: codeLine },
		props: [...textProps, "line-height", "tab-size", "text-x"],
	},
	{
		id: "code-label",
		...inBoth(".code-block-flair"),
		props: [],
	},
	{
		id: "table",
		reading: { at: "table" },
		live: { at: ".cm-table-widget table" },
		props: [
			"font-size",
			"font-variant-numeric",
			"border-collapse",
			"width",
			"x",
			"right",
		],
	},
	{
		id: "table-head",
		reading: { at: "th" },
		live: { at: ".cm-table-widget th" },
		props: [
			...textProps,
			...borderProps,
			"background-color",
			"text-align",
			"text-inset",
			"height",
		],
	},
	{
		id: "table-cell",
		reading: { at: "td" },
		live: { at: ".cm-table-widget td" },
		props: [
			...textProps,
			...borderProps,
			"background-color",
			"text-align",
			"text-inset",
			"height",
		],
	},
	{
		id: "callout",
		reading: { at: ".callout" },
		live: { at: ".cm-callout .callout" },
		props: [
			...frameProps,
			"padding-top",
			"padding-right",
			"padding-bottom",
			"padding-left",
		],
	},
	{
		id: "callout-title",
		...inBoth(".callout > .callout-title"),
		nested: true,
		props: [...textProps, "letter-spacing", "text-x"],
	},
	{
		id: "callout-text",
		...inBoth(".callout > .callout-content > p"),
		nested: true,
		props: [...textProps, "line-height", "text-x"],
	},
	{
		id: "embed",
		...inBoth(".internal-embed.markdown-embed"),
		props: [...frameProps, "padding-left", "padding-right"],
	},
	{
		id: "embed-title",
		...inBoth(".internal-embed > .markdown-embed-title"),
		nested: true,
		props: [...textProps, "text-align", "text-x"],
	},
];

const pairDiffs: PairDiff[] = [
	{
		pair: "h2-rule",
		prop: "content",
		reason:
			"the rule needs the heading to be a flex row, and an editor line cannot be one",
	},
	{
		pair: "footnote-ref",
		prop: "text",
		reason: "the editor shows the reference as it was typed",
	},
	...[
		["list-item", "text-x"],
		["task-open", "x"],
		["task-done", "x"],
		["task-done-text", "text-x"],
	].map(([pair, prop]) => ({
		pair,
		prop,
		reason:
			"the editor sets an item after its marker and the spaces typed before it, at Obsidian's own offsets",
	})),
	{
		pair: "code-label",
		prop: "count",
		reason:
			"the editor names a block's language where reading view shows only the code",
	},
	{
		pair: "footnote-separator",
		prop: "count",
		reason:
			"the editor keeps a footnote where it was written, so it draws no footnote section",
	},
	{
		pair: "code-token",
		prop: "no-mode",
		reason: "CodeMirror has no mode for the language",
	},
	{
		pair: "code-token",
		prop: "punctuation|plain",
		reason:
			"CodeMirror gives brackets and separators no class, so they take the code colour",
	},
	{
		pair: "code-token",
		prop: "operator|plain",
		reason:
			"CodeMirror gives this operator no class, so it takes the code colour",
	},
	{
		pair: "code-token",
		prop: "plain|def",
		reason:
			"CodeMirror marks every name a statement defines, Prism only a function's",
	},
	{
		pair: "code-token",
		prop: "function|property",
		reason:
			"Prism reads a called member as a function, CodeMirror as a property",
	},
	{
		pair: "code-token",
		prop: "boolean|atom",
		reason:
			"CodeMirror gives a literal the class of a yaml key, which is set in the key's ink",
	},
];

const installPairs = (page: Page) =>
	page.evaluate(() => {
		const w = window;
		const parse = w.__wgParse;
		const leaf = ".workspace-leaf.mod-active";
		const rootOf = (view: string) =>
			document.querySelector(
				view === "live"
					? `${leaf} .markdown-source-view.is-live-preview`
					: `${leaf} .markdown-reading-view`,
			) as HTMLElement;
		const px = (n: number) => `${Math.round(n * 100) / 100 || 0}px`;
		const colour = (css: string) => {
			const [r, g, b, a] = parse(css);
			if (a === 0) return "transparent";
			const hex = `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
			return a === 1 ? hex : `${hex} ${Math.round(a * 100)}%`;
		};
		const tidy = (value: string) =>
			value.replace(/(rgba?|color|oklch|hsl)\([^()]*\)/g, (c) => colour(c));
		const side = (cs: CSSStyleDeclaration, name: string) => {
			const width = Number.parseFloat(cs.getPropertyValue(`${name}-width`));
			const style = cs.getPropertyValue(`${name}-style`);
			const c = colour(cs.getPropertyValue(`${name}-color`));
			return !width ||
				style === "none" ||
				style === "hidden" ||
				c === "transparent"
				? "none"
				: `${px(width)} ${style} ${c}`;
		};
		const firstText = (el: Element): DOMRect | null => {
			const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
			for (let n = walk.nextNode(); n; n = walk.nextNode()) {
				const at = (n.textContent ?? "").search(/\S/);
				if (at < 0 || !n.parentElement?.checkVisibility()) continue;
				const range = document.createRange();
				range.setStart(n, at);
				range.setEnd(n, at + 1);
				const rect = range.getClientRects()[0];
				if (rect && rect.width > 0) return rect;
			}
			return null;
		};
		const decoration = (el: Element, root: Element) => {
			for (let e: Element | null = el; e && e !== root; e = e.parentElement) {
				const cs = getComputedStyle(e);
				if (cs.textDecorationLine === "none") continue;
				const under = cs.textDecorationLine.includes("underline");
				return [
					cs.textDecorationLine,
					cs.textDecorationStyle,
					colour(cs.textDecorationColor),
					cs.textDecorationThickness,
					...(under ? [`offset ${cs.textUnderlineOffset}`] : []),
				].join(" ");
			}
			return "none";
		};
		const strike = (el: Element, root: Element) => {
			const cs = getComputedStyle(el);
			const drawn = /^linear-gradient\((.+?\)), /.exec(cs.backgroundImage);
			if (drawn)
				return `${colour(drawn[1])} ${cs.backgroundSize.split(" ")[1] ?? ""}`;
			const line = decoration(el, root).split(" ");
			return line[0] === "line-through" ? `${line[2]} ${line[3]}` : "none";
		};
		const visible = (el: Element, root: Element) => {
			const r = el.getBoundingClientRect();
			let left = r.left;
			let right = r.right;
			for (let e = el.parentElement; e && e !== root; e = e.parentElement) {
				const cs = getComputedStyle(e);
				const cut = /^inset\(([^)]+)\)/.exec(cs.clipPath);
				if (cs.overflowX === "visible" && !cut) continue;
				const [, end = "0", , start = end] = (cut?.[1] ?? "0").split(" ");
				const box = e.getBoundingClientRect();
				left = Math.max(left, box.left + Number.parseFloat(start));
				right = Math.min(right, box.right - Number.parseFloat(end));
			}
			return { left, right };
		};
		const first = [
			"border-left",
			"padding-left",
			"x",
			"text-x",
			"wrap-x",
			"text-inset",
		];
		const last = ["border-right", "padding-right", "right"];
		const top = ["border-top", "padding-top"];
		const bottom = ["border-bottom", "padding-bottom"];
		w.__wgPairs = (view: string, rows: readonly PairRow[]) => {
			const root = rootOf(view);
			const column = root.querySelector(
				view === "live" ? ".cm-content" : ".markdown-preview-sizer",
			) as HTMLElement;
			const cc = getComputedStyle(column);
			const edge = column.getBoundingClientRect();
			const colLeft = edge.left + Number.parseFloat(cc.paddingLeft);
			const colRight = edge.right - Number.parseFloat(cc.paddingRight);
			const read = (el: Element, pseudo: string | undefined, prop: string) => {
				const cs = getComputedStyle(el, pseudo);
				if (/^border-(top|right|bottom|left)$/.test(prop))
					return side(cs, prop);
				if (prop === "decoration") return decoration(el, root);
				if (prop === "underlines") {
					let lines = 0;
					for (let e: Element | null = el; e && e !== root; e = e.parentElement)
						if (getComputedStyle(e).textDecorationLine.includes("underline"))
							lines++;
					return String(lines);
				}
				if (prop === "strike") return strike(el, root);
				if (prop === "x") {
					if (!pseudo) return px(visible(el, root).left - colLeft);
					if (cs.position !== "absolute") return "in flow";
					let block = el;
					while (getComputedStyle(block).position === "static")
						block = block.parentElement as Element;
					return px(
						block.getBoundingClientRect().left +
							Number.parseFloat(cs.left) -
							colLeft,
					);
				}
				if (prop === "right") return px(visible(el, root).right - colRight);
				if (prop === "wrap-x") {
					const range = document.createRange();
					range.selectNodeContents(el);
					const rects = [...range.getClientRects()].filter((r) => r.width > 0);
					const lowest = Math.max(...rects.map((r) => r.top));
					const line = rects.filter((r) => r.top > lowest - 2);
					return rects.length === 0
						? "no text"
						: px(Math.min(...line.map((r) => r.left)) - colLeft);
				}
				if (prop === "text-x" || prop === "text-inset") {
					const rect = firstText(el);
					if (!rect) return "no text";
					return px(
						rect.left -
							(prop === "text-x" ? colLeft : el.getBoundingClientRect().left),
					);
				}
				if (pseudo && (prop === "width" || prop === "height"))
					return cs.content === "none"
						? "none"
						: tidy(cs.getPropertyValue(prop));
				return tidy(cs.getPropertyValue(prop));
			};
			const out: Record<string, PairItem[]> = {};
			for (const row of rows) {
				const { at, more, on, pseudo } = row.probe;
				const heads = [...root.querySelectorAll(at)].filter(
					(el) =>
						el.checkVisibility() &&
						(row.nested ||
							!el.parentElement?.closest(
								".internal-embed, .callout, .footnotes, .mod-header, .mod-footer, .metadata-container",
							)),
				);
				out[row.id] = heads.map((head) => {
					const pieces = [head];
					if (more)
						for (
							let e = head.nextElementSibling;
							e && (e.matches(more) || e.matches("img.cm-widgetBuffer"));
							e = e.nextElementSibling
						)
							if (e.matches(more)) pieces.push(e);
					const carriers = pieces.flatMap((p) => {
						const c = on ? p.querySelector(on) : p;
						return c ? [c] : [];
					});
					const stacked =
						carriers.length > 1 &&
						carriers[1].getBoundingClientRect().top >=
							carriers[0].getBoundingClientRect().bottom - 1;
					const values: Record<string, string> = {};
					for (const prop of row.props) {
						if (carriers.length === 0) {
							values[prop] = `no ${on}`;
							continue;
						}
						if (prop === "text") {
							values[prop] = carriers.map((c) => c.textContent).join("");
							continue;
						}
						if (!pseudo && (prop === "width" || prop === "height")) {
							const boxes = carriers.map((c) => c.getBoundingClientRect());
							const span = (a: "left" | "top", b: "right" | "bottom") =>
								Math.max(...boxes.map((r) => r[b])) -
								Math.min(...boxes.map((r) => r[a]));
							values[prop] = px(
								prop === "width"
									? span("left", "right")
									: span("top", "bottom"),
							);
							continue;
						}
						const picked = first.includes(prop)
							? [carriers[0]]
							: last.includes(prop)
								? [carriers[carriers.length - 1]]
								: stacked && top.includes(prop)
									? [carriers[0]]
									: stacked && bottom.includes(prop)
										? [carriers[carriers.length - 1]]
										: carriers;
						values[prop] = [
							...new Set(picked.map((c) => read(c, pseudo, prop))),
						].join(" / ");
					}
					const label = pieces
						.map((p) => p.textContent ?? "")
						.join("")
						.replace(/\s+/g, " ")
						.trim()
						.slice(0, 24);
					return { label, values };
				});
			}
			return out;
		};
		w.__wgCode = (view: string) => {
			const root = rootOf(view);
			const ignored = [
				"token",
				"cm-hmd-codeblock",
				"cm-indent",
				"cm-indent-spacing",
			];
			const blocks: Element[][] =
				view === "live"
					? [
							...root.querySelectorAll(
								".cm-content > .HyperMD-codeblock-begin",
							),
						].map((begin) => {
							const lines: Element[] = [];
							for (
								let e = begin.nextElementSibling;
								e && !e.matches(".HyperMD-codeblock-end");
								e = e.nextElementSibling
							)
								lines.push(e);
							return lines;
						})
					: [...root.querySelectorAll("pre:not(.frontmatter) > code")]
							.filter(
								(c) =>
									c.checkVisibility() &&
									!c.closest(".internal-embed, .callout"),
							)
							.map((c) => [c]);
			return blocks.map((lines) => {
				let text = "";
				const spans: CodeSpan[] = [];
				lines.forEach((line, i) => {
					if (i > 0) text += "\n";
					const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
					for (let n = walk.nextNode(); n; n = walk.nextNode()) {
						const holder = n.parentElement as Element;
						if (holder.closest("button, .cm-fold-indicator, .code-block-flair"))
							continue;
						let kinds: string[] = [];
						for (
							let e: Element = holder;
							e !== line && kinds.length === 0;
							e = e.parentElement as Element
						)
							kinds = [...e.classList].filter((c) => !ignored.includes(c));
						const cs = getComputedStyle(holder);
						text += n.textContent ?? "";
						spans.push({
							to: text.length,
							kind:
								kinds
									.map((c) => c.replace(/^cm-/, ""))
									.sort()
									.join(".") || "plain",
							style: [colour(cs.color), cs.fontWeight, cs.fontStyle].join(" "),
						});
					}
				});
				const code = lines[0]?.closest("code");
				const language =
					[...(code?.classList ?? [])]
						.find((c) => c.startsWith("language-"))
						?.slice(9) ?? "";
				return { language, text: text.replace(/\n+$/, ""), spans };
			});
		};
	});

async function showWhole(
	page: Page,
	view: View,
	width: number,
	height: number,
): Promise<void> {
	const whole = () =>
		page.evaluate((view) => {
			const active = window.app.workspace.activeLeaf.view;
			if (view === "live") {
				const cm = active.editor.cm;
				cm.scrollDOM.scrollTop = 0;
				return cm.viewport.from === 0 && cm.viewport.to === cm.state.doc.length;
			}
			const renderer = active.previewMode.renderer;
			renderer.previewEl.scrollTop = 0;
			return renderer.sections.every((section) => section.el.isConnected);
		}, view);
	for (let tall = height; ; tall *= 2) {
		if (await whole()) {
			await page.waitForTimeout(400);
			if (await whole()) return;
		}
		if (tall > 40000) fail(`the note is too long to show whole in ${view}`);
		await page.setViewportSize({ width, height: tall * 2 });
		await page.waitForTimeout(400);
	}
}

const pxValue = /^-?[\d.]+px$/;
const measuredProps = [
	"x",
	"right",
	"text-x",
	"wrap-x",
	"text-inset",
	"width",
	"height",
];
const sameValue = (prop: string, a: string, b: string) =>
	a === b ||
	(pxValue.test(a) &&
		pxValue.test(b) &&
		Math.abs(Number.parseFloat(a) - Number.parseFloat(b)) <=
			(measuredProps.includes(prop) ? 0.5 : 0.01));

type PairFault = { prop: string; reading: string; live: string };
type PairResult = {
	pair: string;
	label: string;
	count: number;
	props: number;
	faults: PairFault[];
};

function codeFaults(reading: CodeBlock[], live: CodeBlock[]): PairResult[] {
	const results: PairResult[] = [];
	const result = (label: string, props: number, faults: PairFault[]) =>
		results.push({ pair: "code-token", label, count: 1, props, faults });
	if (reading.length !== live.length)
		result("", 0, [
			{
				prop: "count",
				reading: String(reading.length),
				live: String(live.length),
			},
		]);
	reading.slice(0, live.length).forEach((r, index) => {
		const l = live[index];
		if (r.text !== l.text) {
			result(r.language, 0, [
				{
					prop: "text",
					reading: JSON.stringify(r.text),
					live: JSON.stringify(l.text),
				},
			]);
			return;
		}
		if (
			l.spans.every((s) => s.kind === "plain") &&
			r.spans.some((s) => s.kind !== "plain")
		) {
			result(r.language, 0, [
				{ prop: "no-mode", reading: "highlighted", live: "plain" },
			]);
			return;
		}
		const seen = new Map<string, { sample: string; fault: PairFault | null }>();
		let ri = 0;
		let li = 0;
		let open = "";
		for (let i = 0; i < r.text.length; i++) {
			while (r.spans[ri].to <= i) ri++;
			while (l.spans[li].to <= i) li++;
			const [a, b] = [r.spans[ri], l.spans[li]];
			const key = [a.kind, b.kind, a.style, b.style].join("|");
			const entry = seen.get(key);
			if (/\s/.test(r.text[i])) open = "";
			else if (!entry) {
				seen.set(key, {
					sample: r.text[i],
					fault:
						a.style === b.style
							? null
							: {
									prop: `${a.kind}|${b.kind}`,
									reading: a.style,
									live: b.style,
								},
				});
				open = key;
			} else if (open === key) entry.sample += r.text[i];
			else open = "";
		}
		for (const [key, { sample, fault }] of seen) {
			const [a, b] = key.split("|");
			result(
				`${r.language} ${a} as ${b} ${JSON.stringify(sample)}`,
				1,
				fault ? [fault] : [],
			);
		}
	});
	return results;
}

async function checkPairs(args: string[]): Promise<void> {
	const { values } = parseArgs({
		args,
		options: {
			run: runOption,
			scheme: { type: "string", default: "light" },
			note: { type: "string", default: "pairs" },
			mobile: { type: "boolean", default: false },
		},
	});
	const scheme = parseScheme(values.scheme);
	const { mobile, width, height } = screenFor(values.mobile);
	const suffix = mobile ? `${scheme}-mobile` : scheme;
	const state = requireLive(values.run);
	const before = vaultFiles(state.vault);
	const { browser, page } = await connect(state);
	const found = {} as Record<View, Record<string, PairItem[]>>;
	const code = {} as Record<View, CodeBlock[]>;
	let undone: string[] = [];
	try {
		for (const view of ["reading", "live"] as const) {
			const prepared = await prepare(page, {
				width,
				height,
				mobile,
				note: values.note,
				view,
				scheme,
				open: "none",
				hideRight: true,
			});
			if ("error" in prepared) fail(prepared.error);
			if (view === "live") {
				const parked = await page.evaluate(() => {
					const editor = window.app.workspace.activeLeaf.view.editor;
					const line = editor.lastLine();
					editor.setCursor({ line, ch: 0 });
					return editor.getLine(line);
				});
				if (parked.trim() !== "")
					fail(
						"the note's last line is not empty, so the caret has no place outside its marks",
					);
			}
			await page.waitForTimeout(400);
			await showWhole(page, view, width, height);
			await page.mouse.move(0, 0);
			await page.evaluate(() => document.fonts.ready);
			await page.waitForTimeout(800);
			await installPaint(page);
			await installPairs(page);
			found[view] = await page.evaluate(
				([view, rows]) => window.__wgPairs(view, rows),
				[
					view,
					pairs.map((p) => ({
						id: p.id,
						probe: p[view],
						props: p.props,
						nested: p.nested,
					})),
				] as const,
			);
			for (const row of pairs.filter((p) => p.hover)) {
				const probe = row[view];
				const root = view === "live" ? live : reading;
				const at = `${root} ${probe.at.replaceAll(":hover", "")}`;
				const target = page
					.locator(probe.on ? `${at} ${probe.on}` : at)
					.first();
				if ((await target.count()) === 0) continue;
				for (let tries = 0; tries < 3; tries++) {
					await page.mouse.move(0, 0);
					await target.hover();
					await page.waitForTimeout(300);
					if (await page.locator(`${root} ${probe.at}`).count()) break;
				}
				const hovered = await page.evaluate(
					([view, rows]) => window.__wgPairs(view, rows),
					[
						view,
						[
							{
								id: row.id,
								probe: row[view],
								props: row.props,
								nested: row.nested,
							},
						],
					] as const,
				);
				found[view][row.id] = hovered[row.id];
				await page.mouse.move(0, 0);
			}
			code[view] = await page.evaluate((view) => window.__wgCode(view), view);
		}
	} finally {
		undone = await restoreVault(page, state.vault, before);
	}
	await page.setViewportSize({ width, height });
	await page.keyboard.press("Escape");
	const thrown = await leave(state, browser, page);

	const results: PairResult[] = [];
	for (const row of pairs) {
		const r = found.reading[row.id];
		const l = found.live[row.id];
		if (r.length !== l.length || r.length === 0)
			results.push({
				pair: row.id,
				label: "",
				count: 1,
				props: 0,
				faults: [
					{ prop: "count", reading: String(r.length), live: String(l.length) },
				],
			});
		const merged = new Map<string, PairResult>();
		r.slice(0, l.length).forEach((item, i) => {
			const faults = row.props.flatMap((prop) =>
				sameValue(prop, item.values[prop], l[i].values[prop])
					? []
					: [{ prop, reading: item.values[prop], live: l[i].values[prop] }],
			);
			const key = JSON.stringify(faults);
			const group = merged.get(key);
			if (group) group.count++;
			else
				merged.set(key, {
					pair: row.id,
					label: item.label ? JSON.stringify(item.label) : "",
					count: 1,
					props: row.props.length,
					faults,
				});
		});
		results.push(...merged.values());
	}
	results.push(...codeFaults(code.reading, code.live));

	const lines: string[] = [];
	let failed = 0;
	for (const result of results) {
		const name = [
			result.pair,
			...(result.count > 1 ? [`x${result.count}`] : []),
			...(result.label ? [result.label] : []),
		].join(" ");
		const say = (f: PairFault) =>
			`${f.prop} reading ${f.reading}, live ${f.live}`;
		const reasonFor = (f: PairFault) =>
			pairDiffs.find((d) => d.pair === result.pair && d.prop === f.prop)
				?.reason;
		const declared = result.faults.filter((f) => reasonFor(f) !== undefined);
		const faults = result.faults.filter((f) => reasonFor(f) === undefined);
		for (const f of declared)
			lines.push(`diff ${name}: ${say(f)} (${reasonFor(f)})`);
		if (faults.length > 0) {
			failed++;
			lines.push(`FAIL ${name}: ${faults.map(say).join("; ")}`);
		} else if (declared.length === 0)
			lines.push(`ok   ${name}: ${result.props} properties`);
	}
	for (const line of undone) console.log(`VAULT ${line}`);
	const path = join(state.runDir, `pairs-${suffix}.json`);
	writeFileSync(path, JSON.stringify({ found, code, results }, null, 2));
	failed += thrown.length;
	console.log(lines.join("\n"));
	console.log(`REPORT ${path}`);
	console.log(failed === 0 ? "PAIRS ok" : `PAIRS fail ${failed}`);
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
