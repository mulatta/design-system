import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type BuildOptions, buildSync } from "esbuild";

export const options = {
	bundle: true,
	format: "cjs",
	target: "es2022",
	external: ["obsidian"],
	logLevel: "error",
} satisfies BuildOptions;

const here = fileURLToPath(import.meta.url);
if (process.argv[1] === here) {
	const dir = dirname(here);
	buildSync({
		...options,
		entryPoints: [join(dir, "src", "main.ts")],
		outfile: join(dir, "main.js"),
	});
}
