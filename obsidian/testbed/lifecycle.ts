import { spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { createServer } from "node:net";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildTheme } from "../theme/build.ts";
import {
	alive,
	cdpVersion,
	conceal,
	connect,
	fail,
	installPlugins,
	installStyles,
	pageErrors,
	parseScheme,
	pluginDir,
	pluginFiles,
	type RunState,
	readState,
	repo,
	requireLive,
	runDirFor,
	runOption,
	startPlugins,
	teardown,
} from "./run.ts";

const testbed = dirname(fileURLToPath(import.meta.url));

function freePort(): Promise<number> {
	return new Promise((done, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address ? address.port : 0;
			server.close(() => done(port));
		});
	});
}

function frontmatterWithClasses(note: string, classes: string[]): string {
	if (classes.length === 0) return note;
	const list = classes.map((c) => `  - ${c}`).join("\n");
	if (note.startsWith("---\n"))
		return note.replace("---\n", `---\ncssclasses:\n${list}\n`);
	return `---\ncssclasses:\n${list}\n---\n\n${note}`;
}

function installCurrent(state: RunState): boolean {
	const installed = (path: string) =>
		existsSync(path) ? readFileSync(path, "utf8") : "";
	if (
		state.theme === "wongoji" &&
		!installed(
			join(state.vault, ".obsidian", "themes", "Wongoji", "theme.css"),
		).includes(buildTheme())
	)
		return false;
	if (
		!state.snippets.every((path) =>
			installed(
				join(state.vault, ".obsidian", "snippets", basename(path)),
			).startsWith(readFileSync(path, "utf8")),
		)
	)
		return false;
	return state.plugins.every(({ dir, id }) =>
		Object.entries(pluginFiles(dir).files).every(
			([name, text]) =>
				installed(join(pluginDir(state.vault, id), name)) === text,
		),
	);
}

export async function sync(args: string[]): Promise<void> {
	const { values } = parseArgs({
		args,
		options: { run: runOption },
	});
	const state = requireLive(values.run);
	if (
		state.theme !== "wongoji" &&
		state.snippets.length === 0 &&
		state.plugins.length === 0
	)
		fail("this run has no theme, snippet, or plugin to sync");
	const token = `sync-${Date.now()}`;
	installStyles(state.vault, state.theme, state.snippets, token);
	installPlugins(
		state.vault,
		state.plugins.map((p) => p.dir),
	);
	const { browser, page } = await connect(state);
	const expected = (state.theme === "wongoji" ? 1 : 0) + state.snippets.length;
	await page
		.waitForFunction(
			({ token, expected }) =>
				[...document.querySelectorAll("style")].filter((s) =>
					s.textContent?.includes(token),
				).length >= expected,
			{ token, expected },
			{ timeout: 15000, polling: 250 },
		)
		.catch(async () => {
			await browser.close();
			fail("Obsidian did not reload the synced CSS within 15 s");
		});
	await startPlugins(
		page,
		state.plugins.map((p) => p.id),
	).catch(async (error) => {
		await browser.close();
		fail(`Obsidian did not reload the synced plugins: ${error}`);
	});
	await page.evaluate(() => {
		window.__wgErrors.length = 0;
	});
	if (state.hidden) await conceal(page);
	await browser.close();
	console.log(`SYNCED run=${values.run} ${token}`);
}

export async function launch(args: string[]): Promise<void> {
	const { values } = parseArgs({
		args,
		options: {
			run: runOption,
			theme: { type: "string", default: "wongoji" },
			snippet: { type: "string", multiple: true, default: [] },
			plugin: { type: "string", multiple: true, default: [] },
			cssclass: { type: "string", multiple: true, default: [] },
			notes: { type: "string", default: join(testbed, "notes") },
			scheme: { type: "string", default: "light" },
			foreground: { type: "boolean", default: false },
			visible: { type: "boolean", default: false },
		},
	});
	const scheme = parseScheme(values.scheme);
	if (!existsSync(join(repo, "flake.nix")))
		fail("run from the repository root");
	const which = spawnSync("sh", ["-c", "command -v obsidian"], {
		encoding: "utf8",
	});
	if (!which.stdout.startsWith("/nix/store/"))
		fail("obsidian is not the devshell one; run inside `nix develop -c`");

	const runDir = runDirFor(values.run);
	const stateFile = join(runDir, "run.json");
	let oldPid: unknown;
	try {
		oldPid = Reflect.get(
			Object(JSON.parse(readFileSync(stateFile, "utf8"))),
			"pid",
		);
	} catch {}
	if (typeof oldPid === "number" && alive(oldPid))
		fail(
			`run "${values.run}" is already live (pid ${oldPid}); stop it or pick another --run`,
		);
	const vault = join(runDir, "vault");
	const data = join(runDir, "data");
	rmSync(vault, { recursive: true, force: true });
	rmSync(data, { recursive: true, force: true });
	mkdirSync(join(vault, ".obsidian"), { recursive: true });
	mkdirSync(data, { recursive: true });
	mkdirSync(join(runDir, "shots"), { recursive: true });

	for (const name of readdirSync(values.notes, { recursive: true })
		.map(String)
		.filter((n) => n.endsWith(".md"))) {
		const text = readFileSync(join(values.notes, name), "utf8");
		mkdirSync(dirname(join(vault, name)), { recursive: true });
		writeFileSync(
			join(vault, name),
			frontmatterWithClasses(text, values.cssclass),
		);
	}

	const appearance: Record<string, unknown> = {
		theme: scheme === "dark" ? "obsidian" : "moonstone",
		enabledCssSnippets: [] as string[],
	};
	if (values.theme === "wongoji") appearance.cssTheme = "Wongoji";
	else if (values.theme !== "none")
		fail(`unknown --theme ${values.theme} (wongoji|none)`);
	const snippetPaths = values.snippet.map((path) => resolve(path));
	appearance.enabledCssSnippets = installStyles(
		vault,
		values.theme,
		snippetPaths,
		null,
	);
	const plugins = installPlugins(vault, values.plugin);
	writeFileSync(
		join(vault, ".obsidian", "appearance.json"),
		JSON.stringify(appearance, null, 2),
	);
	writeFileSync(
		join(data, "obsidian.json"),
		JSON.stringify({
			vaults: { verify: { path: vault, ts: Date.now(), open: true } },
			updateDisabled: true,
		}),
	);

	const port = await freePort();
	const log = openSync(join(runDir, "obsidian.log"), "a");
	writeSync(log, `--- launch ${new Date().toISOString()} ---\n`);
	const child = spawn(
		"obsidian",
		[`--remote-debugging-port=${port}`, `--user-data-dir=${data}`],
		{
			detached: true,
			stdio: values.foreground
				? ["ignore", "pipe", "pipe"]
				: ["ignore", log, log],
		},
	);
	if (child.pid === undefined) fail("obsidian did not start");
	if (values.foreground) {
		for (const stream of [process.stdout, process.stderr])
			stream.on("error", () => {});
		child.stdout?.on("data", (chunk: Buffer) => {
			writeSync(log, chunk);
			process.stdout.write(chunk);
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			writeSync(log, chunk);
			process.stderr.write(chunk);
		});
	} else {
		child.unref();
	}
	const state: RunState = {
		pid: child.pid,
		port,
		runDir,
		vault,
		theme: values.theme,
		snippets: snippetPaths,
		plugins,
		hidden: !values.foreground && !values.visible,
		startedAt: new Date().toISOString(),
	};
	writeFileSync(stateFile, JSON.stringify(state, null, 2));

	try {
		for (let i = 0; i < 160 && !(await cdpVersion(port)); i++)
			await new Promise((r) => setTimeout(r, 250));
		if (!(await cdpVersion(port)))
			throw new Error(`CDP never answered on ${port}`);
		const { browser, page } = await connect(state);
		if (state.hidden) await conceal(page);
		await page.waitForFunction(
			() => window.app?.workspace?.layoutReady === true,
			null,
			{ timeout: 60000 },
		);
		await startPlugins(
			page,
			plugins.map((p) => p.id),
		);
		if (state.hidden) await conceal(page);
		await browser.close();
	} catch (error) {
		teardown(values.run, state);
		fail(`launch failed: ${error}; see ${join(runDir, "obsidian.log")}`);
	}
	console.log(
		`READY run=${values.run} pid=${child.pid} port=${port} vault=${vault}`,
	);
	if (!values.foreground) return;
	console.log(
		"Obsidian's log follows. Ctrl+C, closing this terminal, or quitting Obsidian stops the run.",
	);
	const finish = (code: number) => {
		teardown(values.run, state);
		process.exit(code);
	};
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
		process.on(signal, () => finish(0));
	child.on("exit", (code) => finish(code ?? 0));
}

export async function doctor(args: string[]): Promise<void> {
	const { values } = parseArgs({
		args,
		options: { run: runOption },
	});
	const state = readState(values.run);
	const processAlive = alive(state.pid);
	const version = await cdpVersion(state.port);
	const cdp = version ? version["User-Agent"] : null;
	const inspect = async () => {
		const { browser, page } = await connect(state);
		const facts = await page.evaluate(() => {
			const app = window.app;
			return {
				layoutReady: app?.workspace?.layoutReady === true,
				vaultPath: app?.vault?.adapter?.basePath ?? null,
				cssTheme: app?.customCss?.theme ?? null,
				enabledSnippets: [...(app?.customCss?.enabledSnippets ?? [])],
				enabledPlugins: Object.keys(app?.plugins?.plugins ?? {}),
				scheme: document.body.classList.contains("theme-dark")
					? "dark"
					: "light",
				windowOpacity: window
					.require("@electron/remote")
					.getCurrentWindow()
					.getOpacity(),
				notes: app?.vault?.getMarkdownFiles?.().map((f) => f.path) ?? [],
			};
		});
		const errors = await pageErrors(page);
		await browser.close();
		return { ...facts, pageErrors: errors };
	};
	const seen = processAlive && version ? await inspect() : null;
	const current = installCurrent(state);
	const report = {
		run: values.run,
		pid: state.pid,
		processAlive,
		cdp,
		...seen,
		installCurrent: current,
	};
	const ok =
		processAlive &&
		typeof cdp === "string" &&
		cdp.includes("obsidian") &&
		seen?.layoutReady === true &&
		seen.vaultPath === state.vault &&
		(state.theme !== "wongoji" || seen.cssTheme === "Wongoji") &&
		state.plugins.every((p) => seen.enabledPlugins.includes(p.id)) &&
		seen.pageErrors.length === 0 &&
		current;
	console.log(JSON.stringify({ ok, ...report }, null, 2));
	if (!ok) process.exit(1);
}

export function stop(args: string[]): void {
	const { values } = parseArgs({
		args,
		options: { run: runOption },
	});
	teardown(values.run, readState(values.run));
}
