import { homeDir, join } from "@tauri-apps/api/path";
import { load } from "@tauri-apps/plugin-store";
import { useEffect, useState } from "react";
import BRAND from "#lib/core/brand.js";
import { LauncherError } from "#lib/core/errors.js";
import { isLanguage } from "#lib/core/i18n.js";
import type { DownloadGuide } from "#lib/download/guides.js";
import { type DownloadHours, isTime } from "#lib/download/schedule.js";
import type { BrowseSort, LibrarySort } from "#lib/library/catalog.js";
import { PAD_STYLES, type PadStyle } from "#lib/system/gamepad.js";
import { type UpdatePolicy, updatePolicySchema } from "#schema/library.js";

const preferenceStore = await load("preferences.json");

const DEFAULT_STORAGE = await join(await homeDir(), "Games", BRAND.folder);

// One-time migration from releases that kept preferences in localStorage.
// This is the only place localStorage may be touched: each legacy key is
// copied into the store (unless the store already has a value) and removed.
const LEGACY_KEYS = {
	authAccount: "account",
	languageOverride: "language",
	defaultStore: "storage",
} as const;

const migrateLegacyPreferences = async () => {
	let migrated = false;
	for (const [legacyKey, key] of Object.entries(LEGACY_KEYS)) {
		const value = localStorage.getItem(legacyKey);
		if (value === null) continue;
		if (value && !(await preferenceStore.has(key)))
			await preferenceStore.set(key, value);
		migrated = true;
	}
	if (!migrated) return;
	// Persist before clearing, so a crash can't lose the values
	await preferenceStore.save();
	for (const legacyKey of Object.keys(LEGACY_KEYS))
		localStorage.removeItem(legacyKey);
};

// Runs before any getter below can be called; never blocks startup
await migrateLegacyPreferences().catch(() => {});

// Whether the launcher ran before this start: its first one saves the folder
const ranBefore = !!(await preferenceStore.get<string>("storage"));

/** The signed-in Steam account; empty when nobody is. See components/providers/auth. */
const getAccount = async () =>
	(await preferenceStore.get<string>("account")) || undefined;

/** Records the signed-in Steam account; empty signs out. */
const saveAccount = async (account: string) => {
	try {
		await preferenceStore.set("account", account);
		await preferenceStore.save();
	} catch {
		throw new LauncherError(
			"errors.preferences.update",
			"Failed to update user preferences.",
		);
	}
};

const getLanguage = async () => preferenceStore.get<string>("language");

/** Root directory games are installed into unless overridden per app. */
const getStorage = async () =>
	(await preferenceStore.get<string>("storage")) ?? DEFAULT_STORAGE;

/** The Proton build games use unless an instance picks its own; empty is Automatic. */
const getProtonTool = async () =>
	(await preferenceStore.get<string>("protonTool")) || undefined;

const setProtonTool = async (path: string) => {
	try {
		if (path) await preferenceStore.set("protonTool", path);
		else await preferenceStore.delete("protonTool");
		await preferenceStore.save();
	} catch {
		throw new LauncherError(
			"errors.preferences.update",
			"Failed to update user preferences.",
		);
	}
};

/** Whether the user already answered the offer to install umu-launcher. */
const getUmuPrompted = async () =>
	(await preferenceStore.get<boolean>("umuPrompted")) === true;

const setUmuPrompted = async () => {
	await preferenceStore.set("umuPrompted", true);
	await preferenceStore.save();
};

/** The guides the user has been through (see components/providers/guide). */
const getSeenGuides = async (): Promise<string[]> => {
	const saved = await preferenceStore.get<unknown>("seenGuides");
	return Array.isArray(saved)
		? saved.filter((guide) => typeof guide === "string")
		: [];
};

const setGuideSeen = async (guide: DownloadGuide) => {
	const seen = await getSeenGuides();
	await preferenceStore.set("seenGuides", [...new Set([...seen, guide])]);
	await preferenceStore.save();
};

/**
 * The launcher's version whose news the user has seen: undefined on the very
 * first start, "" after a release that didn't keep it. See lib/system/whatsNew.
 */
const getSeenVersion = async (): Promise<string | undefined> =>
	(await preferenceStore.get<string>("seenVersion")) ??
	(ranBefore ? "" : undefined);

const setSeenVersion = (version: string) =>
	savePreference("seenVersion", version);

/**
 * Whether the questions of the first start (components/dialogs/welcome) are
 * still to be asked. Kept until they are, so closing the launcher in the
 * middle of them doesn't lose them; never for one that ran before.
 */
const welcomePending = async (): Promise<boolean> => {
	const welcomed = await preferenceStore.get<boolean>("welcomed");
	if (welcomed !== undefined || ranBefore) return welcomed === false;
	await savePreference("welcomed", false);
	return true;
};

const setWelcomed = () => savePreference("welcomed", true);

/** The ids of the registries read from a file that are in author mode. */
const getAuthorRegistries = async (): Promise<string[]> => {
	const saved = await preferenceStore.get<unknown>("authorRegistries");
	return Array.isArray(saved)
		? saved.filter((id) => typeof id === "string")
		: [];
};

const setAuthorRegistries = async (ids: string[]) => {
	if (ids.length) await preferenceStore.set("authorRegistries", ids);
	else await preferenceStore.delete("authorRegistries");
	await preferenceStore.save();
};

// Undefined removes the key: the default applies again
const savePreference = async (
	key: string,
	value: boolean | string | number | undefined,
) => {
	try {
		if (value === undefined) await preferenceStore.delete(key);
		else await preferenceStore.set(key, value);
		await preferenceStore.save();
	} catch {
		throw new LauncherError(
			"errors.preferences.update",
			"Failed to update user preferences.",
		);
	}
};

/**
 * Whether closing the window keeps the launcher running, with a tray icon to
 * bring it back. Off unless turned on. The Rust side reads it from the store
 * when the window closes (src-tauri/src/system/background.rs); `syncTray` in
 * lib/system/tray shows the tray icon after it changed.
 */
const getRunInBackground = async () =>
	(await preferenceStore.get<boolean>("runInBackground")) === true;

const setRunInBackground = (on: boolean) =>
	savePreference("runInBackground", on);

/**
 * The folder all save backups are kept in, when it isn't the launcher's own.
 * Written by the backend, which moves the backups (see setBackupsFolder in
 * lib/instance/saves).
 */
const getSaveBackupsFolder = async () =>
	(await preferenceStore.get<string>("saveBackupsFolder")) || undefined;

/** What a connected cloud keeps: save backups and the launcher's data, both unless turned off. */
const getCloudChoices = async () => ({
	saves: (await preferenceStore.get<boolean>("cloudSaves")) !== false,
	data: (await preferenceStore.get<boolean>("cloudData")) !== false,
});

const setCloudChoice = (what: "saves" | "data", on: boolean) =>
	savePreference(what === "saves" ? "cloudSaves" : "cloudData", on);

/** Whether a finished download shows a system notification; on unless turned off. */
const getNotifications = async () =>
	(await preferenceStore.get<boolean>("notifications")) !== false;

const setNotifications = (on: boolean) => savePreference("notifications", on);

/**
 * Whether the user's Discord activity shows what they play; on unless turned
 * off. The Rust side reads it from the store at startup
 * (src-tauri/src/system/presence.rs); `syncPresence` in lib/system/presence hands
 * it over after it changed.
 */
const getDiscordActivity = async () =>
	(await preferenceStore.get<boolean>("discordActivity")) !== false;

const setDiscordActivity = (on: boolean) =>
	savePreference("discordActivity", on);

/**
 * Whether the launcher's errors and crashes are sent to its developers; on
 * unless turned off. Only builds with a server for them have it
 * (BRAND.errorReports). The Rust side reads it from the store at startup
 * (src-tauri/src/system/reports); `changeErrorReports` in lib/system/reports
 * saves it and hands it over.
 */
const getErrorReports = async () =>
	(await preferenceStore.get<boolean>("errorReports")) !== false;

const setErrorReports = (on: boolean) => savePreference("errorReports", on);

/**
 * What the launcher's window does when a game starts: nothing, minimize, or
 * hide to the tray (which needs "run in background", see background.rs).
 * It comes back once the game ended (see lib/launch/window).
 */
type GameStartAction = "none" | "minimize" | "tray";
const GAME_START_ACTIONS: readonly string[] = ["none", "minimize", "tray"];

const getGameStartAction = async (): Promise<GameStartAction> => {
	const saved = await preferenceStore.get<string>("gameStart");
	return saved && GAME_START_ACTIONS.includes(saved)
		? (saved as GameStartAction)
		: "none";
};

const setGameStartAction = (action: GameStartAction) =>
	savePreference("gameStart", action);

/** How the Library page orders the games; last played unless changed. */
const LIBRARY_SORTS: readonly string[] = [
	"played",
	"time",
	"name",
	"added",
	"size",
];

const getLibrarySort = async (): Promise<LibrarySort> => {
	const saved = await preferenceStore.get<string>("librarySort");
	return saved && LIBRARY_SORTS.includes(saved)
		? (saved as LibrarySort)
		: "played";
};

const setLibrarySort = (sort: LibrarySort) =>
	savePreference("librarySort", sort);

/** What the Library is narrowed to: a filter or collection, and a platform. */
interface LibraryView {
	filter: string;
	platform: string;
}

const getLibraryView = async (): Promise<LibraryView> => ({
	filter: (await preferenceStore.get<string>("libraryFilter")) ?? "",
	platform: (await preferenceStore.get<string>("libraryPlatform")) ?? "",
});

const setLibraryView = async ({ filter, platform }: LibraryView) => {
	await savePreference("libraryFilter", filter || undefined);
	await savePreference("libraryPlatform", platform || undefined);
};

/** How the Browse page orders the games; by name unless changed. */
const BROWSE_SORTS: readonly string[] = ["name", "registry", "released"];

const getBrowseSort = async (): Promise<BrowseSort> => {
	const saved = await preferenceStore.get<string>("browseSort");
	return saved && BROWSE_SORTS.includes(saved) ? (saved as BrowseSort) : "name";
};

const setBrowseSort = (sort: BrowseSort) => savePreference("browseSort", sort);

/** The platform whose games the Browse page lists; "" for any. */
const getBrowsePlatform = async (): Promise<string> =>
	(await preferenceStore.get<string>("browsePlatform")) ?? "";

const setBrowsePlatform = (platform: string) =>
	savePreference("browsePlatform", platform || undefined);

/**
 * Whether the launcher looks for an update of itself when it starts; on
 * unless turned off. Only builds with an update server have it (BRAND.updater).
 */
const getCheckUpdates = async () =>
	(await preferenceStore.get<boolean>("checkUpdates")) !== false;

const setCheckUpdates = (on: boolean) => savePreference("checkUpdates", on);

/** Which builds of the launcher it updates to. */
type UpdateChannel = "stable" | "nightly";

/** Stable unless chosen. Only builds with nightly updates have it (BRAND.nightly). */
const getUpdateChannel = async (): Promise<UpdateChannel> =>
	(await preferenceStore.get<string>("updateChannel")) === "nightly"
		? "nightly"
		: "stable";

const setUpdateChannel = (channel: UpdateChannel) =>
	savePreference("updateChannel", channel);

/** The interface's size in percent; undefined is 100. See lib/settings/interfaceSize. */
const getInterfaceSize = async (): Promise<number | undefined> => {
	const saved = await preferenceStore.get<number>("interfaceSize");
	return typeof saved === "number" ? saved : undefined;
};

const setInterfaceSize = (percent: number | undefined) =>
	savePreference("interfaceSize", percent);

/** Whether a controller moves through the launcher; on unless turned off. */
const getControllerNavigation = async () =>
	(await preferenceStore.get<boolean>("controllerNavigation")) !== false;

const setControllerNavigation = (on: boolean) =>
	savePreference("controllerNavigation", on);

/** The full screen view's own settings. See lib/settings/fullscreen. */
interface FullscreenSettings {
	covers: "small" | "medium" | "large";
	sort: Exclude<LibrarySort, "size">;
	// Whose buttons its hints show; auto is the connected controller's
	buttons: "auto" | PadStyle;
	// Whether the launcher opens in it
	start: boolean;
}

const COVER_SIZES = ["small", "medium", "large"] as const;
const FULLSCREEN_SORTS = ["played", "time", "name", "added"] as const;
const BUTTON_STYLES = ["auto", ...PAD_STYLES] as const;

const FULLSCREEN_KEYS: Record<keyof FullscreenSettings, string> = {
	covers: "fullscreenCovers",
	sort: "fullscreenSort",
	buttons: "fullscreenButtons",
	start: "fullscreenStart",
};

const getFullscreenSettings = async (): Promise<FullscreenSettings> => {
	// The saved one while it is one of them, else the default
	const read = async <T extends string>(
		key: keyof FullscreenSettings,
		values: readonly T[],
		fallback: T,
	) => {
		const saved = await preferenceStore.get<string>(FULLSCREEN_KEYS[key]);
		return values.find((value) => value === saved) ?? fallback;
	};
	return {
		covers: await read("covers", COVER_SIZES, "medium"),
		sort: await read("sort", FULLSCREEN_SORTS, "played"),
		buttons: await read("buttons", BUTTON_STYLES, "auto"),
		start: (await preferenceStore.get<boolean>(FULLSCREEN_KEYS.start)) === true,
	};
};

const setFullscreenSetting = <K extends keyof FullscreenSettings>(
	key: K,
	value: FullscreenSettings[K],
) => savePreference(FULLSCREEN_KEYS[key], value);

/** Calls `listener` whenever that is saved; returns the unsubscribe. */
const onControllerNavigationChange = (listener: () => void) =>
	preferenceStore.onKeyChange("controllerNavigation", listener);

/** The file name of the user's own theme, to show it; see lib/settings/theme. */
const getThemeName = async () =>
	(await preferenceStore.get<string>("themeName")) || undefined;

const setThemeName = (name: string | undefined) =>
	savePreference("themeName", name);

/**
 * Where a new install puts its shortcuts, as last picked in the download
 * dialog (see lib/system/shortcuts), Steam among them: only "menu" unless
 * changed.
 */
const getInstallShortcuts = async (): Promise<string[]> => {
	const saved = await preferenceStore.get<unknown>("installShortcuts");
	return Array.isArray(saved)
		? saved.filter((place) => typeof place === "string")
		: ["menu"];
};

const setInstallShortcuts = async (places: readonly string[]) => {
	try {
		await preferenceStore.set("installShortcuts", places);
		await preferenceStore.save();
	} catch {
		throw new LauncherError(
			"errors.preferences.update",
			"Failed to update user preferences.",
		);
	}
};

/**
 * Minutes between refreshes of the registries; 0 refreshes them only at
 * startup and by hand. Undefined is the brand's interval
 * (BRAND_REGISTRY_REFRESH_MINUTES).
 */
const getRegistryRefresh = async (): Promise<number | undefined> => {
	const saved = await preferenceStore.get<number>("registryRefresh");
	return typeof saved === "number" && Number.isInteger(saved) && saved >= 0
		? saved
		: undefined;
};

const setRegistryRefresh = (minutes: number | undefined) =>
	savePreference("registryRefresh", minutes);

/** Calls `listener` whenever the refresh interval is saved; returns the unsubscribe. */
const onRegistryRefreshChange = (listener: () => void) =>
	preferenceStore.onKeyChange("registryRefresh", listener);

/**
 * How hard a Steam download pushes: parts, chunks and servers at once (see
 * src-tauri/src/download/settings.rs). Normal, what the launcher always did,
 * unless changed. lib/download/transfer hands it to the backend.
 */
type SteamSpeed = "low" | "normal" | "high";
// What to tell the user about each: the chunks downloading at once, as
// workers, and the servers they come from. The backend has the numbers it
// uses (SteamSpeed::limits); a test compares them.
const STEAM_SPEEDS: Record<SteamSpeed, { workers: number; servers: number }> = {
	low: { workers: 8, servers: 2 },
	normal: { workers: 16, servers: 4 },
	high: { workers: 32, servers: 6 },
};

const getSteamSpeed = async (): Promise<SteamSpeed> => {
	const saved = await preferenceStore.get<string>("steamSpeed");
	return saved && Object.hasOwn(STEAM_SPEEDS, saved)
		? (saved as SteamSpeed)
		: "normal";
};

const setSteamSpeed = (speed: SteamSpeed) =>
	savePreference("steamSpeed", speed);

/**
 * Speed limits in MB/s (1024-based, as the launcher shows speeds); none when
 * not set. One for what each provider downloads, and the upload limit, which
 * only torrents have (see src-tauri/src/download/settings.rs).
 */
interface SpeedLimits {
	steam?: number;
	torrent?: number;
	http?: number;
	upload?: number;
}

const LIMIT_KEYS = {
	steam: "steamDownloadLimit",
	torrent: "torrentDownloadLimit",
	http: "httpDownloadLimit",
	upload: "uploadLimit",
} as const satisfies Record<keyof SpeedLimits, string>;
// The one limit earlier releases had for every download. It stands for each
// provider's until the limits are next saved, which removes it.
const SHARED_LIMIT_KEY = "downloadLimit";

const MIN_LIMIT = 0.1;
const MAX_LIMIT = 1000;

const isSpeedLimit = (limit: unknown): limit is number =>
	typeof limit === "number" &&
	Number.isFinite(limit) &&
	limit >= MIN_LIMIT &&
	limit <= MAX_LIMIT;

const getSpeedLimits = async (): Promise<SpeedLimits> => {
	const read = async (key: string) => {
		const limit = await preferenceStore.get<number>(key);
		return isSpeedLimit(limit) ? limit : undefined;
	};
	const shared = await read(SHARED_LIMIT_KEY);
	return {
		steam: shared ?? (await read(LIMIT_KEYS.steam)),
		torrent: shared ?? (await read(LIMIT_KEYS.torrent)),
		http: shared ?? (await read(LIMIT_KEYS.http)),
		upload: await read(LIMIT_KEYS.upload),
	};
};

/** Saves all limits; undefined is no limit. Checks them all before saving. */
const setSpeedLimits = async (limits: SpeedLimits) => {
	for (const limit of Object.values(limits))
		if (limit !== undefined && !isSpeedLimit(limit))
			throw new LauncherError(
				"errors.preferences.speed_limit",
				`A speed limit must be from ${MIN_LIMIT} to ${MAX_LIMIT} MB/s.`,
			);
	for (const name of ["steam", "torrent", "http", "upload"] as const)
		await savePreference(LIMIT_KEYS[name], limits[name]);
	await savePreference(SHARED_LIMIT_KEY, undefined);
};

/**
 * Seeding a torrent once it finished (see src-tauri/src/providers/torrent/seed.rs):
 * off unless turned on, then until it shared its size `ratio` times or for
 * `minutes`, whichever comes first.
 */
interface SeedPreferences {
	enabled: boolean;
	ratio: number;
	minutes: number;
}

const SEED_RATIOS: readonly number[] = [0.5, 1, 2, 3];
const SEED_MINUTES: readonly number[] = [30, 60, 180, 360];

const getSeedPreferences = async (): Promise<SeedPreferences> => {
	const ratio = await preferenceStore.get<number>("seedRatio");
	const minutes = await preferenceStore.get<number>("seedMinutes");
	return {
		enabled: (await preferenceStore.get<boolean>("seed")) === true,
		ratio: ratio !== undefined && SEED_RATIOS.includes(ratio) ? ratio : 1,
		minutes:
			minutes !== undefined && SEED_MINUTES.includes(minutes) ? minutes : 60,
	};
};

const setSeedPreferences = async ({
	enabled,
	ratio,
	minutes,
}: SeedPreferences) => {
	await savePreference("seed", enabled);
	await savePreference("seedRatio", ratio);
	await savePreference("seedMinutes", minutes);
};

/**
 * The torrent client's settings (see src-tauri/src/download/settings.rs).
 * By default it shares while downloading, on any port, without UPnP, with
 * the DHT.
 */
interface TorrentPreferences {
	upload: boolean;
	dht: boolean;
	upnp: boolean;
	// A fixed port other peers connect to; any port when not set
	port?: number;
}

// Ports below 1024 need special rights on most systems
const isTorrentPort = (port: unknown): port is number =>
	typeof port === "number" &&
	Number.isInteger(port) &&
	port >= 1024 &&
	port <= 65535;

const getTorrentPreferences = async (): Promise<TorrentPreferences> => {
	const port = await preferenceStore.get<number>("torrentPort");
	return {
		upload: (await preferenceStore.get<boolean>("torrentUpload")) !== false,
		dht: (await preferenceStore.get<boolean>("torrentDht")) !== false,
		upnp: (await preferenceStore.get<boolean>("torrentUpnp")) === true,
		port: isTorrentPort(port) ? port : undefined,
	};
};

/** Saves the torrent settings given; the others stay as they are. */
const setTorrentPreferences = async (change: Partial<TorrentPreferences>) => {
	if ("upload" in change) await savePreference("torrentUpload", change.upload);
	if ("dht" in change) await savePreference("torrentDht", change.dht);
	if ("upnp" in change) await savePreference("torrentUpnp", change.upnp);
	if ("port" in change) {
		if (change.port !== undefined && !isTorrentPort(change.port))
			throw new LauncherError(
				"errors.preferences.torrent_port",
				"The port must be a whole number from 1024 to 65535.",
			);
		await savePreference("torrentPort", change.port);
	}
};

/**
 * Whether the downloads the launcher was closed during go on by themselves
 * at the next start; off unless turned on, so they come back paused.
 */
const getContinueDownloads = async () =>
	(await preferenceStore.get<boolean>("continueDownloads")) === true;

const setContinueDownloads = (on: boolean) =>
	savePreference("continueDownloads", on);

/**
 * The hours downloads may run in (see lib/download/schedule): any time
 * unless turned on. The times are kept while it is off.
 */
interface DownloadHoursPreferences extends DownloadHours {
	enabled: boolean;
}

const getDownloadHours = async (): Promise<DownloadHoursPreferences> => {
	const from = await preferenceStore.get<string>("downloadFrom");
	const to = await preferenceStore.get<string>("downloadTo");
	return {
		enabled: (await preferenceStore.get<boolean>("downloadHours")) === true,
		from: isTime(from) ? from : "01:00",
		to: isTime(to) ? to : "07:00",
	};
};

const setDownloadHours = async ({
	enabled,
	from,
	to,
}: DownloadHoursPreferences) => {
	await savePreference("downloadFrom", from);
	await savePreference("downloadTo", to);
	await savePreference("downloadHours", enabled);
};

/**
 * Whether the computer is kept from falling asleep while something downloads
 * or installs; on unless turned off.
 */
const getKeepAwake = async () =>
	(await preferenceStore.get<boolean>("keepAwake")) !== false;

const setKeepAwake = (on: boolean) => savePreference("keepAwake", on);

/**
 * What downloads do while a game runs: go on (unless changed), go on at
 * `limit` MB/s at most, or wait. The limit is kept while it isn't used.
 */
type WhilePlaying = "none" | "limit" | "pause";
const WHILE_PLAYING: readonly string[] = ["none", "limit", "pause"];

interface WhilePlayingPreferences {
	action: WhilePlaying;
	limit: number;
}

const getWhilePlaying = async (): Promise<WhilePlayingPreferences> => {
	const action = await preferenceStore.get<string>("whilePlaying");
	const limit = await preferenceStore.get<number>("whilePlayingLimit");
	return {
		action:
			action && WHILE_PLAYING.includes(action)
				? (action as WhilePlaying)
				: "none",
		limit: isSpeedLimit(limit) ? limit : 2,
	};
};

const setWhilePlaying = async ({ action, limit }: WhilePlayingPreferences) => {
	await savePreference("whilePlayingLimit", limit);
	await savePreference("whilePlaying", action);
};

/** Calls `listener` whenever one of these is saved; resolves to the unsubscribe. */
const onUnattendedChange = async (listener: () => void) => {
	const stops = await Promise.all(
		["keepAwake", "whilePlaying", "whilePlayingLimit"].map((key) =>
			preferenceStore.onKeyChange(key, listener),
		),
	);
	return () => {
		for (const stop of stops) stop();
	};
};

/**
 * What happens when a game's newer files are out: they download on their own,
 * they are only shown, or nothing. A game can have its own (LibraryEntry's
 * `updates`).
 */
const getGameUpdates = async (): Promise<UpdatePolicy> =>
	updatePolicySchema
		.catch("notify")
		.parse(await preferenceStore.get<unknown>("gameUpdates"));

const setGameUpdates = (policy: UpdatePolicy) =>
	savePreference("gameUpdates", policy);

/** Calls `listener` whenever it is saved; resolves to the unsubscribe. */
const onGameUpdatesChange = (listener: () => void) =>
	preferenceStore.onKeyChange("gameUpdates", listener);

/**
 * The settings that go to another computer in a file (see lib/data/transfer).
 * Left out: the account, folders, what depends on this computer (Proton, the
 * torrent client's port), consent to error reports and the update channel,
 * which is chosen after a warning.
 */
const TRANSFERRED = [
	"language",
	"runInBackground",
	"notifications",
	"discordActivity",
	"gameStart",
	"librarySort",
	"browseSort",
	"checkUpdates",
	"gameUpdates",
	"interfaceSize",
	"controllerNavigation",
	"registryRefresh",
	"steamSpeed",
	"downloadHours",
	"downloadFrom",
	"downloadTo",
	"keepAwake",
	"whilePlaying",
	"whilePlayingLimit",
	...Object.values(LIMIT_KEYS),
] as const;

type TransferredSettings = Record<string, string | number | boolean>;

const readTransferred = async (): Promise<TransferredSettings> => {
	const settings: TransferredSettings = {};
	for (const key of TRANSFERRED) {
		const value = await preferenceStore.get<unknown>(key);
		if (
			typeof value === "string" ||
			typeof value === "number" ||
			typeof value === "boolean"
		)
			settings[key] = value;
	}
	return settings;
};

/** Calls `listener` whenever one of them is saved; resolves to the unsubscribe. */
const onTransferredChange = (listener: () => void) =>
	preferenceStore.onChange((key) => {
		if (TRANSFERRED.some((known) => known === key)) listener();
	});

/**
 * Saves those it knows; a value that doesn't fit reads as the default, and
 * undefined goes back to it.
 */
const saveTransferred = async (
	settings: Record<string, TransferredSettings[string] | undefined>,
) => {
	const limits = (["steam", "torrent", "http"] as const).map(
		(name) => LIMIT_KEYS[name],
	);
	// The one limit of earlier releases would win over those that come: it
	// goes to the providers they leave out
	if (limits.some((key) => Object.hasOwn(settings, key))) {
		const shared = await preferenceStore.get<unknown>(SHARED_LIMIT_KEY);
		if (isSpeedLimit(shared)) {
			for (const key of limits)
				if (!Object.hasOwn(settings, key)) await savePreference(key, shared);
			await savePreference(SHARED_LIMIT_KEY, undefined);
		}
	}
	for (const key of TRANSFERRED)
		if (Object.hasOwn(settings, key)) await savePreference(key, settings[key]);
};

const usePreferences = () => {
	const [ready, setReady] = useState(false);
	const [language, updateLanguage] = useState<string>("sys");
	const [storage, updateStorage] = useState<null | string>(null);

	useEffect(() => {
		let live = true;
		const getPreferences = async () => {
			try {
				setReady(false);
				// Application display language
				const savedLanguage = await preferenceStore.get<string>("language");
				updateLanguage(savedLanguage ?? "sys");
				// Default root installation directory
				const savedStorage = await preferenceStore.get<string>("storage");
				if (!savedStorage)
					await preferenceStore.set("storage", DEFAULT_STORAGE);
				updateStorage(savedStorage || DEFAULT_STORAGE);

				// Listen for changes
				return await preferenceStore.onChange((key, value) => {
					if (typeof value !== "string") return;
					switch (key) {
						case "language":
							updateLanguage(value);
							break;
						case "storage":
							updateStorage(value);
							break;
					}
				});
			} catch (err) {
				// The launcher closed meanwhile
				if (!live) return;
				if (err instanceof LauncherError) throw err;
				throw new LauncherError(
					"errors.preferences.get",
					"Failed to load user preferences.",
				);
			} finally {
				setReady(true);
			}
		};
		const preferencesPromise = getPreferences();

		return () => {
			live = false;
			preferencesPromise.then((fn) => fn?.());
		};
	}, []);

	const setLanguage = async (language: string) => {
		try {
			if (!isLanguage(language) && language !== "sys")
				throw new LauncherError(
					"errors.preferences.unsupported_language",
					"The selected display language is not supported.",
					{ language },
				);
			await preferenceStore.set("language", language);
			updateLanguage(language);
		} catch (err) {
			if (err instanceof LauncherError) throw err;
			throw new LauncherError(
				"errors.preferences.update",
				"Failed to update user preferences.",
			);
		}
	};

	const setStorage = async (path: string) => {
		try {
			await preferenceStore.set("storage", path);
			updateStorage(path);
		} catch (err) {
			if (err instanceof LauncherError) throw err;
			throw new LauncherError(
				"errors.preferences.update",
				"Failed to update user preferences.",
			);
		}
	};

	return {
		ready,
		language,
		storage,
		setLanguage,
		setStorage,
	};
};

export type {
	DownloadHoursPreferences,
	FullscreenSettings,
	GameStartAction,
	SeedPreferences,
	SpeedLimits,
	SteamSpeed,
	TorrentPreferences,
	UpdateChannel,
	WhilePlaying,
	WhilePlayingPreferences,
};
export {
	getAccount,
	getAuthorRegistries,
	getBrowsePlatform,
	getBrowseSort,
	getCheckUpdates,
	getCloudChoices,
	getContinueDownloads,
	getControllerNavigation,
	getDiscordActivity,
	getDownloadHours,
	getErrorReports,
	getFullscreenSettings,
	getGameStartAction,
	getGameUpdates,
	getInstallShortcuts,
	getInterfaceSize,
	getKeepAwake,
	getLanguage,
	getLibrarySort,
	getLibraryView,
	getNotifications,
	getProtonTool,
	getRegistryRefresh,
	getRunInBackground,
	getSaveBackupsFolder,
	getSeedPreferences,
	getSeenGuides,
	getSeenVersion,
	getSpeedLimits,
	getSteamSpeed,
	getStorage,
	getThemeName,
	getTorrentPreferences,
	getUmuPrompted,
	getUpdateChannel,
	getWhilePlaying,
	isSpeedLimit,
	isTorrentPort,
	onControllerNavigationChange,
	onGameUpdatesChange,
	onRegistryRefreshChange,
	onTransferredChange,
	onUnattendedChange,
	readTransferred,
	SEED_MINUTES,
	SEED_RATIOS,
	STEAM_SPEEDS,
	saveAccount,
	saveTransferred,
	setAuthorRegistries,
	setBrowsePlatform,
	setBrowseSort,
	setCheckUpdates,
	setCloudChoice,
	setContinueDownloads,
	setControllerNavigation,
	setDiscordActivity,
	setDownloadHours,
	setErrorReports,
	setFullscreenSetting,
	setGameStartAction,
	setGameUpdates,
	setGuideSeen,
	setInstallShortcuts,
	setInterfaceSize,
	setKeepAwake,
	setLibrarySort,
	setLibraryView,
	setNotifications,
	setProtonTool,
	setRegistryRefresh,
	setRunInBackground,
	setSeedPreferences,
	setSeenVersion,
	setSpeedLimits,
	setSteamSpeed,
	setThemeName,
	setTorrentPreferences,
	setUmuPrompted,
	setUpdateChannel,
	setWelcomed,
	setWhilePlaying,
	usePreferences,
	welcomePending,
};
