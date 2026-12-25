import { Channel } from "@tauri-apps/api/core";
import { invokeCommand } from "#lib/core/errors.js";

/**
 * What runs when a game is played (see lib/tools/target launchTarget): its
 * program, or for a game a tool opens, the tool's with the game's file.
 */
interface GameProcess {
	// Directory the instance is installed in; a tool's for a game it opens
	dir: string;
	// Executable, relative to `dir`
	executable: string;
	// For a game a tool opens: its file, a full path, among the tool's
	// arguments
	file?: string;
}

interface GameTarget extends GameProcess {
	// Identifier handed back for every target that is running
	key: string;
}

const gameKey = (appId: string, instanceId: string): string =>
	`${appId}/${instanceId}`;

/**
 * Returns the keys of the games that are running right now. The scan reads
 * the OS process list natively, so it also sees games started outside the
 * launcher and never opens a console window. For a check before touching a
 * game's files; what only shows it goes by `createGameWatch`.
 */
const scanRunning = async (targets: GameTarget[]): Promise<string[]> =>
	targets.length ? invokeCommand<string[]>("running_games", { targets }) : [];

/**
 * The page's part of the backend's watcher (src-tauri/src/launch/watch.rs),
 * which looks every few seconds while the window can be seen or a game it
 * follows runs, and now and then otherwise. `watch` gives it the games to
 * look for and has it look at once; `onRunning` gets the keys of the running
 * ones after every look. An answer for a list given before is dropped: it may
 * leave games out, or be from before the game was stopped.
 */
const createGameWatch = (onRunning: (keys: string[]) => void) => {
	let latest = 0;
	return {
		watch: (targets: GameTarget[]): Promise<void> => {
			const turn = ++latest;
			const channel = new Channel<string[]>();
			channel.onmessage = (keys) => {
				if (turn === latest) onRunning(keys);
			};
			return invokeCommand<void>("watch_games", { targets, channel });
		},
		/** Nothing more comes, until `watch` is called again. */
		stop: () => {
			latest++;
		},
	};
};

// A Windows game on Linux: its prefix's Wine is ended too
interface StopProton {
	// The instance's prefix folder; `.proton` next to the game when not set
	prefix?: string;
}

/**
 * Ends every process of a game, and with `proton` what Wine still runs in
 * its prefix. Resolves to how many game processes were ended.
 */
const stopGame = (
	{ dir, executable, file }: GameProcess,
	proton?: StopProton,
): Promise<number> =>
	invokeCommand<number>("stop_game", {
		dir,
		executable,
		file: file ?? null,
		proton: proton ?? null,
	});

/**
 * Whether Wine runs in a Windows game's prefix yet. umu's first launch
 * prepares the Steam Linux Runtime for minutes before it does.
 */
const wineRunning = (
	dir: string,
	executable: string,
	proton: StopProton,
): Promise<boolean> =>
	invokeCommand<boolean>("wine_running", { dir, executable, proton });

/** What a game was played since the last report. */
interface PlayReport {
	seconds: number;
	// It is over, and nothing more comes
	ended: boolean;
}

/**
 * Has the backend count how long a game runs, until it ends. It reports every
 * minute and at the end, also while the window is hidden.
 */
const watchPlay = (
	{ key, dir, executable, file }: GameTarget,
	onReport: (report: PlayReport) => void,
): Promise<void> => {
	const channel = new Channel<PlayReport>();
	channel.onmessage = onReport;
	return invokeCommand<void>("watch_play", {
		key,
		dir,
		executable,
		file: file ?? null,
		channel,
	});
};

export type { GameProcess, GameTarget, PlayReport, StopProton };
export {
	createGameWatch,
	gameKey,
	scanRunning,
	stopGame,
	watchPlay,
	wineRunning,
};
