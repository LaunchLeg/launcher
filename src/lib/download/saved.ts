import { LauncherError } from "#lib/core/errors.js";
import type { DownloadQueue, RestoredJob } from "#lib/download/queue.js";
import { updateInstance } from "#lib/instance/actions.js";
import { isSupportedInstance } from "#lib/instance/choices.js";
import {
	type InstallDeps,
	installFiles,
	installUpgrade,
	installWithMods,
} from "#lib/instance/install.js";
import { findOutdated, updateTarget } from "#lib/instance/updates.js";
import { entryVariant } from "#lib/instance/variants.js";
import { availableMods } from "#lib/mods/core.js";
import { fetchLocalMod, usableLocalModsOf } from "#lib/mods/local.js";
import { isSupportedMod } from "#lib/mods/parts.js";
import type { SavedJob } from "#schema/queue.js";
import type { AppDetails } from "#schema/registry.js";

/*
 * The download queue across restarts. What is kept says what each job was
 * for (schema/queue); its steps are put together again from the library and
 * the registry as they are now, the way the page that first queued it does.
 */

// Changes come in bursts, and progress all the time
const SAVE_AFTER_MS = 500;

/**
 * Saves the queue's jobs a moment after they change, until the returned
 * function is called.
 */
const keepQueueSaved = (
	queue: Pick<DownloadQueue, "subscribe" | "savedJobs">,
	save: (jobs: SavedJob[]) => Promise<void>,
): (() => void) => {
	let saved: string | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	// One write at a time
	let writing = Promise.resolve();
	const look = () => {
		timer = undefined;
		const jobs = queue.savedJobs();
		const text = JSON.stringify(jobs);
		if (text === saved) return;
		saved = text;
		writing = writing
			.then(() => save(jobs))
			.catch((err) => console.warn("Saving the queue failed:", err));
	};
	const later = () => {
		timer ??= setTimeout(look, SAVE_AFTER_MS);
	};
	later();
	const unsubscribe = queue.subscribe(later);
	return () => {
		unsubscribe();
		clearTimeout(timer);
	};
};

interface RestoreDeps extends InstallDeps {
	apps: AppDetails[];
	// Brings back kept files a download left aside (DownloadQueue.restoreKept)
	restoreKept: (installDir: string) => Promise<number>;
	// A version its game no longer lists can't be downloaded (see
	// lib/library/unlisted)
	isUnlisted: (appId: string, instanceId: string) => boolean;
	// Whether what was not paused goes on by itself, or waits for the user
	resume: boolean;
}

const toRestored = (job: SavedJob, resume: boolean): RestoredJob => ({
	done: job.done,
	kept: job.kept,
	// What failed waits for a retry
	paused: !job.error && (job.paused || !resume),
	error: job.error && new LauncherError(job.error.key, "", job.error.params),
});

/**
 * Queues the jobs of the last run again, in their order. One whose game, mod
 * or folder is gone is left out. Resolves once they are queued.
 */
const restoreQueue = async (
	jobs: SavedJob[],
	deps: RestoreDeps,
): Promise<void> => {
	const { apps, getEntry, updateEntry, onError, resume } = deps;
	// The files the player keeps come back before anything is asked for
	for (const dir of new Set(jobs.map((job) => job.installDir)))
		await deps
			.restoreKept(dir)
			.catch((err) => console.warn("Bringing back kept files failed:", err));

	const withMods = new Set<string>();
	for (const job of jobs) {
		const { kind, appId, instanceId, installDir } = job;
		const entry = getEntry(appId, instanceId);
		if (!entry) continue;
		const restored = toRestored(job, resume);
		const enqueue: InstallDeps["enqueue"] = (steps, options) =>
			deps.enqueue(steps, { ...options, restored });

		if (kind === "localMod") {
			const mod = usableLocalModsOf(entry).find((m) => m.id === job.modId);
			if (mod)
				fetchLocalMod({ appId, instanceId }, mod, job.extract, enqueue).catch(
					onError,
				);
			continue;
		}

		const appData = apps.find((app) => app.id === appId);
		const instanceData = appData?.instances.find(
			(instance) => instance.version === instanceId,
		);
		const os = entryVariant(entry);
		if (!appData || !instanceData || !os) continue;
		if (entry.installPath !== installDir) continue;
		if (!isSupportedInstance(appData, instanceData)) continue;
		const target = { appId, instanceId, appData, instanceData };
		const place = { ...entry, os };

		if (kind === "install") {
			if (deps.isUnlisted(appId, instanceId)) continue;
			const options = { place, shortcuts: job.shortcuts };
			if (entry.replaces)
				installUpgrade(target, options, { ...deps, enqueue }, deps.enqueue);
			else installFiles(target, options, { ...deps, enqueue });
		} else if (kind === "update") {
			if (!updateTarget(apps, entry)) continue;
			// What came before the restart is recorded, and not outdated
			try {
				const outdated = await findOutdated(target, entry);
				if (outdated.length)
					await updateInstance(target, entry, os, outdated, {
						getEntry,
						updateEntry,
						enqueue,
						onModError: onError,
					});
			} catch (err) {
				console.warn(`Queuing the update of ${appId} again failed:`, err);
			}
		} else {
			// Together, so one that needs another knows how that one ended
			if (withMods.has(installDir)) continue;
			withMods.add(installDir);
			const saved = new Map(
				jobs.flatMap((other) =>
					other.kind === "mod" && other.modId && other.installDir === installDir
						? [[other.modId, other] as const]
						: [],
				),
			);
			const mods = availableMods(appData, instanceData, os).filter(
				(mod) => saved.has(mod.id) && isSupportedMod(mod),
			);
			installWithMods(mods, target, place, {
				...deps,
				enqueue: (steps, options) => {
					const from = saved.get(options?.record?.modId ?? "");
					return deps.enqueue(steps, {
						...options,
						...(from && { restored: toRestored(from, resume) }),
					});
				},
			});
		}
	}
};

export type { RestoreDeps };
export { keepQueueSaved, restoreQueue };
