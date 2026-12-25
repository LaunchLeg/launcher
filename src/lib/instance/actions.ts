import { instanceSteps } from "#lib/instance/choices.js";
import { folderKeep } from "#lib/instance/keep.js";
import {
	type LaunchLibrary,
	type LaunchTarget,
	updateDownloads,
} from "#lib/launch/instance.js";
import { enabledMods, installMods, modChoice } from "#lib/mods/core.js";
import { reinstallLocalMods } from "#lib/mods/local.js";
import { settleModOrder } from "#lib/mods/settle.js";
import type { DownloadOptions, JobInput, PatchJob } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { JobRecord } from "#schema/queue.js";
import type { Os } from "#schema/registry.js";

interface VerifyDeps extends Pick<LaunchLibrary, "getEntry" | "updateEntry"> {
	// The download manager's enqueue; failures are reported by it
	enqueue: (
		steps: JobInput[],
		options?: {
			notify?: boolean;
			priority?: boolean;
			retry?: boolean;
			patches?: PatchJob;
			record?: JobRecord;
		},
	) => Promise<void>;
}

/**
 * Re-downloads the instance and runs its patch tasks and install patches
 * again (see instanceSteps), then
 * re-applies the mods that install along with it, since verifying can
 * overwrite their files. Only the given variant's files, with the
 * options `target` records. Failures are
 * reported by the download manager.
 * The registry's current downloads are used, not the copy stored with the
 * library entry: that one is from when the entry was added and lacks any
 * system tags the registry gained since.
 * The checksum records go first: a record is not proof of what is on disk
 * (a Steam verify may have overwritten a mod's files), so every download
 * is checked again and recorded anew. Updates run in order, so this lands
 * before any new record.
 */
const verifyInstance = (
	{ appId, instanceId, appData, instanceData }: LaunchTarget,
	target: LibraryEntry,
	os: Os,
	{ getEntry, updateEntry, enqueue }: VerifyDeps,
) => {
	updateEntry(appId, instanceId, { checksums: undefined }).catch(() => {});
	const own = enqueue(
		instanceSteps(
			appData,
			instanceData,
			{ appId, instanceId, installDir: target.installPath, os },
			target.choices,
		),
		{
			notify: true,
			retry: true,
			record: { kind: "install", appId, instanceId },
		},
	)
		// The instance's own files are there again (see status), and
		// the user's own mods go back over them
		.then(async () => {
			await updateEntry(appId, instanceId, { status: "installed" });
			await reinstallLocalMods(
				{ appId, instanceId },
				target.installPath,
				() => getEntry(appId, instanceId),
				(change) => updateEntry(appId, instanceId, change),
			);
		})
		.catch((err) => console.warn("Restoring your mods failed:", err));
	// A mod that cannot be repaired stops reading as installed
	installMods(
		enabledMods(appData, instanceData, target, os, "install"),
		instanceId,
		target.installPath,
		os,
		{
			appId,
			enqueue: (steps, options) => enqueue(steps, { ...options, retry: true }),
			getEntry: () => getEntry(appId, instanceId),
			setModChoice: (modId, on) =>
				updateEntry(appId, instanceId, modChoice(modId, on)),
			keep: folderKeep(appData),
		},
	)
		.then(() => own)
		// A file several mods have is the one of the mod that wins again
		.then(() =>
			settleModOrder({ appId, instanceId, appData, instanceData }, os, {
				getEntry,
				updateEntry,
				enqueue,
				keep: folderKeep(appData),
			}),
		)
		.catch((err) => console.warn("Putting the mods in order failed:", err));
};

interface UpdateDeps extends VerifyDeps {
	// Told when one of the user's own mods could not go back
	onModError: (err: unknown) => void;
	// Right after what downloads now, rather than behind all that waits
	priority?: boolean;
}

/**
 * Queues the files of `outdated` (see outdatedDownloads), and what has to
 * come again with them. Resolves once they are queued; failures are reported
 * by the download manager. When the instance's own files came again, the
 * user's own mods go back over them.
 */
const updateInstance = async (
	target: LaunchTarget,
	entry: LibraryEntry,
	os: Os,
	outdated: DownloadOptions[],
	{ getEntry, updateEntry, enqueue, onModError, priority }: UpdateDeps,
): Promise<void> => {
	const { appId, instanceId } = target;
	const installDir = entry.installPath;
	const { downloads, steps, patches } = await updateDownloads(
		target,
		{ updateEntry },
		entry,
		os,
		installDir,
		outdated,
	);
	const ownAgain = downloads.some((download) => !download.modId);
	enqueue(steps, {
		priority,
		notify: true,
		retry: true,
		record: { kind: "update", appId, instanceId },
		patches: { appId, instanceId, installDir, patches },
	})
		.then(() =>
			ownAgain
				? reinstallLocalMods(
						{ appId, instanceId },
						installDir,
						() => getEntry(appId, instanceId),
						(change) => updateEntry(appId, instanceId, change),
					).catch(onModError)
				: undefined,
		)
		.then(() =>
			settleModOrder(target, os, {
				getEntry,
				updateEntry,
				enqueue,
				keep: folderKeep(target.appData),
			}).catch(onModError),
		)
		.catch(() => {});
};

export { updateInstance, verifyInstance };
