import { join } from "@tauri-apps/api/path";
import { exists } from "@tauri-apps/plugin-fs";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";
import { useLocation } from "wouter";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import { useDeepLinks } from "#components/providers/links.js";
import { useRegistry } from "#components/providers/registry.js";
import { useRunning } from "#components/providers/running.js";
import { LauncherError } from "#lib/core/errors.js";
import { searchesExecutable } from "#lib/instance/variants.js";
import {
	type GameDownload,
	gameDownloads,
	type LibraryGame,
	libraryGames,
} from "#lib/library/catalog.js";
import { instanceExecutable } from "#lib/mods/core.js";
import { isPending } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails } from "#schema/registry.js";

const entryKey = (appId: string, instanceId: string) =>
	`${appId}\n${instanceId}`;

interface Look {
	entry: LibraryEntry;
	key: string;
	// Whether a registry lists its game
	listed: boolean;
	// What to look for in its folder, "" for the folder itself; none when
	// `whole` is the answer already
	file?: string;
	whole: boolean;
}

/** What tells that an entry's files are there. */
const lookFor =
	(apps: AppDetails[]) =>
	(entry: LibraryEntry): Look => {
		const app = apps.find((a) => a.id === entry.appId);
		const instance = app?.instances.find((i) => i.version === entry.instanceId);
		const look = {
			entry,
			key: entryKey(entry.appId, entry.instanceId),
			listed: !!app,
			whole: true,
		};
		try {
			const file =
				app &&
				instance &&
				entry.os &&
				instanceExecutable(app, instance, entry, entry.os);
			// A game whose executable is looked for has none until its files all
			// came; once they did, launching asks for it
			if (
				!file &&
				app &&
				searchesExecutable(app, instance) &&
				entry.status !== "installed"
			)
				return { ...look, whole: false };
			return { ...look, file: file || "" };
		} catch {
			return look;
		}
	};

/**
 * Whether an entry's files are there: its status says they all came (see
 * LibraryEntry.status) and the game's file is on disk. One whose download
 * never finished is not, whatever is in its folder. An entry from an older
 * release, with no status, is looked for on disk as the game page does, and
 * kept as installed once found. Counted as installed until looked at, and
 * looked at again when the downloads into its folder (`downloading`) end: the
 * game's file can come with a mod, after the game's own. Opening another page
 * (`page`) looks again too, for files deleted outside the launcher.
 */
const useInstalledCheck = (
	apps: AppDetails[],
	entries: LibraryEntry[],
	downloading: ReadonlySet<string>,
	page: string,
	keepInstalled: (entry: LibraryEntry) => void,
) => {
	const [found, setFound] = useState<ReadonlyMap<string, boolean>>(new Map());
	const looks = useMemo(
		() => entries.filter((e) => e.status !== "incomplete").map(lookFor(apps)),
		[apps, entries],
	);
	// Looked at again only when something it depends on changed, not on every
	// write to an entry (a launch, a setting) or refresh of a registry
	const signature = JSON.stringify(
		looks.map(({ entry, ...look }) => [
			look,
			entry.installPath,
			entry.status,
			downloading.has(entry.installPath),
		]),
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the signature stands for what is looked for, and the page only asks for another look
	useEffect(() => {
		let live = true;
		Promise.all(
			looks.map(async ({ entry, key, file, whole }) => {
				if (file === undefined) return [key, whole] as const;
				try {
					const path = file
						? await join(entry.installPath, file)
						: entry.installPath;
					return [key, await exists(path)] as const;
				} catch {
					return [key, true] as const;
				}
			}),
		).then((results) => {
			if (!live) return;
			const next = new Map(results);
			// The same answers keep their map, so nothing is drawn again for them
			setFound((last) =>
				last.size === next.size &&
				results.every(([key, there]) => last.get(key) === there)
					? last
					: next,
			);
			for (const { entry, key, listed } of looks)
				if (!entry.status && listed && next.get(key)) keepInstalled(entry);
		});
		return () => {
			live = false;
		};
	}, [signature, page]);
	return useCallback(
		(entry: LibraryEntry) =>
			entry.status !== "incomplete" &&
			(found.get(entryKey(entry.appId, entry.instanceId)) ?? true),
		[found],
	);
};

interface LibraryState {
	games: LibraryGame[];
	// The tools in the library, apart from the games
	tools: LibraryGame[];
	byApp: ReadonlyMap<string, LibraryGame>;
	downloads: ReadonlyMap<string, GameDownload>;
	/** Whether any instance of the app is running. */
	isPlaying: (appId: string) => boolean;
	/** Whether any of its instances is being launched, until it runs. */
	isStarting: (appId: string) => boolean;
	/** Whether the files of any of the app's instances, or of this one, are there. */
	isInstalled: (appId: string, instanceId?: string) => boolean;
	loading: boolean;
}

const LibraryGamesContext = createContext<LibraryState | undefined>(undefined);

/**
 * The library as games, with what each one is doing right now. Kept once for
 * the whole launcher: whether the games' files are there is asked of the disk.
 */
const LibraryGamesProvider = ({ children }: { children: ReactNode }) => {
	const [page] = useLocation();
	const { apps, toolOf, loading: registryLoading } = useRegistry();
	const {
		entries,
		appSettings,
		updateEntry,
		loading: libraryLoading,
	} = useLibrary();
	const { downloadState } = useDownload();
	const { isRunning, isStarting: isRunStarting } = useRunning();
	const { isLaunching } = useDeepLinks();

	const downloading = useMemo(
		() => new Set(downloadState.filter(isPending).map((i) => i.installDir)),
		[downloadState],
	);
	const installedEntry = useInstalledCheck(
		apps,
		entries,
		downloading,
		page,
		(entry) =>
			updateEntry(entry.appId, entry.instanceId, { status: "installed" }).catch(
				(err) => console.warn("Keeping the install status failed:", err),
			),
	);
	const all = useMemo(
		() => libraryGames(apps, entries, appSettings, installedEntry),
		[apps, entries, appSettings, installedEntry],
	);
	const games = useMemo(
		() => all.filter((game) => !toolOf(game.app.id)),
		[all, toolOf],
	);
	const tools = useMemo(
		() => all.filter((game) => !!toolOf(game.app.id)),
		[all, toolOf],
	);
	const byApp = useMemo(
		() => new Map(all.map((game) => [game.app.id, game])),
		[all],
	);
	const isInstalled = useCallback(
		(appId: string, instanceId?: string) =>
			entries.some(
				(entry) =>
					entry.appId === appId &&
					(instanceId === undefined || entry.instanceId === instanceId) &&
					installedEntry(entry),
			),
		[entries, installedEntry],
	);
	const downloads = useMemo(
		() => gameDownloads(downloadState, entries),
		[downloadState, entries],
	);
	const isPlaying = useCallback(
		(appId: string) =>
			byApp
				.get(appId)
				?.entries.some((entry) => isRunning(appId, entry.instanceId)) ?? false,
		[byApp, isRunning],
	);
	const isStarting = useCallback(
		(appId: string) =>
			isLaunching(appId) ||
			(byApp
				.get(appId)
				?.entries.some((entry) => isRunStarting(appId, entry.instanceId)) ??
				false),
		[byApp, isLaunching, isRunStarting],
	);

	const loading = registryLoading || libraryLoading;
	const value = useMemo<LibraryState>(
		() => ({
			games,
			tools,
			byApp,
			downloads,
			isPlaying,
			isStarting,
			isInstalled,
			loading,
		}),
		[
			games,
			tools,
			byApp,
			downloads,
			isPlaying,
			isStarting,
			isInstalled,
			loading,
		],
	);

	return <LibraryGamesContext value={value}>{children}</LibraryGamesContext>;
};

const useLibraryGames = (): LibraryState => {
	const context = useContext(LibraryGamesContext);
	if (!context)
		throw new LauncherError(
			"errors.launcher.manager_not_found",
			"useLibraryGames must be used within LibraryGamesProvider",
		);
	return context;
};

export { LibraryGamesProvider, useLibraryGames };
