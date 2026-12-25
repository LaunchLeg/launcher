import { invokeCommand } from "#lib/core/errors.js";
import {
	getSeedPreferences,
	getSpeedLimits,
	getSteamSpeed,
	getTorrentPreferences,
} from "#lib/settings/preferences.js";

// MB/s as the settings show it, in bytes per second; none is left out
const bytesPerSecond = (limit?: number) =>
	limit === undefined ? undefined : Math.round(limit * 1024 * 1024);

// The limit while a game runs, in MB/s, see setLimitWhilePlaying
let playingLimit: number | undefined;

// A provider's own limit, or the one during a game when that is lower
const lower = (limit?: number) =>
	bytesPerSecond(
		playingLimit === undefined
			? limit
			: Math.min(limit ?? Infinity, playingLimit),
	);

/**
 * Hands the saved download settings to the backend
 * (src-tauri/src/download/settings.rs), which starts every download with
 * them. Call it at startup and after one of them changed; a download already
 * running keeps what it started with, but for the speed limits.
 */
const syncTransferSettings = async () =>
	invokeCommand<void>("set_transfer_settings", {
		settings: {
			steamSpeed: await getSteamSpeed(),
			// Without a port (left out of the JSON), the backend takes any
			torrent: await getTorrentPreferences(),
			limits: await getSpeedLimits().then((limits) => ({
				steam: lower(limits.steam),
				torrent: lower(limits.torrent),
				http: lower(limits.http),
				upload: bytesPerSecond(limits.upload),
			})),
			seed: await getSeedPreferences(),
		},
	});

/** Holds every download to a limit in MB/s while a game runs, or lets go. */
const setLimitWhilePlaying = async (limit: number | undefined) => {
	if (limit === playingLimit) return;
	playingLimit = limit;
	await syncTransferSettings();
};

export { setLimitWhilePlaying, syncTransferSettings };
