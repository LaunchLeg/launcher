import { useEffect, useState } from "react";
import { useGuides } from "#components/providers/guide.js";
import { applyLanguage } from "#components/providers/translation.js";
import {
	launcherDraftScope,
	useDraft,
	useInstantSave,
} from "#components/settings/draft.js";
import { useErrors } from "#lib/core/hooks.js";
import { AVAILABLE_LANGUAGES } from "#lib/core/i18n.js";
import { syncTransferSettings } from "#lib/download/transfer.js";
import {
	type GameStartAction,
	getCheckUpdates,
	getDiscordActivity,
	getGameStartAction,
	getNotifications,
	getProtonTool,
	getRegistryRefresh,
	getRunInBackground,
	getSeedPreferences,
	getSpeedLimits,
	getSteamSpeed,
	getTorrentPreferences,
	getUpdateChannel,
	type SeedPreferences,
	type SpeedLimits,
	type SteamSpeed,
	setCheckUpdates,
	setDiscordActivity,
	setGameStartAction,
	setNotifications,
	setProtonTool,
	setRegistryRefresh,
	setRunInBackground,
	setSeedPreferences,
	setSpeedLimits,
	setSteamSpeed,
	setTorrentPreferences,
	setUpdateChannel,
	type TorrentPreferences,
	type UpdateChannel,
	usePreferences,
} from "#lib/settings/preferences.js";
import { syncPresence } from "#lib/system/presence.js";
import { syncTray } from "#lib/system/tray.js";
import updateLauncher from "#lib/system/updater.js";

// The switches and selects, saved as soon as they change
const INSTANT = [
	"language",
	"protonTool",
	"runInBackground",
	"notifications",
	"discordActivity",
	"steamSpeed",
	"gameStart",
	"checkUpdates",
	"updateChannel",
	"registryRefresh",
	"torrentUpload",
	"torrentDht",
	"torrentUpnp",
	"seedEnabled",
	"seedRatio",
	"seedMinutes",
] as const;

/**
 * The launcher's settings as saved, and the draft its sections edit: the
 * typed ones and the folder wait to be applied, the rest is saved at once.
 */
const useLauncherSettings = (linux: boolean) => {
	const preferences = usePreferences();
	const { showError } = useErrors();
	const { saves } = useGuides();
	// The default Proton build, as saved; empty is Automatic
	const [protonTool, setSavedProtonTool] = useState("");
	// Both as saved: off and on until read
	const [runInBackground, setSavedRunInBackground] = useState(false);
	const [notifications, setSavedNotifications] = useState(true);
	const [discordActivity, setSavedDiscordActivity] = useState(true);
	const [steamSpeed, setSavedSteamSpeed] = useState<SteamSpeed>("normal");
	const [gameStart, setSavedGameStart] = useState<GameStartAction>("none");
	const [checkUpdates, setSavedCheckUpdates] = useState(true);
	const [updateChannel, setSavedUpdateChannel] =
		useState<UpdateChannel>("stable");
	const [limits, setSavedLimits] = useState<SpeedLimits>({});
	const [seed, setSavedSeed] = useState<SeedPreferences>({
		enabled: false,
		ratio: 1,
		minutes: 60,
	});
	// Minutes as text, "" for the brand's interval
	const [registryRefresh, setSavedRegistryRefresh] = useState("");
	// The torrent client's settings, as saved; the defaults until read
	const [torrent, setSavedTorrent] = useState<TorrentPreferences>({
		upload: true,
		dht: true,
		upnp: false,
	});

	useEffect(() => {
		getRunInBackground()
			.then(setSavedRunInBackground)
			.catch(() => {});
		getNotifications()
			.then(setSavedNotifications)
			.catch(() => {});
		getDiscordActivity()
			.then(setSavedDiscordActivity)
			.catch(() => {});
		getSteamSpeed()
			.then(setSavedSteamSpeed)
			.catch(() => {});
		getSpeedLimits()
			.then(setSavedLimits)
			.catch(() => {});
		getGameStartAction()
			.then(setSavedGameStart)
			.catch(() => {});
		getCheckUpdates()
			.then(setSavedCheckUpdates)
			.catch(() => {});
		getUpdateChannel()
			.then(setSavedUpdateChannel)
			.catch(() => {});
		getRegistryRefresh()
			.then((minutes) => setSavedRegistryRefresh(minutes?.toString() ?? ""))
			.catch(() => {});
	}, []);

	// Again after the torrent guide saved some (see components/providers/guide)
	// biome-ignore lint/correctness/useExhaustiveDependencies: read again after each save there
	useEffect(() => {
		getTorrentPreferences()
			.then(setSavedTorrent)
			.catch(() => {});
		getSeedPreferences()
			.then(setSavedSeed)
			.catch(() => {});
	}, [saves]);

	useEffect(() => {
		if (!linux) return;
		getProtonTool()
			.then((tool) => setSavedProtonTool(tool ?? ""))
			.catch(() => {});
	}, [linux]);

	// A saved language this launcher no longer has reads as the system one
	const selectedLanguage = AVAILABLE_LANGUAGES.includes(preferences.language)
		? preferences.language
		: "sys";

	const settings = {
		language: selectedLanguage,
		storage: preferences.storage ?? "",
		protonTool,
		runInBackground,
		notifications,
		discordActivity,
		steamSpeed,
		gameStart,
		checkUpdates,
		updateChannel,
		registryRefresh,
		torrentUpload: torrent.upload,
		torrentDht: torrent.dht,
		torrentUpnp: torrent.upnp,
		// Typed as text; empty is any port
		torrentPort: torrent.port === undefined ? "" : String(torrent.port),
		// MB/s typed as text; empty is no limit
		steamLimit: limits.steam?.toString() ?? "",
		torrentLimit: limits.torrent?.toString() ?? "",
		httpLimit: limits.http?.toString() ?? "",
		uploadLimit: limits.upload?.toString() ?? "",
		seedEnabled: seed.enabled,
		// Options are text: the select's values
		seedRatio: String(seed.ratio),
		seedMinutes: String(seed.minutes),
	};
	// The typed settings and the folder wait in a draft until applied; the
	// switches and selects are saved right away (see INSTANT)
	const draft = useDraft(launcherDraftScope("launcher"), settings);
	const [applying, setApplying] = useState(false);

	// Saves these changes, each on its own, and returns the ones that worked.
	// A setting saved together with others takes their saved values: what is
	// still being typed in those is not applied along.
	const save = async (changes: Partial<typeof settings>) => {
		const saved: Partial<typeof settings> = {};
		const next = { ...settings, ...changes };
		if (changes.language !== undefined) {
			try {
				// "sys" follows the OS language
				await preferences.setLanguage(changes.language);
				await applyLanguage(changes.language);
				saved.language = changes.language;
			} catch (err) {
				await showError(err);
			}
		}
		if (changes.storage) {
			try {
				await preferences.setStorage(changes.storage);
				saved.storage = changes.storage;
			} catch (err) {
				await showError(err);
			}
		}
		// Empty is a choice too: back to Automatic
		if (changes.protonTool !== undefined) {
			try {
				await setProtonTool(changes.protonTool);
				setSavedProtonTool(changes.protonTool);
				saved.protonTool = changes.protonTool;
			} catch (err) {
				await showError(err);
			}
		}
		if (changes.runInBackground !== undefined) {
			try {
				await setRunInBackground(changes.runInBackground);
				setSavedRunInBackground(changes.runInBackground);
				saved.runInBackground = changes.runInBackground;
				// The tray icon comes and goes with it
				await syncTray();
			} catch (err) {
				await showError(err, { defaultKey: "errors.tray.failed" });
			}
		}
		if (changes.notifications !== undefined) {
			try {
				await setNotifications(changes.notifications);
				setSavedNotifications(changes.notifications);
				saved.notifications = changes.notifications;
			} catch (err) {
				await showError(err);
			}
		}
		if (changes.discordActivity !== undefined) {
			try {
				await setDiscordActivity(changes.discordActivity);
				setSavedDiscordActivity(changes.discordActivity);
				saved.discordActivity = changes.discordActivity;
				// Shown or cleared at once
				await syncPresence();
			} catch (err) {
				await showError(err);
			}
		}
		if (changes.gameStart !== undefined) {
			try {
				await setGameStartAction(changes.gameStart);
				setSavedGameStart(changes.gameStart);
				saved.gameStart = changes.gameStart;
			} catch (err) {
				await showError(err);
			}
		}
		if (changes.checkUpdates !== undefined) {
			try {
				await setCheckUpdates(changes.checkUpdates);
				setSavedCheckUpdates(changes.checkUpdates);
				saved.checkUpdates = changes.checkUpdates;
			} catch (err) {
				await showError(err);
			}
		}
		if (changes.updateChannel !== undefined) {
			try {
				await setUpdateChannel(changes.updateChannel);
				setSavedUpdateChannel(changes.updateChannel);
				saved.updateChannel = changes.updateChannel;
				// What the other channel has is offered at once
				updateLauncher().catch((err) => showError(err));
			} catch (err) {
				await showError(err);
			}
		}
		if (changes.registryRefresh !== undefined) {
			try {
				const value = changes.registryRefresh;
				// The registry manager picks the new interval up at once
				await setRegistryRefresh(value === "" ? undefined : Number(value));
				setSavedRegistryRefresh(value);
				saved.registryRefresh = value;
			} catch (err) {
				await showError(err);
			}
		}
		if (changes.steamSpeed !== undefined) {
			try {
				await setSteamSpeed(changes.steamSpeed);
				setSavedSteamSpeed(changes.steamSpeed);
				saved.steamSpeed = changes.steamSpeed;
				// Downloads from now on start with it
				await syncTransferSettings();
			} catch (err) {
				await showError(err);
			}
		}
		if (
			changes.steamLimit !== undefined ||
			changes.torrentLimit !== undefined ||
			changes.httpLimit !== undefined ||
			changes.uploadLimit !== undefined
		) {
			try {
				const limit = (text: string) =>
					text.trim() ? Number(text) : undefined;
				const limits: SpeedLimits = {
					steam: limit(next.steamLimit),
					torrent: limit(next.torrentLimit),
					http: limit(next.httpLimit),
					upload: limit(next.uploadLimit),
				};
				// Checks them all before saving anything
				await setSpeedLimits(limits);
				setSavedLimits(limits);
				saved.steamLimit = next.steamLimit;
				saved.torrentLimit = next.torrentLimit;
				saved.httpLimit = next.httpLimit;
				saved.uploadLimit = next.uploadLimit;
				// Running downloads slow down or speed up at once
				await syncTransferSettings();
			} catch (err) {
				await showError(err);
			}
		}
		if (
			changes.seedEnabled !== undefined ||
			changes.seedRatio !== undefined ||
			changes.seedMinutes !== undefined
		) {
			try {
				const seed: SeedPreferences = {
					enabled: next.seedEnabled,
					ratio: Number(next.seedRatio),
					minutes: Number(next.seedMinutes),
				};
				await setSeedPreferences(seed);
				setSavedSeed(seed);
				saved.seedEnabled = seed.enabled;
				saved.seedRatio = String(seed.ratio);
				saved.seedMinutes = String(seed.minutes);
				// Turned off, what seeds stops now; the rest is for the
				// next torrent that finishes
				await syncTransferSettings();
			} catch (err) {
				await showError(err);
			}
		}
		const torrentChanged =
			changes.torrentUpload !== undefined ||
			changes.torrentDht !== undefined ||
			changes.torrentUpnp !== undefined ||
			changes.torrentPort !== undefined;
		if (torrentChanged) {
			try {
				const port = next.torrentPort.trim();
				const torrent: TorrentPreferences = {
					upload: next.torrentUpload,
					dht: next.torrentDht,
					upnp: next.torrentUpnp,
					port: port ? Number(port) : undefined,
				};
				// Checks the port before saving anything
				await setTorrentPreferences(torrent);
				setSavedTorrent(torrent);
				saved.torrentUpload = torrent.upload;
				saved.torrentDht = torrent.dht;
				saved.torrentUpnp = torrent.upnp;
				saved.torrentPort = port;
				// The client takes them when it next starts
				await syncTransferSettings();
			} catch (err) {
				await showError(err);
			}
		}
		return saved;
	};

	// One that fails stays in the draft
	const handleApply = async () => {
		if (!draft.count) return;
		setApplying(true);
		try {
			draft.applied(await save(draft.changes));
		} finally {
			setApplying(false);
		}
	};
	const waiting = useInstantSave(draft, INSTANT, async (changes) => {
		await save(changes);
	});

	return {
		draft,
		limits,
		waiting,
		applying,
		apply: handleApply,
	};
};

type LauncherDraft = ReturnType<typeof useLauncherSettings>["draft"];

export type { LauncherDraft };
export { useLauncherSettings };
