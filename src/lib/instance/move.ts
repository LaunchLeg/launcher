import { Channel } from "@tauri-apps/api/core";
import {
	invokeCommand,
	LauncherError,
	toLauncherError,
} from "#lib/core/errors.js";
import { cancelledError, stopCommand } from "#lib/download/cancel.js";
import type { PatchItem } from "#lib/download/items.js";
import { entryVariant } from "#lib/instance/variants.js";
import { instanceExecutable } from "#lib/mods/core.js";
import {
	type DownloadState,
	DownloadStatus,
	type MoveJob,
} from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails } from "#schema/registry.js";

/*
 * Moving an installed game to another folder (src-tauri/src/files/relocate.rs).
 * The order keeps the game whole wherever it stops: the files are in the new
 * folder first, then the library names it, and only then the old one goes.
 */

interface MoveContext {
	// The queue's id of the move, which cancels it
	id: string;
	signal: AbortSignal;
	patchItem: PatchItem;
	entries: () => LibraryEntry[];
	updateEntry: (
		appId: string,
		instanceId: string,
		patch: (entry: LibraryEntry) => Partial<LibraryEntry>,
	) => Promise<void>;
}

interface MoveResult {
	// The files went to another drive, rather than only being renamed
	copied: boolean;
	// The game is in its new folder, but the old one could not be deleted
	leftover?: LauncherError;
}

// A path to compare: without case, separators or Windows' \\?\ prefix, which
// the backend's resolved paths have
const plain = (path: string) =>
	path
		.replace(/^\\\\\?\\/, "")
		.replace(/[\\/]+/g, "/")
		.replace(/\/$/, "")
		.toLowerCase();

/** Whether two paths name the same folder. */
const samePath = (a: string, b: string): boolean => plain(a) === plain(b);

/** Whether `path` is somewhere in the folder `dir`, and not `dir` itself. */
const isInside = (path: string, dir: string): boolean =>
	plain(path).startsWith(`${plain(dir)}/`);

/** A folder inside `dir`, with the separator `dir` uses. */
const inside = (dir: string, ...names: string[]): string => {
	const separator = dir.includes("\\") ? "\\" : "/";
	return [dir.replace(/[\\/]+$/, ""), ...names].join(separator);
};

/** What the game of an entry starts, when its registry still has it. */
const startedFile = (apps: AppDetails[], entry: LibraryEntry) => {
	const app = apps.find((a) => a.id === entry.appId);
	const instance = app?.instances.find((i) => i.version === entry.instanceId);
	const os = entryVariant(entry);
	return app && instance && os
		? instanceExecutable(app, instance, entry, os)
		: entry.executable;
};

/**
 * Moving `entries` into `dir`, each to the folder a new install of it would
 * get there (see lib/instance/dirs). Entries that share a folder move as one.
 */
const moveJobs = (
	apps: AppDetails[],
	entries: LibraryEntry[],
	dir: string,
	// The games folder a game a tool opens goes into, in place of `dir`
	gamesDirOf: (entry: LibraryEntry) => string | undefined = () => undefined,
	// What runs for a game a tool opens (see lib/tools/target launchTarget)
	runningAs: (entry: LibraryEntry) => MoveJob["runningAs"] = () => undefined,
): MoveJob[] =>
	entries
		.filter(
			(entry, index) =>
				entries.findIndex((e) => e.installPath === entry.installPath) === index,
		)
		.map((entry) => ({
			appId: entry.appId,
			instanceId: entry.instanceId,
			from: entry.installPath,
			to: inside(gamesDirOf(entry) ?? dir, entry.appId, entry.instanceId),
			executable: startedFile(apps, entry),
			runningAs: runningAs(entry),
		}));

/** `path` when it is not in `from`, else the same path in `to`. */
const rebasePath = (path: string, from: string, to: string): string => {
	const base = from.replace(/[\\/]+$/, "");
	if (path === base) return to;
	return path.startsWith(base) && /[\\/]/.test(path[base.length])
		? to.replace(/[\\/]+$/, "") + path.slice(base.length)
		: path;
};

/** What changes in an entry whose folder moved. */
const movedEntry = (
	entry: LibraryEntry,
	from: string,
	to: string,
): Partial<LibraryEntry> =>
	entry.installPath !== from
		? {}
		: {
				installPath: to,
				// A prefix the user keeps inside the game's folder moved with it
				...(entry.protonPrefix && {
					protonPrefix: rebasePath(entry.protonPrefix, from, to),
				}),
			};

/** The channel a backend copy reports to, shown on its queue item. */
const showProgress = (patchItem: PatchItem) => {
	const channel = new Channel<DownloadState>();
	channel.onmessage = (message) => {
		switch (message.event) {
			case "downloadStarted":
				patchItem(() => ({
					status: DownloadStatus.Downloading,
					total: {
						size: message.data.totalBytes,
						files: message.data.totalFiles,
					},
				}));
				break;
			case "fileStarted":
				patchItem(() => ({ workingFile: message.data.filename }));
				break;
			case "fileCompleted":
				patchItem((item) => ({
					progress: { ...item.progress, files: item.progress.files + 1 },
				}));
				break;
			case "chunkCompleted":
				patchItem((item) => ({
					progress: {
						...item.progress,
						size: item.progress.size + message.data.bytes,
						fetched: item.progress.fetched + message.data.bytes,
					},
				}));
				break;
		}
	};
	return channel;
};

/**
 * Moves the files and every library entry in the folder. A cancel counts
 * until the files are in the new folder; after that the move runs to its end.
 */
const runMove = async (
	{ appId, from, to, executable, runningAs }: MoveJob,
	{ id, signal, patchItem, entries, updateEntry }: MoveContext,
): Promise<MoveResult> => {
	if (signal.aborted) throw cancelledError();
	const inFolder = entries().filter((entry) => entry.installPath === from);
	const others = entries().flatMap((entry) =>
		entry.installPath === from ? [] : [entry.installPath],
	);
	const moveFiles = (source: string, target: string) =>
		invokeCommand<boolean>("move_instance", {
			appId,
			installDir: source,
			executable: executable ?? "",
			runningAs: runningAs ?? null,
			target,
			keep: others,
			downloadId: id,
			channel: showProgress(patchItem),
		});

	let settled = false;
	const stop = () => stopCommand(id, () => settled);
	signal.addEventListener("abort", stop, { once: true });
	let copied: boolean;
	try {
		// Waited for even when cancelled: a move that finished all the same
		// has to reach the library
		copied = await moveFiles(from, to);
	} catch (err) {
		throw toLauncherError(err, "errors.move.failed");
	} finally {
		settled = true;
		signal.removeEventListener("abort", stop);
	}

	const deleteFolder = (dir: string, keep: string) =>
		invokeCommand<boolean>("uninstall_instance", {
			installDir: dir,
			executable: "",
			force: true,
			keep: [...others, keep],
			appId,
		});
	try {
		for (const { appId, instanceId } of inFolder)
			await updateEntry(appId, instanceId, (entry) =>
				movedEntry(entry, from, to),
			);
	} catch (err) {
		// The library still names the old folder: the files go back
		for (const { appId, instanceId } of inFolder)
			await updateEntry(appId, instanceId, (entry) =>
				movedEntry(entry, to, from),
			).catch(() => {});
		await (copied ? deleteFolder(to, from) : moveFiles(to, from)).catch(
			(undo) => console.error("Undoing the move failed:", undo),
		);
		throw toLauncherError(err, "errors.library.save_failed");
	}

	if (!copied) return { copied };
	try {
		await deleteFolder(from, to);
		return { copied };
	} catch (err) {
		console.warn("Deleting the old folder failed:", err);
		return {
			copied,
			leftover: new LauncherError(
				"errors.move.leftover",
				"The old folder could not be deleted",
				{ path: from },
			),
		};
	}
};

export type { MoveContext, MoveResult };
export {
	isInside,
	movedEntry,
	moveJobs,
	rebasePath,
	runMove,
	samePath,
	showProgress,
};
