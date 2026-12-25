import { tokenizeArgs } from "#lib/launch/options.js";
import type { ArgValue, Os } from "#schema/registry.js";

/** What a tool's run.args fill in (see ToolDetails.run). */
interface RunValues {
	// The game's file, a full path as the tool sees it
	file: string;
	gameDir: string;
	// The tool's folder
	installDir: string;
	gamesDir: string;
}

const ARGS = "{args}";

/**
 * A tool's run arguments for a variant, as argv tokens: split first, then
 * each filled in, so a path with spaces stays one argument. `{args}` on its
 * own is the game's arguments, each its own token; without it they come last.
 */
const runArgv = (
	args: readonly ArgValue[],
	os: Os,
	values: RunValues,
	gameArgs: readonly string[],
): string[] => {
	const fill = (token: string) =>
		Object.entries(values).reduce(
			(text, [name, value]) => text.split(`{${name}}`).join(value),
			token,
		);
	const tokens = args
		.filter((arg) => !arg.os?.length || arg.os.includes(os))
		.flatMap((arg) => tokenizeArgs(arg.value));
	const argv = tokens.flatMap((token) =>
		token === ARGS ? [...gameArgs] : [fill(token)],
	);
	return tokens.includes(ARGS) ? argv : [...argv, ...gameArgs];
};

/**
 * A Linux path as a Windows program run through Proton sees it: on Wine's
 * Z: drive, the unix root.
 */
const winepath = (path: string): string => `Z:${path.replaceAll("/", "\\")}`;

export { type RunValues, runArgv, winepath };
