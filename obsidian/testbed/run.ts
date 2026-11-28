import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { buildSync } from "esbuild";
import { type Browser, chromium, type Page } from "playwright-core";
import { options as pluginBuild } from "../sequence-plugin/build.ts";
import { buildTheme } from "../theme/build.ts";

export const repo = process.cwd();
export const verifyRoot = join(repo, "build", "verify");

type InstalledPlugin = { dir: string; id: string };

export type RunState = {
	pid: number;
	port: number;
	runDir: string;
	vault: string;
	theme: string;
	snippets: string[];
	plugins: InstalledPlugin[];
	hidden: boolean;
	startedAt: string;
};

export const runOption = { type: "string", default: "agent" } as const;

export function fail(message: string): never {
	console.error(`error: ${message}`);
	process.exit(1);
}

export function runDirFor(run: string): string {
	return join(verifyRoot, run);
}

function jsonObject(text: string, file: string): object {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch (error) {
		fail(`${file} is not JSON: ${error}`);
	}
	if (typeof value !== "object" || value === null)
		fail(`${file} does not hold a JSON object`);
	return value;
}

function field<T>(
	o: object,
	key: string,
	is: (value: unknown) => value is T,
	file: string,
): T {
	const value: unknown = Reflect.get(o, key);
	if (!is(value))
		fail(`${file}: ${key} is ${JSON.stringify(value) ?? "missing"}`);
	return value;
}

const isNumber = (value: unknown): value is number => typeof value === "number";
const isString = (value: unknown): value is string => typeof value === "string";
const isBoolean = (value: unknown): value is boolean =>
	typeof value === "boolean";
const isStrings = (value: unknown): value is string[] =>
	Array.isArray(value) && value.every(isString);
const isPlugins = (value: unknown): value is InstalledPlugin[] =>
	Array.isArray(value) &&
	value.every(
		(p: unknown) =>
			isString(Reflect.get(Object(p), "dir")) &&
			isString(Reflect.get(Object(p), "id")),
	);

function parseRunState(text: string, file: string): RunState {
	const o = jsonObject(text, file);
	const take = <T>(key: string, is: (value: unknown) => value is T): T =>
		field(o, key, is, file);
	return {
		pid: take("pid", isNumber),
		port: take("port", isNumber),
		runDir: take("runDir", isString),
		vault: take("vault", isString),
		theme: take("theme", isString),
		snippets: take("snippets", isStrings),
		plugins: "plugins" in o ? take("plugins", isPlugins) : [],
		hidden: take("hidden", isBoolean),
		startedAt: take("startedAt", isString),
	};
}

export function readState(run: string): RunState {
	const file = join(runDirFor(run), "run.json");
	if (!existsSync(file))
		fail(`no run named "${run}" (missing ${file}); launch first`);
	return parseRunState(readFileSync(file, "utf8"), file);
}

export function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

export function requireLive(run: string): RunState {
	const state = readState(run);
	if (!alive(state.pid)) fail(`run "${run}" is not live; launch it again`);
	return state;
}

export async function cdpVersion(
	port: number,
): Promise<Record<string, string> | null> {
	try {
		const res = await fetch(`http://127.0.0.1:${port}/json/version`);
		return res.ok ? ((await res.json()) as Record<string, string>) : null;
	} catch {
		return null;
	}
}

const recordErrors = () => {
	const w = window;
	if (w.__wgErrors) return;
	const seen: string[] = [];
	w.__wgErrors = seen;
	const text = (v: unknown) =>
		v instanceof Error ? (v.stack ?? v.message) : String(v);
	window.addEventListener("error", (e) => {
		if (e.error != null) seen.push(`uncaught ${text(e.error)}`);
	});
	window.addEventListener("unhandledrejection", (e) =>
		seen.push(`unhandled rejection ${text(e.reason)}`),
	);
	const error = console.error;
	console.error = (...args: unknown[]) => {
		seen.push(`console.error ${args.map(text).join(" ")}`);
		error.apply(console, args);
	};
};

export const pageErrors = (page: Page): Promise<string[]> =>
	page.evaluate(() => [...(window.__wgErrors ?? [])]);

const seenAtConnect = new WeakMap<Page, number>();

export async function leave(
	state: RunState,
	browser: Browser,
	page: Page,
): Promise<string[]> {
	const thrown = (await pageErrors(page))
		.slice(seenAtConnect.get(page) ?? 0)
		.map((e) => e.split("\n")[0] ?? e);
	if (state.hidden) await conceal(page);
	await browser.close();
	for (const error of thrown) console.log(`PAGE ERROR ${error}`);
	return thrown;
}

export async function connect(
	state: RunState,
): Promise<{ browser: Browser; page: Page }> {
	const browser = await chromium.connectOverCDP(
		`http://127.0.0.1:${state.port}`,
	);
	const pages = () => browser.contexts().flatMap((c) => c.pages());
	for (let i = 0; i < 120; i++) {
		const page = pages().find((p) => p.url().startsWith("app://"));
		if (page) {
			await page.addInitScript(recordErrors);
			await page.evaluate(recordErrors);
			seenAtConnect.set(page, (await pageErrors(page)).length);
			return { browser, page };
		}
		await new Promise((r) => setTimeout(r, 250));
	}
	const open = pages().map((p) => p.url());
	await browser.close();
	fail(`no Obsidian window appeared; open pages: ${open.join(", ") || "none"}`);
}

export function installStyles(
	vault: string,
	theme: string,
	snippetPaths: string[],
	token: string | null,
): string[] {
	const stamp = token ? `\n/* ${token} */\n` : "";
	if (theme === "wongoji") {
		const fontsOut = process.env.WONGOJI_FONTS;
		if (!fontsOut) fail("WONGOJI_FONTS is unset; run inside `nix develop -c`");
		const dir = join(vault, ".obsidian", "themes", "Wongoji");
		mkdirSync(dir, { recursive: true });
		const fonts = readFileSync(
			join(fontsOut, "share", "design-system", "fonts.css"),
			"utf8",
		);
		const css = buildTheme();
		writeFileSync(join(dir, "theme.css"), `${fonts}${css}${stamp}`);
		cpSync(
			join(repo, "obsidian", "theme", "manifest.json"),
			join(dir, "manifest.json"),
		);
	}
	const names: string[] = [];
	if (snippetPaths.length > 0) {
		const dir = join(vault, ".obsidian", "snippets");
		mkdirSync(dir, { recursive: true });
		for (const path of snippetPaths) {
			const name = basename(path);
			writeFileSync(join(dir, name), `${readFileSync(path, "utf8")}${stamp}`);
			names.push(name.replace(/\.css$/, ""));
		}
	}
	return names;
}

export function pluginFiles(dir: string): {
	id: string;
	files: Record<string, string>;
} {
	const manifestPath = join(dir, "manifest.json");
	if (!existsSync(manifestPath))
		fail(`${dir} is not an Obsidian plugin: manifest.json is missing`);
	const manifest = readFileSync(manifestPath, "utf8");
	const id = field(
		jsonObject(manifest, manifestPath),
		"id",
		isString,
		manifestPath,
	);
	const [main] = buildSync({
		...pluginBuild,
		entryPoints: [join(dir, "src", "main.ts")],
		write: false,
	}).outputFiles;
	const files: Record<string, string> = {
		"manifest.json": manifest,
		"main.js": main.text,
	};
	const styles = join(dir, "styles.css");
	if (existsSync(styles)) files["styles.css"] = readFileSync(styles, "utf8");
	return { id, files };
}

export function pluginDir(vault: string, id: string): string {
	return join(vault, ".obsidian", "plugins", id);
}

export function installPlugins(
	vault: string,
	dirs: string[],
): InstalledPlugin[] {
	return dirs.map((source) => {
		const { id, files } = pluginFiles(source);
		const dir = pluginDir(vault, id);
		mkdirSync(dir, { recursive: true });
		for (const [name, text] of Object.entries(files))
			writeFileSync(join(dir, name), text);
		return { dir: resolve(source), id };
	});
}

export async function startPlugins(page: Page, ids: string[]): Promise<void> {
	if (ids.length === 0) return;
	await page.evaluate(async (ids) => {
		const plugins = window.app.plugins;
		await plugins.setEnable(true);
		await plugins.loadManifests();
		for (const id of ids) {
			await plugins.disablePlugin(id);
			await plugins.enablePluginAndSave(id);
		}
	}, ids);
	await page.waitForFunction(
		(ids) =>
			ids.every((id) => window.app.plugins.plugins[id]?._loaded === true),
		ids,
		{ timeout: 15000, polling: 250 },
	);
}

export async function conceal(page: Page): Promise<void> {
	await page.evaluate(() => {
		const remote = window.require("@electron/remote");
		for (const win of remote.BrowserWindow.getAllWindows()) {
			win.webContents.setBackgroundThrottling(false);
			win.setOpacity(0);
			win.setIgnoreMouseEvents(true);
			win.setFocusable(false);
			win.setAlwaysOnTop(true, "screen-saver");
			win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
			win.showInactive();
		}
	});
}

export type Prepare = {
	width: number;
	height: number;
	mobile: boolean;
	note: string | null;
	view: string;
	scheme: Scheme;
	open: string;
	hideRight: boolean;
};

export async function prepare(
	page: Page,
	o: Prepare,
): Promise<{ note: string } | { error: string }> {
	const { width, height } = o;
	await page.setViewportSize({ width, height });
	const isMobile = await page.evaluate(() => window.app.isMobile === true);
	if (isMobile !== o.mobile) {
		const before = await pageErrors(page);
		await Promise.all([
			page.waitForEvent("load", { timeout: 60000 }),
			page.evaluate((m) => {
				setTimeout(() => window.app.emulateMobile(m), 0);
			}, o.mobile),
		]);
		await page.waitForFunction(
			() => window.app?.workspace?.layoutReady === true,
			null,
			{
				timeout: 60000,
			},
		);
		await page.setViewportSize({ width, height });
		await page.evaluate(recordErrors);
		await page.evaluate((b) => {
			window.__wgErrors.unshift(...b);
		}, before);
	}
	await page.keyboard.press("Escape");
	return page
		.evaluate(async (o) => {
			const app = window.app;
			const files = app.vault
				.getMarkdownFiles()
				.sort((a, b) => a.path.localeCompare(b.path));
			const file = o.note
				? files.find(
						(f) =>
							f.basename === o.note ||
							f.path === o.note ||
							f.path === `${o.note}.md`,
					)
				: files[0];
			if (!file) return { error: `note not found: ${o.note}` };
			const explorer = app.workspace.getLeavesOfType("file-explorer")[0];
			if (app.isMobile) {
				for (const split of [app.workspace.leftSplit, app.workspace.rightSplit])
					if (split && !split.collapsed) {
						split.collapse();
						await new Promise((r) => setTimeout(r, 400));
					}
			} else if (explorer) await app.workspace.revealLeaf(explorer);
			const leaf = app.workspace.getLeaf(false);
			const mode = o.view === "reading" ? "preview" : "source";
			await leaf.openFile(file, {
				state: { mode, source: o.view === "source" },
			});
			if (file.path.includes("/") && !app.isMobile && explorer) {
				app.commands.executeCommandById("file-explorer:reveal-active-file");
				for (let i = 0; i < 40 && app.workspace.activeLeaf !== explorer; i++)
					await new Promise((r) => setTimeout(r, 25));
			}
			app.workspace.setActiveLeaf(leaf, { focus: true });
			const id = o.scheme === "dark" ? "obsidian" : "moonstone";
			if (typeof app.changeTheme === "function") app.changeTheme(id);
			else {
				document.body.classList.toggle("theme-dark", o.scheme === "dark");
				document.body.classList.toggle("theme-light", o.scheme !== "dark");
			}
			const right = document.querySelector(
				".workspace-split.mod-right-split",
			) as HTMLElement | null;
			if (right) right.style.display = o.hideRight ? "none" : "";
			return { note: file.path };
		}, o)
		.then(async (result) => {
			if ("note" in result) {
				if (!isPanel(o.open))
					fail(`unknown --open ${o.open} (${Object.keys(panels).join("|")})`);
				await openPanel(page, o.open);
			}
			return result;
		});
}

export const panels = {
	none: null,
	palette: { command: "command-palette:open", shown: ".prompt" },
	settings: { command: "app:open-settings", shown: null },
	search: {
		command: "global-search:open",
		shown: '.workspace-leaf-content[data-type="search"] input',
	},
} as const;

export type Panel = keyof typeof panels;

export function isPanel(value: string): value is Panel {
	return Object.hasOwn(panels, value);
}

export async function openPanel(page: Page, open: Panel): Promise<void> {
	const panel = panels[open];
	if (!panel) return;
	const shown = () =>
		page.evaluate(
			(s) => !!document.querySelector(s)?.checkVisibility(),
			panel.shown ?? "",
		);
	for (let attempt = 0; attempt < 3; attempt++) {
		await page.evaluate(
			(id) => window.app.commands.executeCommandById(id),
			panel.command,
		);
		if (!panel.shown) return;
		for (let i = 0; i < 10; i++) {
			if (await shown()) {
				await page.waitForTimeout(500);
				if (await shown()) return;
				break;
			}
			await page.waitForTimeout(100);
		}
	}
	fail(`--open ${open} did not show ${panel.shown}`);
}

export async function settingsPage(
	browser: Browser,
	page: Page,
): Promise<Page | null> {
	if (
		await page.evaluate(() => !!document.querySelector(".modal.mod-settings"))
	)
		return page;
	const pages = () => browser.contexts().flatMap((c) => c.pages());
	const isSettings = (p: Page) => p !== page && !p.url().startsWith("app://");
	let settings = pages().find(isSettings);
	for (let i = 0; i < 80 && !settings; i++) {
		await page.waitForTimeout(125);
		settings = pages().find(isSettings);
	}
	await settings?.waitForLoadState();
	return settings ?? null;
}

type Scheme = "light" | "dark";

export function parseScheme(value: string): Scheme {
	if (value === "light" || value === "dark") return value;
	fail(`--scheme must be light or dark, not ${value}`);
}

export type View = "reading" | "live";
export type Layout = "desktop" | "mobile";
export type Where = string | Partial<Record<View, string>>;

export const everywhere: Layout[] = ["desktop", "mobile"];
export const mobileOnly: Layout[] = ["mobile"];
export const leaf = ".workspace-leaf.mod-active";
export const reading = `${leaf} .markdown-reading-view`;
export const live = `${leaf} .markdown-source-view.is-live-preview`;
export const scroller = {
	reading: ".markdown-preview-view",
	live: ".cm-scroller",
} satisfies Record<View, string>;

export const runsOn = (row: { on?: Layout[] }, layout: Layout): boolean =>
	(row.on ?? ["desktop"]).includes(layout);

export const placed = <T extends { on?: Layout[] }>(
	rows: T[],
	where: (row: T) => Where,
	view: View,
	layout: Layout,
): { row: T; selector: string }[] =>
	rows.flatMap((row) => {
		const at = where(row);
		const selector = typeof at === "string" ? at : at[view];
		return selector !== undefined && runsOn(row, layout)
			? [{ row, selector }]
			: [];
	});

export function screenFor(mobile: boolean, size?: string) {
	const fallback = mobile ? "390x844" : "1440x900";
	const match = /^(\d+)x(\d+)$/.exec(size ?? fallback);
	if (!match) fail(`bad --size ${size} (WIDTHxHEIGHT, e.g. ${fallback})`);
	const layout: Layout = mobile ? "mobile" : "desktop";
	return { layout, mobile, width: Number(match[1]), height: Number(match[2]) };
}

function isView(value: string): value is View {
	return value === "reading" || value === "live";
}

export function placeFor(view: string, mobile: boolean, size?: string) {
	if (!isView(view)) fail(`unknown --view ${view} (reading|live)`);
	return {
		...screenFor(mobile, size),
		view,
		tag: mobile ? `${view}-mobile` : view,
	};
}

export const vaultFiles = (vault: string): Map<string, Buffer> =>
	new Map(
		readdirSync(vault, { recursive: true, encoding: "utf8" })
			.filter(
				(name) =>
					!name.startsWith(".obsidian") && statSync(join(vault, name)).isFile(),
			)
			.map((name) => [name, readFileSync(join(vault, name))]),
	);

export async function restoreVault(
	page: Page,
	vault: string,
	before: Map<string, Buffer>,
): Promise<string[]> {
	await page.evaluate(async () => {
		const app = window.app;
		for (const leaf of app.workspace.getLeavesOfType("markdown"))
			await leaf.view.save?.();
	});
	const now = vaultFiles(vault);
	const undone: string[] = [];
	for (const name of now.keys())
		if (!before.has(name)) {
			rmSync(join(vault, name));
			undone.push(`removed ${name}`);
		}
	for (const [name, content] of before)
		if (!now.get(name)?.equals(content)) {
			writeFileSync(join(vault, name), content);
			undone.push(`restored ${name}`);
		}
	return undone;
}

export function teardown(run: string, state: RunState): void {
	if (alive(state.pid)) {
		try {
			process.kill(-state.pid, "SIGTERM");
		} catch {
			process.kill(state.pid, "SIGTERM");
		}
	}
	for (let i = 0; i < 40 && alive(state.pid); i++) spawnSync("sleep", ["0.25"]);
	if (alive(state.pid)) {
		try {
			process.kill(-state.pid, "SIGKILL");
		} catch {
			process.kill(state.pid, "SIGKILL");
		}
	}
	rmSync(state.vault, { recursive: true, force: true });
	rmSync(join(state.runDir, "data"), { recursive: true, force: true });
	rmSync(join(state.runDir, "run.json"), { force: true });
	try {
		console.log(
			`STOPPED run=${run}; evidence kept in ${join(state.runDir, "shots")}`,
		);
	} catch {}
}
