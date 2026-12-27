import { join } from "@tauri-apps/api/path";
import { exists } from "@tauri-apps/plugin-fs";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import { useDeepLinks } from "#components/providers/links.js";
import { useRegistry } from "#components/providers/registry.js";
import { useRunning } from "#components/providers/running.js";
import BRAND from "#lib/core/brand.js";
import { searchesExecutable } from "#lib/instance/variants.js";
import {
	type GameDownload,
	gameDownloads,
	type LibraryGame,
	libraryGames,
} from "#lib/library/catalog.js";
import { playTimeText } from "#lib/library/playtime.js";
import { instanceExecutable } from "#lib/mods/core.js";
import { isPending } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails } from "#schema/registry.js";

/**
 * Whether Browse is left out: in a layout without a Library
 * (BRAND_LAYOUT versions or game), once the registry has a game to show
 * instead. Until then Browse is where the launcher says it has none yet.
 */
const useWithoutBrowse = (): boolean => {
	const { apps } = useRegistry();
	return BRAND.layout !== "library" && apps.length > 0;
};

/**
 * Whether the launcher goes without its sidebar: outside the library layout
 * (BRAND_LAYOUT), a registry with one game that lists one version leaves
 * nothing to pick, so the game's page fills the window. Undefined while the
 * registry loads.
 */
const useNoSidebar = (openInstanceId?: string): boolean | undefined => {
	const { apps, loading } = useRegistry();
	const { entries } = useLibrary();
	if (loading) return undefined;
	return (
		BRAND.layout !== "library" &&
		apps.length === 1 &&
		listedInstances(apps[0], entries, openInstanceId).length <= 1
	);
};

const entryKey = (appId: string, instanceId: string) =>
	`${appId}\n${instanceId}`;

/**
 * Whether an entry's files are there: its status says they all came (see
 * LibraryEntry.status) and the game's file is on disk. One whose download
 * never finished is not, whatever is in its folder. An entry from an older
 * release, with no status, is looked for on disk as the game page does, and
 * kept as installed once found. Counted as installed until looked at, and
 * looked at again when the downloads into its folder (`downloading`) end: the
 * game's file can come with a mod, after the game's own.
 */
const useInstalledCheck = (
	apps: AppDetails[],
	entries: LibraryEntry[],
	downloading: ReadonlySet<string>,
	keepInstalled: (entry: LibraryEntry) => void,
) => {
	const [found, setFound] = useState<ReadonlyMap<string, boolean>>(new Map());
	// Looked at again only when something it depends on changed, not on every
	// write to an entry (a launch, a setting)
	const checked = useMemo(
		() => entries.filter((e) => e.status !== "incomplete"),
		[entries],
	);
	const signature = JSON.stringify(
		checked.map((e) => [
			e.appId,
			e.instanceId,
			e.installPath,
			e.os,
			e.executable,
			e.status,
			downloading.has(e.installPath),
		]),
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: the signature stands for the entries checked
	useEffect(() => {
		let live = true;
		Promise.all(
			checked.map(async (entry): Promise<[string, boolean]> => {
				const key = entryKey(entry.appId, entry.instanceId);
				const app = apps.find((a) => a.id === entry.appId);
				const instance = app?.instances.find(
					(i) => i.version === entry.instanceId,
				);
				try {
					const executable =
						app &&
						instance &&
						entry.os &&
						instanceExecutable(app, instance, entry, entry.os);
					// A game whose executable is looked for has none until its
					// files all came; once they did, launching asks for it
					if (!executable && app && searchesExecutable(app, instance))
						return [
							key,
							entry.status === "installed" && (await exists(entry.installPath)),
						];
					return [
						key,
						executable
							? await exists(await join(entry.installPath, executable))
							: await exists(entry.installPath),
					];
				} catch {
					return [key, true];
				}
			}),
		).then((results) => {
			if (!live) return;
			const next = new Map(results);
			setFound(next);
			for (const entry of checked)
				if (
					!entry.status &&
					apps.some((a) => a.id === entry.appId) &&
					next.get(entryKey(entry.appId, entry.instanceId))
				)
					keepInstalled(entry);
		});
		return () => {
			live = false;
		};
	}, [apps, signature]);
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

/** The library as games, with what each one is doing right now. */
const useLibraryGames = (): LibraryState => {
	const { apps, toolOf, loading: registryLoading } = useRegistry();
	const {
		entries,
		appSettings,
		updateEntry,
		loading: libraryLoading,
	} = useLibrary();
	const { downloadState } = useDownload();
	const running = useRunning();
	const { isLaunching } = useDeepLinks();

	const downloading = useMemo(
		() => new Set(downloadState.filter(isPending).map((i) => i.installDir)),
		[downloadState],
	);
	const installedEntry = useInstalledCheck(
		apps,
		entries,
		downloading,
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
	const isInstalled = (appId: string, instanceId?: string) =>
		entries.some(
			(entry) =>
				entry.appId === appId &&
				(instanceId === undefined || entry.instanceId === instanceId) &&
				installedEntry(entry),
		);
	const downloads = useMemo(
		() => gameDownloads(downloadState, entries),
		[downloadState, entries],
	);
	const isPlaying = (appId: string) =>
		byApp
			.get(appId)
			?.entries.some((entry) => running.isRunning(appId, entry.instanceId)) ??
		false;
	const isStarting = (appId: string) =>
		isLaunching(appId) ||
		(byApp
			.get(appId)
			?.entries.some((entry) => running.isStarting(appId, entry.instanceId)) ??
			false);

	return {
		games,
		tools,
		byApp,
		downloads,
		isPlaying,
		isStarting,
		isInstalled,
		loading: registryLoading || libraryLoading,
	};
};

/** The page a game opens: its instance in the library, or its own choice. */
const gameHref = (app: AppDetails, game: LibraryGame | undefined) =>
	game ? `~/apps/${app.id}/instances/${game.instanceId}` : `~/apps/${app.id}`;

/**
 * The instances a game lists to switch between: hidden ones are left out,
 * by the registry or the user, unless it is the one open.
 */
const listedInstances = (
	app: AppDetails,
	entries: LibraryEntry[],
	openTag: string | undefined,
) =>
	app.instances.filter((instance) => {
		const hiddenByUser =
			entries.find(
				(e) => e.appId === app.id && e.instanceId === instance.version,
			)?.hidden ?? false;
		return (
			!(hiddenByUser || (instance.hidden ?? false)) ||
			instance.version === openTag
		);
	});

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
	["year", 365 * 24 * 3600_000],
	["month", 30 * 24 * 3600_000],
	["day", 24 * 3600_000],
	["hour", 3600_000],
	["minute", 60_000],
];

/** "yesterday", "3 days ago" and the like, in the display language. */
const useTimeAgo = () => {
	const t = useTranslations();
	const language = useLocale();
	const format = useMemo(
		() => new Intl.RelativeTimeFormat(language, { numeric: "auto" }),
		[language],
	);
	return (ms: number) => {
		const elapsed = Math.max(0, Date.now() - ms);
		for (const [unit, size] of UNITS)
			if (elapsed >= size)
				return format.format(-Math.floor(elapsed / size), unit);
		return t("library.just_now");
	};
};

/** How long a game was played, like "2.5 hr"; undefined under a minute. */
const usePlayTime = () => {
	const language = useLocale();
	return (seconds: number | undefined) => playTimeText(seconds, language);
};

export {
	gameHref,
	listedInstances,
	useLibraryGames,
	useNoSidebar,
	usePlayTime,
	useTimeAgo,
	useWithoutBrowse,
};
