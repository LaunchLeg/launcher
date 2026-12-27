import { LauncherError } from "#lib/core/errors.js";
import { isCancelled } from "#lib/download/cancel.js";
import type { QueueOptions } from "#lib/download/items.js";
import type { DownloadQueue } from "#lib/download/queue.js";
import { instanceSteps } from "#lib/instance/choices.js";
import { folderKeep } from "#lib/instance/keep.js";
import {
	alsoKeeping,
	forgetReplaced,
	restoreReplaced,
	type UpgradeLibrary,
} from "#lib/instance/upgrade.js";
import type { LaunchLibrary, LaunchTarget } from "#lib/launch/instance.js";
import { shownVersion } from "#lib/library/renamed.js";
import { enabledMods, installMods, modChoice } from "#lib/mods/core.js";
import { reinstallLocalMods } from "#lib/mods/local.js";
import { settleModOrder } from "#lib/mods/settle.js";
import { createShortcuts, type ShortcutPlace } from "#lib/system/shortcuts.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails, ModDetails, Os } from "#schema/registry.js";

/*
 * What installs a game's files and mods, from the install dialog and again
 * after a restart (see lib/download/saved).
 */

interface InstallDeps
	extends Pick<LaunchLibrary, "getEntry" | "updateEntry">,
		Pick<UpgradeLibrary, "addEntry" | "removeEntry"> {
	enqueue: DownloadQueue["enqueue"];
	// The app with the images kept for it (see useRegistry)
	keptApp: (appId: string) => Promise<AppDetails | undefined>;
	// Told of what goes wrong once the files are there
	onError: (err: unknown) => void;
}

interface InstallFilesOptions extends QueueOptions {
	// Where it goes and what was picked for it, as the library records it
	place: Pick<LibraryEntry, "installPath" | "choices"> & { os: Os };
	// Where to put shortcuts, once the game is there
	shortcuts?: ShortcutPlace[];
}

/**
 * Queues an instance's own files. Once they and its patch tasks are there it
 * counts as installed: one that needs a mod for its executable now waits for
 * that, not for a download. The user's own mods that are on go in then.
 * Failures are reported by the download manager. Resolves with whether it
 * got there.
 *
 * One that replaces a delisted version (see lib/instance/upgrade) puts that
 * back when it fails or is cancelled before any file changed.
 */
const installFiles = (
	{ appId, instanceId, appData, instanceData }: LaunchTarget,
	{ place, shortcuts = [], manifests, sizes }: InstallFilesOptions,
	deps: InstallDeps,
): Promise<boolean> => {
	const { getEntry, updateEntry, enqueue, keptApp, onError } = deps;
	const { installPath: installDir, choices, os } = place;
	const replaces = getEntry(appId, instanceId)?.replaces;
	let changed = !!replaces?.changed;
	return enqueue(
		instanceSteps(
			alsoKeeping(appData, replaces?.keep ?? []),
			instanceData,
			{ appId, instanceId, installDir, os },
			choices,
		),
		{
			manifests,
			sizes,
			notify: true,
			// A failure waits on the game's page and on the Downloads page, unless
			// there is a version to put back
			retry: !replaces || changed,
			...(replaces &&
				!changed && {
					onChange: () => {
						changed = true;
						updateEntry(appId, instanceId, (entry) =>
							entry.replaces
								? { replaces: { ...entry.replaces, changed: true } }
								: {},
						).catch((err) =>
							console.warn("Recording the changed files failed:", err),
						);
					},
				}),
			record: {
				kind: "install",
				appId,
				instanceId,
				...(shortcuts.length && { shortcuts }),
			},
		},
	)
		.then(async () => {
			const added = getEntry(appId, instanceId);
			await updateEntry(appId, instanceId, {
				status: "installed",
				replaces: undefined,
			});
			if (added?.replaces)
				await forgetReplaced(appData, added, deps).catch((err) =>
					console.warn("Forgetting the replaced version failed:", err),
				);
			// With the images kept now that it is installed: one from a
			// server could not be drawn
			if (shortcuts.length)
				await createShortcuts(
					(await keptApp(appId)) ?? appData,
					instanceData,
					shortcuts,
				).catch(onError);
			await reinstallLocalMods(
				{ appId, instanceId },
				installDir,
				() => getEntry(appId, instanceId),
				(change) => updateEntry(appId, instanceId, change),
			).catch(onError);
			return true;
		})
		.catch(async (err) => {
			const added = getEntry(appId, instanceId);
			if (!added?.replaces || changed) return false;
			try {
				await restoreReplaced(added, deps);
				if (!isCancelled(err))
					onError(
						new LauncherError(
							"errors.launcher.upgrade_kept",
							"The new version could not be downloaded",
							{ version: instanceData.name ?? shownVersion(instanceData) },
						),
					);
			} catch (undo) {
				onError(undo);
			}
			return false;
		});
};

/**
 * Queues mods that install along with an instance, each on its own so a
 * failed one is not recorded as installed (see installMods), then puts them
 * in the order picked.
 */
const installWithMods = (
	mods: ModDetails[],
	target: LaunchTarget,
	{ installPath, os }: InstallFilesOptions["place"],
	{
		getEntry,
		updateEntry,
		enqueue,
	}: Pick<InstallDeps, "getEntry" | "updateEntry" | "enqueue">,
): Promise<void> => {
	const { appId, instanceId, appData } = target;
	const keep = folderKeep(appData);
	return installMods(mods, instanceId, installPath, os, {
		appId,
		enqueue: (steps, options) => enqueue(steps, { ...options, retry: true }),
		keep,
		getEntry: () => getEntry(appId, instanceId),
		setModChoice: (modId, on) =>
			updateEntry(appId, instanceId, modChoice(modId, on)),
	})
		.then(() =>
			settleModOrder(target, os, { getEntry, updateEntry, enqueue, keep }),
		)
		.catch((err) => console.warn("Putting the mods in order failed:", err));
};

/**
 * Queues a version that replaces a delisted one, then its mods: not before
 * its files are there, as the old version may come back until then.
 */
const installUpgrade = async (
	target: LaunchTarget,
	options: InstallFilesOptions,
	deps: InstallDeps,
	// The mods' queueing, when it isn't the files' (after a restart)
	enqueue: InstallDeps["enqueue"] = deps.enqueue,
): Promise<boolean> => {
	const { appId, instanceId, appData, instanceData } = target;
	const { place } = options;
	const keep = deps.getEntry(appId, instanceId)?.replaces?.keep ?? [];
	if (!(await installFiles(target, options, deps))) return false;
	await installWithMods(
		enabledMods(
			appData,
			instanceData,
			deps.getEntry(appId, instanceId),
			place.os,
			"install",
		),
		{ ...target, appData: alsoKeeping(appData, keep) },
		place,
		{ ...deps, enqueue },
	);
	return true;
};

export type { InstallDeps };
export { installFiles, installUpgrade, installWithMods };
