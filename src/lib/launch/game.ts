import { path } from "@tauri-apps/api";
import { Channel } from "@tauri-apps/api/core";
import { exists, mkdir, readDir, remove } from "@tauri-apps/plugin-fs";
import { platform } from "@tauri-apps/plugin-os";
import {
	invokeCommand,
	type LauncherError,
	toLauncherError,
} from "#lib/core/errors.js";
import { tokenizeArgs } from "#lib/launch/options.js";
import { openPath } from "#lib/system/open.js";
import type { Os, SteamRuntime } from "#schema/registry.js";

/*
 * Starting a game or a prefix tool. The backend (launch/start.rs) builds the
 * command line, starts it, keeps its log and says how it ends; the page only
 * names the install folder, the file in it, the arguments and variables.
 */

// How the backend started it (launch/compat/command.rs)
type Runner = "native" | "umu" | "proton" | "steam-runtime" | "scout-script";

// What the backend reports after the start (launch/start.rs)
type GameEvent = { event: "exited" } | { event: "failed"; data: unknown };

// How the Windows variant runs through Proton on Linux; the backend decides
// from it (see protonOptions in lib/launch/compat)
interface ProtonChoice {
	// Picked for the instance: used, or the launch fails
	tool?: string;
	// The instance's old free-text field: used only if it matches a build
	legacy?: string;
	// The launcher's default: used, or the launch fails
	default?: string;
	// The instance's prefix folder; `.proton` next to the game when not set
	prefix?: string;
	// Proton's debug log, next to the launch logs
	log?: boolean;
}

interface EndHandlers {
	// Called when it ends with an error after it started
	onFailure?: (error: LauncherError) => void;
	// Called when what was started ends, however it ends; before onFailure
	onExit?: () => void;
}

interface LaunchOptions extends EndHandlers {
	// Startup arguments as the user writes them
	args?: string;
	// Ready-made arguments that go after `args`
	extraArgs?: string[];
	// The system the installed files are for
	variant?: Os;
	// Added to the launcher's own environment; the settings Proton needs are
	// always kept
	env?: Record<string, string>;
	// Which Proton build runs the Windows variant on Linux
	proton?: ProtonChoice;
	// The Steam Linux Runtime the Linux variant runs in
	steamRuntime?: SteamRuntime;
	// A command the game runs through on Linux, like `gamemoderun mangohud`
	wrapper?: string;
	// The game's output goes to logs/<logName>.log in the launcher's config
	// folder; no log without it
	logName?: string;
}

const logsDir = async () => path.join(await path.appConfigDir(), "logs");

/** Opens the folder with the games' launch logs, made first if missing. */
const openLogsFolder = async () => {
	const dir = await logsDir();
	try {
		if (!(await exists(dir))) await mkdir(dir, { recursive: true });
		await openPath(dir);
	} catch (err) {
		throw toLauncherError(err, "errors.launcher.logs_failed");
	}
};

/**
 * Deletes every launch log; a game running now writes its log again.
 * Returns how many were deleted.
 */
const deleteLogs = async (): Promise<number> => {
	const dir = await logsDir();
	try {
		if (!(await exists(dir))) return 0;
		let deleted = 0;
		for (const entry of await readDir(dir)) {
			if (!entry.isFile || !entry.name.endsWith(".log")) continue;
			await remove(await path.join(dir, entry.name));
			deleted++;
		}
		return deleted;
	} catch (err) {
		throw toLauncherError(err, "errors.launcher.logs_failed");
	}
};

const endChannel = ({ onFailure, onExit }: EndHandlers) => {
	const channel = new Channel<GameEvent>();
	channel.onmessage = (message) => {
		if (message.event === "exited") onExit?.();
		else onFailure?.(toLauncherError(message.data));
	};
	return channel;
};

/** What the backend needs to know about Proton, as request fields. */
const protonFields = (proton: ProtonChoice) => ({
	tool: proton.tool,
	legacyTool: proton.legacy,
	defaultTool: proton.default,
	prefix: proton.prefix,
	protonLog: !!proton.log,
});

/**
 * Starts an installed instance. Windows files run directly on Windows and
 * through Proton on Linux (with umu-launcher when there is one); Linux files
 * run directly on Linux, or in the Steam Linux Runtime they ask for.
 * Resolves with how it was started, or false when this system can't.
 */
const launchGame = async (
	filesDir: string,
	execName: string,
	{
		args = "",
		extraArgs = [],
		variant = "windows",
		env = {},
		proton = {},
		steamRuntime,
		wrapper = "",
		logName,
		onFailure,
		onExit,
	}: LaunchOptions = {},
): Promise<Runner | false> => {
	if (!["windows", "linux"].includes(platform())) return false;
	try {
		return await invokeCommand<Runner>("start_game", {
			request: {
				dir: filesDir,
				executable: execName,
				args: [...tokenizeArgs(args), ...extraArgs],
				variant,
				env,
				wrapper: tokenizeArgs(wrapper),
				...protonFields(proton),
				steamRuntime,
				logName,
			},
			channel: endChannel({ onFailure, onExit }),
		});
	} catch (err) {
		throw toLauncherError(err, "errors.launcher.launch_failed");
	}
};

type PrefixTool = "winecfg" | "winetricks";

interface PrefixToolOptions extends EndHandlers {
	// winetricks verbs, like `corefonts vcrun2022`
	verbs?: string;
	env?: Record<string, string>;
	proton?: ProtonChoice;
	logName?: string;
}

/**
 * Runs winecfg or winetricks in a Windows instance's Proton prefix on Linux,
 * with the Proton build the game uses.
 */
const runPrefixTool = async (
	filesDir: string,
	execName: string,
	tool: PrefixTool,
	{
		verbs = "",
		env = {},
		proton = {},
		logName,
		onFailure,
		onExit,
	}: PrefixToolOptions,
) => {
	try {
		await invokeCommand<Runner>("start_prefix_tool", {
			request: {
				dir: filesDir,
				executable: execName,
				action: tool,
				verbs: tokenizeArgs(verbs),
				env,
				...protonFields(proton),
				logName,
			},
			channel: endChannel({ onFailure, onExit }),
		});
	} catch (err) {
		throw toLauncherError(err, "errors.proton.prefix_tool_failed");
	}
};

export type { PrefixTool, ProtonChoice, Runner };
export { deleteLogs, launchGame, openLogsFolder, runPrefixTool };
