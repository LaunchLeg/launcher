import { exists, readDir } from "@tauri-apps/plugin-fs";
import { invokeCommand, toLauncherError } from "#lib/core/errors.js";
import type { LibraryEntry } from "#schema/library.js";

/*
 * A first install that never finished: the only time the launcher offers to
 * delete what it downloaded. An update or a repair of an installed game is
 * never one, as its folder also holds the user's saves and mods.
 */

const FAILED = "errors.launcher.uninstall_failed";

/**
 * Whether nothing is in the folder a download is about to go into, so all
 * that will be there came with it. A folder that can't be read counts as used.
 */
const isFreshFolder = async (dir: string): Promise<boolean> => {
	try {
		return !(await exists(dir)) || (await readDir(dir)).length === 0;
	} catch {
		return false;
	}
};

/**
 * Whether the folder still holds only what its first download brought, when
 * that one is tried again after `entry` was made by the try before.
 */
const stillOwnFolder = (entry: LibraryEntry | undefined, dir: string) =>
	!!entry?.createdFolder &&
	entry.installPath === dir &&
	entry.status !== "installed" &&
	!entry.lastLaunchedAt;

/** Whether `installDir` is one game's first install that never finished. */
const isUnfinished = (entries: LibraryEntry[], installDir: string): boolean => {
	const inFolder = entries.filter((entry) => entry.installPath === installDir);
	return inFolder.length === 1 && stillOwnFolder(inFolder[0], installDir);
};

/**
 * Deletes an unfinished install's files and its library entry. A file just
 * written can stay locked for a moment (an antivirus reads it), so it is
 * tried a few times.
 */
const deleteUnfinished = async (
	entries: LibraryEntry[],
	installDir: string,
	{
		getEntry,
		removeEntry,
	}: {
		getEntry: (appId: string, instanceId: string) => LibraryEntry | undefined;
		removeEntry: (appId: string, instanceId: string) => Promise<void>;
	},
	retryAfter = [500, 1500, 3000],
): Promise<void> => {
	if (!isUnfinished(entries, installDir)) return;
	const entry = entries.find((e) => e.installPath === installDir);
	if (!entry) return;
	// It may have finished just before the cancel reached it
	if (!stillOwnFolder(getEntry(entry.appId, entry.instanceId), installDir))
		return;
	for (let attempt = 0; ; attempt++) {
		try {
			await invokeCommand<boolean>("uninstall_instance", {
				installDir,
				executable: "",
				// There is no game in it yet
				force: true,
				keep: entries.flatMap((e) =>
					e.installPath === installDir ? [] : [e.installPath],
				),
				appId: entry.appId,
			});
			break;
		} catch (err) {
			const error = toLauncherError(err, FAILED);
			if (error.key !== FAILED || attempt >= retryAfter.length) throw error;
			await new Promise((resolve) => setTimeout(resolve, retryAfter[attempt]));
		}
	}
	await removeEntry(entry.appId, entry.instanceId);
};

export { deleteUnfinished, isFreshFolder, isUnfinished, stillOwnFolder };
