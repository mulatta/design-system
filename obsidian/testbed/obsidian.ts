import { compare } from "./compare.ts";
import { drive } from "./drive.ts";
import { editcheck } from "./editcheck.ts";
import { checkJoins } from "./joins.ts";
import { layers } from "./layers.ts";
import { doctor, launch, stop, sync } from "./lifecycle.ts";
import { checkPairs } from "./pairs.ts";
import { fail } from "./run.ts";
import { seqcheck } from "./seqcheck.ts";
import { shot } from "./shot.ts";

const commands = {
	launch,
	doctor,
	shot,
	drive,
	compare,
	layers,
	joins: checkJoins,
	editcheck,
	pairs: checkPairs,
	seqcheck,
	sync,
	stop,
} satisfies Record<string, (args: string[]) => unknown>;

const isCommand = (name: string | undefined): name is keyof typeof commands =>
	name !== undefined && Object.hasOwn(commands, name);

const [command, ...rest] = process.argv.slice(2);
if (!isCommand(command))
	fail(`usage: obsidian.ts <${Object.keys(commands).join("|")}> [options]`);
await commands[command](rest);
