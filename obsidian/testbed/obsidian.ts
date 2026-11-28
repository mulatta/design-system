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
