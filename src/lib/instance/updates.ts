import { outdatedDownloads } from "#lib/download/checksums.js";
import { entryVariant } from "#lib/instance/variants.js";
import { type LaunchTarget, trackedDownloads } from "#lib/launch/instance.js";
import type { DownloadOptions } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails } from "#schema/registry.js";

/** An installed game the registry has newer files for. */
interface GameUpdate extends LaunchTarget {
	// What is outdated: the game's own files, its mods', or both
	outdated: DownloadOptions[];
}

/** The game's own newer files; its mods' are updated by the player only. */
const ownFiles = (outdated: DownloadOptions[]): DownloadOptions[] =>
	outdated.filter((download) => !download.modId);

/**
 * What of an update may download unasked: the game's own files, unless a
 * page they come from takes the player's clicks.
 */
const unasked = ({ outdated }: GameUpdate): DownloadOptions[] => {
	const own = ownFiles(outdated);
	return own.some(({ download }) => download.source === "page") ? [] : own;
};

/**
 * What an entry's update check depends on. Playing a game or changing its
 * arguments writes the entry too, and needs no new check.
 */
const checkKey = (entry: LibraryEntry): string =>
	JSON.stringify([
		entry.installPath,
		entry.os,
		entry.choices,
		entry.mods,
		entry.modVersions,
		entry.modChoices,
		entry.checksums,
	]);

/**
 * The installed game behind an entry, when the registry still has it. One
 * whose files never all came has nothing to update.
 */
const updateTarget = (
	apps: AppDetails[],
	entry: LibraryEntry,
): LaunchTarget | undefined => {
	if (entry.status !== "installed") return undefined;
	const appData = apps.find((app) => app.id === entry.appId);
	const instanceData = appData?.instances.find(
		(instance) => instance.version === entry.instanceId,
	);
	return appData && instanceData
		? {
				appId: entry.appId,
				instanceId: entry.instanceId,
				appData,
				instanceData,
			}
		: undefined;
};

/** The downloads of an installed game the registry has newer files for. */
const findOutdated = async (
	target: LaunchTarget,
	entry: LibraryEntry,
): Promise<DownloadOptions[]> => {
	const os = entryVariant(entry);
	if (!os) return [];
	return outdatedDownloads(
		trackedDownloads(target, entry, os, entry.installPath),
		entry,
		{ askHosts: false },
	);
};

export type { GameUpdate };
export { checkKey, findOutdated, ownFiles, unasked, updateTarget };
