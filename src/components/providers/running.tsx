import { path } from "@tauri-apps/api";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { LauncherError } from "#lib/core/errors.js";
import { useErrors } from "#lib/core/hooks.js";
import { executableFor, hostOs } from "#lib/instance/variants.js";
import {
	createGameWatch,
	type GameProcess,
	type GameTarget,
	gameKey,
	type StopProton,
	scanRunning,
	stopGame,
	watchPlay,
	wineRunning,
} from "#lib/launch/running.js";
import { unlistedStartFile } from "#lib/library/unlisted.js";
import { usedMods } from "#lib/mods/worked.js";
import { TOOL_VERSION } from "#lib/tools/core.js";
import { launchTarget } from "#lib/tools/target.js";
import type { LibraryEntry } from "#schema/library.js";

// How long a launched game may take to show up as a process
const STARTING_TIMEOUT = 20000;
// How long a game has to run for the mods it has to count as working
const WORKED_SECONDS = 60;

interface RunningManager {
	/**
	 * Whether the instance was running at the last scan. A few seconds old at
	 * most: use it for display, and `checkRunning` before touching game files.
	 */
	isRunning: (appId: string, instanceId: string) => boolean;
	/** Launched from here moments ago and not yet seen as a process. */
	isStarting: (appId: string, instanceId: string) => boolean;
	/** Whether any game runs or was just started; a tool on its own is none. */
	playing: boolean;
	/** Scans right now. Use before anything that writes into the game folder. */
	checkRunning: (
		appId: string,
		instanceId: string,
		dir: string,
		executable: string,
	) => Promise<boolean>;
	markStarting: (appId: string, instanceId: string) => void;
	/** What was started ended before the game showed up. */
	clearStarting: (appId: string, instanceId: string) => void;
	/**
	 * Started through umu-launcher, which counts as running at once but may
	 * prepare the Steam Linux Runtime for minutes before Wine starts.
	 */
	isPreparing: (appId: string, instanceId: string) => boolean;
	markPreparing: (
		appId: string,
		instanceId: string,
		dir: string,
		executable: string,
	) => void;
	/**
	 * Ends the game's processes, then rescans. A Windows game's Wine on Linux
	 * goes too, unless another running instance shares its prefix.
	 */
	stop: (
		appId: string,
		instanceId: string,
		dir: string,
		executable: string,
	) => Promise<void>;
	/** Has the watcher look right away; what it sees follows. */
	refresh: () => Promise<void>;
}

const RunningContext = createContext<RunningManager | undefined>(undefined);

const sameKeys = (set: Set<string>, keys: string[]) =>
	set.size === keys.length && keys.every((key) => set.has(key));

/**
 * The prefix folder a Windows instance runs in through Proton, spelled the
 * same way every time, so two instances sharing one can be told
 */
const prefixOf = async (
	entry: LibraryEntry,
	dir: string,
	executable: string,
): Promise<string> => {
	const custom = entry.protonPrefix?.trim();
	const folder = !custom
		? [dir, ...executable.split("/").slice(0, -1), ".proton"].join("/")
		: custom === "~" || custom.startsWith("~/")
			? `${await path.homeDir()}${custom.slice(1)}`
			: custom;
	return folder.replace(/\/+/g, "/").replace(/\/$/, "");
};

export const RunningProvider = ({ children }: { children: ReactNode }) => {
	const { apps, tools } = useRegistry();
	const { entries, updateEntry, recordPlayed } = useLibrary();

	const [running, setRunning] = useState<Set<string>>(new Set());
	const [starting, setStarting] = useState<Set<string>>(new Set());
	const startingTimers = useRef(new Map<string, number>());
	// Launched through umu, until Wine runs in the prefix; what to check it by
	const [preparing, setPreparing] = useState<Set<string>>(new Set());
	const preparingTargets = useRef(
		new Map<string, { dir: string; executable: string; prefix?: string }>(),
	);
	const clearPreparing = useCallback((keys: string[]) => {
		for (const key of keys) preparingTargets.current.delete(key);
		setPreparing((prev) => {
			if (!keys.some((key) => prev.has(key))) return prev;
			const next = new Set(prev);
			for (const key of keys) next.delete(key);
			return next;
		});
	}, []);

	// Every instance in the library whose file to start is known
	const targets = useMemo<GameTarget[]>(
		() =>
			entries.flatMap((entry) => {
				const app = apps.find((a) => a.id === entry.appId);
				// The file the installed variant runs; entries from before
				// variants existed are Windows installs
				const instance = app?.instances.find(
					(i) => i.version === entry.instanceId,
				);
				const os = entry.os ?? "windows";
				const target =
					app && instance
						? launchTarget(app, instance, entry, tools, entries)
						: (unlistedStartFile(entry) ?? (app && executableFor(app, os)));
				if (!target) return [];
				const key = gameKey(entry.appId, entry.instanceId);
				return [
					typeof target === "string"
						? { key, dir: entry.installPath, executable: target }
						: { key, ...target },
				];
			}),
		[entries, apps, tools],
	);
	const targetsRef = useRef(targets);
	targetsRef.current = targets;
	// What runs for a game: a tool's with the game's file, for a game a tool
	// opens (see launchTarget), else its own folder and program
	const processOf = useCallback(
		(key: string, dir: string, executable: string): GameProcess => {
			const target = targetsRef.current.find((t) => t.key === key);
			return target?.file
				? { dir: target.dir, executable: target.executable, file: target.file }
				: { dir, executable };
		},
		[],
	);
	const entriesRef = useRef(entries);
	entriesRef.current = entries;
	// The entry of what runs for a game: its tool's, for a game a tool opens,
	// whose settings say how it starts (Proton, its prefix)
	const runEntry = useCallback((key: string): LibraryEntry | undefined => {
		const target = targetsRef.current.find((t) => t.key === key);
		return target?.file
			? entriesRef.current.find(
					(e) => e.instanceId === TOOL_VERSION && e.installPath === target.dir,
				)
			: entriesRef.current.find((e) => gameKey(e.appId, e.instanceId) === key);
	}, []);
	const runningRef = useRef(running);
	runningRef.current = running;

	const clearStarting = useCallback((keys: string[]) => {
		for (const key of keys) {
			window.clearTimeout(startingTimers.current.get(key));
			startingTimers.current.delete(key);
		}
		setStarting((prev) => {
			if (!keys.some((key) => prev.has(key))) return prev;
			const next = new Set(prev);
			for (const key of keys) next.delete(key);
			return next;
		});
	}, []);

	const appsRef = useRef(apps);
	appsRef.current = apps;
	// Keeps the mods the game works with, to name what changed once it doesn't
	const rememberMods = useCallback(
		(key: string) => {
			const entry = entriesRef.current.find(
				(e) => gameKey(e.appId, e.instanceId) === key,
			);
			const app = appsRef.current.find((a) => a.id === entry?.appId);
			const instance = app?.instances.find(
				(i) => i.version === entry?.instanceId,
			);
			if (!entry || !app || !instance) return;
			const workedMods = usedMods(app, instance, entry);
			if (JSON.stringify(workedMods) === JSON.stringify(entry.workedMods))
				return;
			updateEntry(entry.appId, entry.instanceId, { workedMods }).catch((err) =>
				console.warn("Remembering the mods failed:", err),
			);
		},
		[updateEntry],
	);

	// The games the backend counts the play time of, until they end
	const watched = useRef(new Set<string>());
	// Records a start of the game and counts how long it runs. One that was
	// found running was started elsewhere, or before the launcher was.
	const countPlay = useCallback(
		(key: string, launched: boolean) => {
			const target = targetsRef.current.find((t) => t.key === key);
			const entry = entriesRef.current.find(
				(e) => gameKey(e.appId, e.instanceId) === key,
			);
			if (!target || !entry) return;
			const { appId, instanceId } = entry;
			const failed = (err: unknown) =>
				console.warn("Recording the play time failed:", err);
			if (launched || !watched.current.has(key)) {
				const at = new Date();
				updateEntry(appId, instanceId, {
					lastLaunchedAt: at.toISOString(),
				}).catch(failed);
				recordPlayed(appId, instanceId, { launched, at }).catch(failed);
			}
			if (watched.current.has(key)) return;
			watched.current.add(key);
			let ran = 0;
			watchPlay(target, ({ seconds, ended }) => {
				if (ended) watched.current.delete(key);
				ran += seconds;
				if (ran >= WORKED_SECONDS && ran - seconds < WORKED_SECONDS)
					rememberMods(key);
				if (seconds > 0)
					recordPlayed(appId, instanceId, { seconds }).catch(failed);
			}).catch((err) => {
				watched.current.delete(key);
				failed(err);
			});
		},
		[updateEntry, recordPlayed, rememberMods],
	);

	// Preparing ends once Wine runs, or with the game
	const checkingWine = useRef(false);
	const checkPreparing = useCallback(
		async (keys: string[]) => {
			if (checkingWine.current) return;
			checkingWine.current = true;
			try {
				for (const [key, target] of [...preparingTargets.current]) {
					if (!keys.includes(key)) {
						if (!startingTimers.current.has(key)) clearPreparing([key]);
						continue;
					}
					// A check that failed says nothing: the label stays until
					// one succeeds or the game starts
					const ready = await wineRunning(target.dir, target.executable, {
						prefix: target.prefix,
					}).catch(() => false);
					if (ready) clearPreparing([key]);
				}
			} finally {
				checkingWine.current = false;
			}
		},
		[clearPreparing],
	);

	// What the backend's watcher saw at each look
	const onRunning = useCallback(
		(keys: string[]) => {
			// Only re-render when the set of running games changed
			setRunning((prev) => (sameKeys(prev, keys) ? prev : new Set(keys)));
			if (keys.length) clearStarting(keys);
			for (const key of keys)
				if (!watched.current.has(key)) countPlay(key, false);
			checkPreparing(keys);
		},
		[clearStarting, countPlay, checkPreparing],
	);
	const watch = useMemo(() => createGameWatch(onRunning), [onRunning]);
	const refresh = useCallback(
		() =>
			watch
				.watch(targetsRef.current)
				.catch((err) => console.warn("Watching the games failed:", err)),
		[watch],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: the watcher gets the new list of games
	useEffect(() => {
		refresh();
	}, [refresh, targets]);
	useEffect(() => {
		// The watcher looks less often while the window is hidden: it looks
		// right away once it shows again
		const onVisible = () => {
			if (!document.hidden) refresh();
		};
		window.addEventListener("focus", onVisible);
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			window.removeEventListener("focus", onVisible);
			document.removeEventListener("visibilitychange", onVisible);
			watch.stop();
		};
	}, [refresh, watch]);

	useEffect(
		() => () => {
			for (const timer of startingTimers.current.values())
				window.clearTimeout(timer);
		},
		[],
	);

	const isRunning = useCallback(
		(appId: string, instanceId: string) =>
			running.has(gameKey(appId, instanceId)),
		[running],
	);

	const isStarting = useCallback(
		(appId: string, instanceId: string) =>
			starting.has(gameKey(appId, instanceId)),
		[starting],
	);

	const playing = useMemo(
		() =>
			entries.some(({ appId, instanceId }) => {
				const key = gameKey(appId, instanceId);
				return (
					instanceId !== TOOL_VERSION && (running.has(key) || starting.has(key))
				);
			}),
		[entries, running, starting],
	);

	const checkRunning = useCallback(
		async (
			appId: string,
			instanceId: string,
			dir: string,
			executable: string,
		) => {
			const key = gameKey(appId, instanceId);
			const found =
				(await scanRunning([{ key, ...processOf(key, dir, executable) }]))
					.length > 0;
			setRunning((prev) => {
				if (prev.has(key) === found) return prev;
				const next = new Set(prev);
				if (found) next.add(key);
				else next.delete(key);
				return next;
			});
			if (found) clearStarting([key]);
			return found;
		},
		[clearStarting, processOf],
	);

	const markStarting = useCallback(
		(appId: string, instanceId: string) => {
			const key = gameKey(appId, instanceId);
			window.clearTimeout(startingTimers.current.get(key));
			startingTimers.current.set(
				key,
				window.setTimeout(() => clearStarting([key]), STARTING_TIMEOUT),
			);
			setStarting((prev) => new Set(prev).add(key));
			countPlay(key, true);
			refresh();
		},
		[clearStarting, countPlay, refresh],
	);

	/**
	 * What Stop ends of a Windows game's Wine on Linux: its prefix's, unless
	 * another running instance uses the same prefix
	 */
	const protonStop = useCallback(
		async (
			appId: string,
			instanceId: string,
			dir: string,
			executable: string,
		): Promise<StopProton | undefined> => {
			if (hostOs() !== "linux") return undefined;
			const isWindows = (entry: LibraryEntry) =>
				(entry.os ?? "windows") === "windows";
			const key = gameKey(appId, instanceId);
			const entry = runEntry(key);
			if (!entry || !isWindows(entry)) return undefined;
			const process = processOf(key, dir, executable);
			const prefix = await prefixOf(
				entry,
				process.dir,
				process.executable,
			).catch(() => "");
			// Not knowing it: Wine is left alone rather than another game's ended
			if (!prefix) return undefined;
			for (const target of targetsRef.current) {
				if (target.key === key || !runningRef.current.has(target.key)) continue;
				// The tool itself, which shows as running while its game does
				if (
					process.file &&
					!target.file &&
					target.dir === process.dir &&
					target.executable === process.executable
				)
					continue;
				const other = runEntry(target.key);
				if (
					other &&
					isWindows(other) &&
					(await prefixOf(other, target.dir, target.executable).catch(
						() => prefix,
					)) === prefix
				)
					return undefined;
			}
			return { prefix: entry.protonPrefix?.trim() || undefined };
		},
		[processOf, runEntry],
	);

	const stop = useCallback(
		async (
			appId: string,
			instanceId: string,
			dir: string,
			executable: string,
		) => {
			clearStarting([gameKey(appId, instanceId)]);
			clearPreparing([gameKey(appId, instanceId)]);
			// Ending the game never waits on Wine's part
			const proton = await protonStop(appId, instanceId, dir, executable).catch(
				() => undefined,
			);
			try {
				await stopGame(
					processOf(gameKey(appId, instanceId), dir, executable),
					proton,
				);
			} finally {
				await checkRunning(appId, instanceId, dir, executable).catch(() => {});
				// Drops a look from before the game was stopped
				refresh();
			}
		},
		[
			checkRunning,
			clearStarting,
			clearPreparing,
			processOf,
			protonStop,
			refresh,
		],
	);

	const isPreparing = useCallback(
		(appId: string, instanceId: string) =>
			preparing.has(gameKey(appId, instanceId)),
		[preparing],
	);

	const markPreparing = useCallback(
		(appId: string, instanceId: string, dir: string, executable: string) => {
			const key = gameKey(appId, instanceId);
			const entry = runEntry(key);
			preparingTargets.current.set(key, {
				dir,
				executable,
				prefix: entry?.protonPrefix?.trim() || undefined,
			});
			setPreparing((prev) => new Set(prev).add(key));
		},
		[runEntry],
	);

	const value = useMemo(
		() => ({
			isRunning,
			isStarting,
			playing,
			checkRunning,
			markStarting,
			clearStarting: (appId: string, instanceId: string) => {
				clearStarting([gameKey(appId, instanceId)]);
				clearPreparing([gameKey(appId, instanceId)]);
			},
			isPreparing,
			markPreparing,
			stop,
			refresh,
		}),
		[
			isRunning,
			isStarting,
			playing,
			checkRunning,
			markStarting,
			clearStarting,
			clearPreparing,
			isPreparing,
			markPreparing,
			stop,
			refresh,
		],
	);

	return <RunningContext value={value}>{children}</RunningContext>;
};

export const useRunning = (): RunningManager => {
	const context = useContext(RunningContext);
	if (!context)
		throw new LauncherError(
			"errors.launcher.manager_not_found",
			"useRunning must be used within RunningProvider",
		);
	return context;
};

/**
 * The check before anything that overwrites or moves game files: scans right
 * now (the shown state can be a few seconds old) and, when the game is
 * running, says so. Resolves true when the action must stop. A failed scan
 * does not block it. For components below the translation provider.
 */
export const useRunningGuard = () => {
	const { checkRunning } = useRunning();
	const { showError } = useErrors();
	return useCallback(
		async (
			appId: string,
			instanceId: string,
			dir: string,
			executable: string,
		) => {
			const found = await checkRunning(
				appId,
				instanceId,
				dir,
				executable,
			).catch(() => false);
			if (found) await showError("errors.launcher.already_running");
			return found;
		},
		[checkRunning, showError],
	);
};
