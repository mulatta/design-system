import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2] ?? ".";
const read = (path: string) => readFileSync(join(root, path), "utf8");
const problems: string[] = [];

type Lch = [number, number, number];

const linear = (c: number) => {
	const v = c / 255;
	return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};

function oklch(hex: string): Lch {
	const [r, g, b] = [1, 3, 5].map((i) =>
		linear(Number.parseInt(hex.slice(i, i + 2), 16)),
	) as [number, number, number];
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
	const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
	const h = (Math.atan2(bb, a) * 180) / Math.PI;
	return [
		0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
		Math.hypot(a, bb),
		h < 0 ? h + 360 : h,
	];
}

function frontmatter(): {
	colors: Map<string, string>;
	typography: Set<string>;
} {
	const text = read("DESIGN.md").split("\n---\n")[0] ?? "";
	const colors = new Map<string, string>();
	const typography = new Set<string>();
	let section = "";
	let scheme = "";
	for (const line of text.split("\n")) {
		const top = /^(\w[\w-]*):/.exec(line);
		if (top) {
			section = top[1] ?? "";
			continue;
		}
		const second = /^ {2}([\w-]+):\s*(.*)$/.exec(line);
		if (second) {
			const [, key = "", value = ""] = second;
			if (section === "typography") typography.add(key);
			if (section === "colors") scheme = value === "" ? key : "";
			continue;
		}
		const third = /^ {4}([\w-]+):\s*"(#[0-9a-fA-F]{6})"/.exec(line);
		if (third && section === "colors" && scheme)
			colors.set(`${scheme}.${third[1]}`, (third[2] ?? "").toLowerCase());
	}
	return { colors, typography };
}

function checkSidecar() {
	const { colors, typography } = frontmatter();
	if (colors.size === 0) problems.push("DESIGN.md: no colour tokens found");
	const sidecar = JSON.parse(read(".impeccable/design.json")) as {
		extensions: {
			colorMeta: Record<string, { canonical: string }>;
			typographyMeta: Record<string, unknown>;
		};
		components: { name: string; css?: string; html?: string }[];
	};
	const meta = sidecar.extensions.colorMeta;
	for (const [key, hex] of colors) {
		const entry = meta[key];
		if (!entry) {
			problems.push(`design.json: no colorMeta for ${key}`);
			continue;
		}
		const m = /oklch\(([\d.]+)% ([\d.]+) ([\d.]+)\)/.exec(entry.canonical);
		if (!m) {
			problems.push(
				`design.json: ${key} canonical ${entry.canonical} is not oklch`,
			);
			continue;
		}
		const [l, c, h] = oklch(hex);
		const [dl, dc] = [
			Math.abs(l * 100 - Number(m[1])),
			Math.abs(c - Number(m[2])),
		];
		const dh = Math.abs(((h - Number(m[3]) + 540) % 360) - 180);
		if (dl > 0.15 || dc > 0.002 || (c > 0.01 && dh > 1.5))
			problems.push(
				`design.json: ${key} canonical ${entry.canonical} does not match DESIGN.md ${hex} (oklch(${(l * 100).toFixed(1)}% ${c.toFixed(3)} ${h.toFixed(0)}))`,
			);
	}
	for (const key of Object.keys(meta))
		if (key.includes(".") && !colors.has(key))
			problems.push(`design.json: colorMeta ${key} is not a DESIGN.md token`);
	const typeMeta = new Set(Object.keys(sidecar.extensions.typographyMeta));
	for (const key of typography)
		if (!typeMeta.has(key))
			problems.push(`design.json: no typographyMeta for ${key}`);
	for (const key of typeMeta)
		if (!typography.has(key))
			problems.push(
				`design.json: typographyMeta ${key} is not a DESIGN.md token`,
			);
	const known = new Set(colors.values());
	const hexes = (where: string, text: string) => {
		for (const [hex] of text.matchAll(/#[0-9a-fA-F]{6}\b/g))
			if (!known.has(hex.toLowerCase()))
				problems.push(`${where}: ${hex} is not a DESIGN.md colour`);
	};
	for (const c of sidecar.components)
		hexes(
			`design.json component "${c.name}"`,
			`${c.css ?? ""} ${c.html ?? ""}`,
		);
	const briefs = ".impeccable/surfaces";
	for (const file of readdirSync(join(root, briefs)))
		if (file.endsWith(".md"))
			hexes(`${briefs}/${file}`, read(join(briefs, file)));
}

const harness = "obsidian/testbed";

function table(file: string, name: string): string[] {
	const source = read(`${harness}/${file}`);
	const start = source.indexOf(`\nconst ${name}`);
	if (start < 0) throw new Error(`${harness}/${file}: no table ${name}`);
	const end = source.indexOf("\n];", start);
	const body = source.slice(start, end);
	const ids = [...body.matchAll(/\bid: "([^"]+)"/g)].map((m) => m[1] ?? "");
	const numbered =
		/\.\.\.\[([\d, ]+)\]\.map\([\s\S]*?id: `([a-z-]*)\$\{n\}`/.exec(body);
	if (numbered)
		for (const n of (numbered[1] ?? "").split(","))
			ids.push(`${numbered[2]}${n.trim()}`);
	return ids;
}

function ticked(text: string): string[] {
	return [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1] ?? "");
}

function listAfter(text: string, phrase: string, where: string): string[] {
	const at = text.indexOf(phrase);
	if (at < 0) {
		problems.push(`${where}: no sentence starting "${phrase}"`);
		return [];
	}
	const end = text.indexOf(". ", at);
	const stop = text.indexOf(".\n", at);
	return ticked(text.slice(at, Math.min(...[end, stop].filter((i) => i > 0))));
}

function sameSet(
	where: string,
	kind: string,
	listed: string[],
	actual: string[],
) {
	const a = new Set(actual);
	const l = new Set(listed);
	for (const id of l)
		if (!a.has(id))
			problems.push(
				`${where}: lists ${kind} \`${id}\`, which ${harness} does not have`,
			);
	for (const id of a)
		if (!l.has(id)) problems.push(`${where}: does not list ${kind} \`${id}\``);
}

function checkMap() {
	const skill = ".agents/skills/verify-obsidian-theme";
	const features = `${skill}/features`;
	const files = readdirSync(join(root, features))
		.filter((f) => f.endsWith(".md"))
		.map((f) => `${features}/${f}`);
	const text = (path: string) => read(path);
	const tables = {
		row: table("editcheck.ts", "editChecks"),
		pair: table("pairs.ts", "pairs"),
		region: table("obsidian.ts", "regions"),
		part: table("obsidian.ts", "parts"),
		join: table("obsidian.ts", "joins"),
	};
	sameSet(
		`${skill}/SKILL.md`,
		"editcheck row",
		listAfter(text(`${skill}/SKILL.md`), "The rows are", `${skill}/SKILL.md`),
		tables.row,
	);
	sameSet(
		`${features}/editing-view.md`,
		"pairs row",
		listAfter(
			text(`${features}/editing-view.md`),
			"The rows are",
			`${features}/editing-view.md`,
		),
		tables.pair,
	);
	sameSet(
		`${features}/tonal-layers.md`,
		"layers region",
		listAfter(
			text(`${features}/tonal-layers.md`),
			"The regions are",
			`${features}/tonal-layers.md`,
		),
		tables.region,
	);
	const geometry = text(`${features}/stock-geometry.md`);
	sameSet(
		`${features}/stock-geometry.md`,
		"compare part",
		[...geometry.matchAll(/\(part `([^`]+)`/g)].map((m) => m[1] ?? ""),
		tables.part,
	);
	const all = [`${skill}/SKILL.md`, ...files].map((f) => [f, text(f)] as const);
	for (const [file, body] of all)
		for (const m of body.matchAll(/Joins: ((?:`[^`]+`(?:, | and )?)+)/g))
			for (const id of ticked(m[1] ?? ""))
				if (!tables.join.includes(id))
					problems.push(
						`${file}: names join \`${id}\`, which ${harness} does not have`,
					);
	const named = new Set(all.flatMap(([, body]) => ticked(body)));
	for (const id of tables.join)
		if (!named.has(id))
			problems.push(`${features}: no file names join \`${id}\``);
}

checkSidecar();
checkMap();
for (const p of problems) console.log(`FAIL ${p}`);
console.log(problems.length === 0 ? "DOCS ok" : `DOCS fail ${problems.length}`);
if (problems.length > 0) process.exit(1);
