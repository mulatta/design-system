import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { compare } from "./compare.ts";
import { editcheck } from "./editcheck.ts";
import { checkJoins } from "./joins.ts";
import { layers } from "./layers.ts";
import { doctor, launch, stop, sync } from "./lifecycle.ts";
import { checkPairs } from "./pairs.ts";
import {
	connect,
	fail,
	leave,
	type Prepare,
	parseScheme,
	prepare,
	requireLive,
	restoreVault,
	runOption,
	screenFor,
	vaultFiles,
} from "./run.ts";
import { seqcheck } from "./seqcheck.ts";
import { shot } from "./shot.ts";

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
