import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Page } from "playwright-core";
import type { Box, Measured } from "./page.d.ts";
import {
	connect,
	everywhere,
	fail,
	installFind,
	type Layout,
	leaf,
	leave,
	live,
	mobileOnly,
	parseScheme,
	placed,
	placeFor,
	prepare,
	reading,
	requireLive,
	runOption,
	verifyRoot,
	type Where,
} from "./run.ts";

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

export async function compare(args: string[]): Promise<void> {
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
