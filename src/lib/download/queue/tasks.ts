import { LauncherError } from "#lib/core/errors.js";
import { cancelledError, whenStopped } from "#lib/download/index.js";
import type {
	QueueRunners,
	QueueServices,
	Target,
} from "#lib/download/queue/types.js";
import { keptPatch, keptPath, withoutCame } from "#lib/instance/keep.js";
import { isInside } from "#lib/instance/move.js";
import { type ModFilesWatch, patchWork } from "#lib/mods/files.js";
import { notify } from "#lib/system/notify.js";
import {
	gamesDirFiles,
	gamesDirValue,
	usesGamesDir,
	withGamesDir,
} from "#lib/tools/core.js";
import { makeGamesDir } from "#lib/tools/gamesDir.js";
import type { CopyJob, DownloadItem, MoveJob } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { PatchDetails } from "#schema/registry.js";

/*
 * What the download queue runs besides downloads: patches, moves and copies.
 * Each throws what it failed with; the queue ends its item either way.
 */

/** What a task reaches of the queue. */
interface TaskContext {
	/** The current ones: they change while a long task runs */
	services: () => QueueServices;
	runners: QueueRunners;
	modFiles: ModFilesWatch;
	/** Stops once the user cancels it */
	signal: AbortSignal;
	/** Changes the task's item, until it is stopped */
	patchItem: (change: (current: DownloadItem) => Partial<DownloadItem>) => void;
	entryAt: (target: Target) => LibraryEntry | undefined;
	modFolder: (
		target: Target,
	) => { appId: string; instanceId: string; dir: string } | undefined;
	gameName: (target: Target) => string;
	updateKeptPatched: (
		target: Target,
		change: (patched: string[]) => string[],
	) => Promise<void>;
	reportFailure: (error: LauncherError, failed: Target) => void;
	/** Stops everything going into a folder */
	cancel: (installDir: string) => void;
}

/** What a task leaves to do once its item ended well. */
type After = (() => void) | undefined;

/** A tool's games folder as {gamesDir} puts it in (see withGamesDir). */
const gamesDirOf = async (
	services: QueueServices,
	entry: LibraryEntry | undefined,
): Promise<string> => {
	const gamesDir = entry ? await services.gamesDir?.(entry.appId) : undefined;
	// Never written into a file as it is
	if (!gamesDir)
		throw new LauncherError(
			"errors.patch.games_dir",
			"Only a tool's patches can use {gamesDir}",
		);
	return gamesDirValue(gamesDir);
};

const patchTask = async (
	ctx: TaskContext,
	item: DownloadItem,
	listed: PatchDetails,
): Promise<After> => {
	const { services, runners, signal, patchItem } = ctx;
	const entry = ctx.entryAt(item);
	// A tool's games folder, for {gamesDir}: the kept files naming
	// another one are written again
	const gamesDir = usesGamesDir(listed)
		? await gamesDirOf(services(), entry)
		: undefined;
	const patched =
		gamesDir !== undefined && entry?.gamesDir !== gamesDir
			? withoutCame(
					entry?.keptPatched ?? [],
					gamesDirFiles(listed).map(keptPath),
				)
			: (entry?.keptPatched ?? []);
	// A kept file the player has had since its patch tasks ran stays
	// as it is
	const { patch, kept } = item.keep
		? await keptPatch(item.installDir, listed, item.keep, patched, runners.keep)
		: { patch: listed, kept: [] };
	const writesGamesDir = gamesDir !== undefined && usesGamesDir(patch);
	if (writesGamesDir) await makeGamesDir(gamesDir);
	await ctx.modFiles.watch(
		ctx.modFolder(item),
		patchWork(patch),
		item.keep ?? [],
		() =>
			runners.patch(writesGamesDir ? withGamesDir(patch, gamesDir) : patch, {
				id: item.id,
				instanceId: item.instanceId,
				installDir: item.installDir,
				...(item.keep && { keep: item.keep }),
				signal,
				patchItem,
				runScript: (request) =>
					services().runScript(request, () => ctx.cancel(request.installDir)),
			}),
	);
	if (signal.aborted) throw cancelledError();
	if (writesGamesDir && entry)
		await services().updateEntry(entry.appId, entry.instanceId, () => ({
			gamesDir,
		}));
	if (kept.length)
		await ctx.updateKeptPatched(item, (patched) => [
			...new Set([...patched, ...kept]),
		]);
	return undefined;
};

/** Moves a game's files to another folder. */
const moveTask = async (
	ctx: TaskContext,
	item: DownloadItem,
	job: MoveJob,
): Promise<After> => {
	const { services, runners, signal, patchItem } = ctx;
	const game = ctx.gameName(item);
	const { t } = services();
	const games = await services().toolGamesOf?.(job.appId, job.instanceId);
	if (games && !isInside(job.to, games))
		throw new LauncherError(
			"errors.move.outside_games",
			"The game's tool looks for it in its games folder only",
			{ path: games },
		);
	// A download cancelled just before may still be writing
	await whenStopped(item.installDir);
	const { copied, leftover } = await runners.move(job, {
		id: item.id,
		signal,
		patchItem,
		entries: () => services().entries,
		updateEntry: (appId, instanceId, change) =>
			services().updateEntry(appId, instanceId, change),
	});
	await ctx.modFiles.moved({
		appId: job.appId,
		instanceId: job.instanceId,
		dir: job.to,
	});
	return () => {
		// On the same drive it takes no time
		if (copied)
			notify(
				t("notifications.move.done.title", { game }),
				t("notifications.move.done.body"),
			);
		if (leftover) ctx.reportFailure(leftover, item);
	};
};

/** Copies a game Steam has installed to an instance folder. */
const copyTask = async (
	ctx: TaskContext,
	item: DownloadItem,
	job: CopyJob,
): Promise<After> => {
	const { services, runners, signal, patchItem } = ctx;
	await whenStopped(item.installDir);
	await runners.copy(job, {
		id: item.id,
		signal,
		patchItem,
		withAccount: (needed, attempt) => services().withAccount(needed, attempt),
	});
	return undefined;
};

export type { After, TaskContext };
export { copyTask, moveTask, patchTask };
