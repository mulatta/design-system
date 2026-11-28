import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import type { Page } from "playwright-core";
import { compare } from "./compare.ts";
import { editcheck } from "./editcheck.ts";
import { checkJoins } from "./joins.ts";
import { layers } from "./layers.ts";
import { doctor, launch, stop, sync } from "./lifecycle.ts";
import { checkPairs } from "./pairs.ts";
import {
	conceal,
	connect,
	fail,
	isPanel,
	leave,
	openPanel,
	type Panel,
	type Prepare,
	panels,
	parseScheme,
	prepare,
	requireLive,
	restoreVault,
	runOption,
	screenFor,
	scroller,
	settingsPage,
	vaultFiles,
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
