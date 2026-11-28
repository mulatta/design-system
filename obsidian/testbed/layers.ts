import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Page } from "playwright-core";
import type { Rgba } from "./page.d.ts";
import {
	connect,
	everywhere,
	fail,
	hex,
	installFind,
	installPaint,
	type Layout,
	leaf,
	leave,
	live,
	mobileOnly,
	oklchL,
	parseScheme,
	placed,
	placeFor,
	prepare,
	reading,
	requireLive,
	runOption,
	scroller,
	verifyRoot,
	type Where,
} from "./run.ts";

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

export async function layers(args: string[]): Promise<void> {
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
