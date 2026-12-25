import { Channel } from "@tauri-apps/api/core";
import { invokeCommand } from "#lib/core/errors.js";
import type { PatchItem } from "#lib/download/items.js";
import {
	type DownloadItem,
	type DownloadState,
	DownloadStatus,
	isPending,
	type WorkPhase,
} from "#schema/download.js";

/*
 * What an item does besides transferring files (unpacking, checking,
 * patching), and how far that is: `DownloadItem.work`, reported by the
 * backend's download::work.
 */

/** What an item does, as its status. */
const PHASE_KEYS = {
	unpacking: "version.status.unpacking",
	checking: "version.status.verifying",
	patching: "version.status.patching",
	restoring: "version.status.restoring",
} as const satisfies Record<WorkPhase, string>;

const isRunning = (item: DownloadItem) =>
	isPending(item) && item.status !== DownloadStatus.Queued;

/** What a running item does now, unless it transfers files. */
const activeWork = (item: DownloadItem): DownloadItem["work"] =>
	isRunning(item) ? item.work : undefined;

/** How far work is, 0 to 100; undefined when that can't be told. */
const workPercent = ({
	done,
	total,
	step,
}: NonNullable<DownloadItem["work"]>): number | undefined => {
	const part = total > 0 ? Math.min(1, done / total) : undefined;
	if (step && step.count > 1)
		return ((step.index - 1 + (part ?? 0)) / step.count) * 100;
	return part === undefined ? undefined : part * 100;
};

/** Whether a running item is at something its own size says nothing of. */
const isBusy = (item: DownloadItem): boolean =>
	isRunning(item) &&
	!item.waitingOn &&
	(!!item.work ||
		!!item.checkingFile ||
		item.status !== DownloadStatus.Downloading ||
		item.progress.size >= item.total.size);

/** How far an item is, 0 to 100; undefined while it runs and can't tell. */
const itemPercent = (item: DownloadItem): number | undefined => {
	const work = activeWork(item);
	if (work) return workPercent(work);
	if (item.total.size > 0)
		return Math.min(100, (item.progress.size / item.total.size) * 100);
	return isRunning(item) && !item.waitingOn ? undefined : 0;
};

/**
 * Runs a backend command that reports its work, shown on the item until it
 * ends. `step` is the patch task it is.
 */
const withWork = async <T>(
	patchItem: PatchItem,
	run: (channel: Channel<DownloadState>) => Promise<T>,
	step?: NonNullable<DownloadItem["work"]>["step"],
): Promise<T> => {
	// A report can arrive after the command's own answer
	let ended = false;
	const channel = new Channel<DownloadState>();
	channel.onmessage = (message) => {
		if (!ended && message.event === "workProgress")
			patchItem(() => ({ work: { ...message.data, step } }));
	};
	try {
		return await run(channel);
	} finally {
		ended = true;
		patchItem(() => ({ work: undefined }));
	}
};

/**
 * Whether every file of a scoped checksum map is in the instance folder
 * with its hash (download::checksum::check_files): their total size if so.
 */
const checkFiles = (
	dir: string,
	files: Record<string, string>,
	patchItem: PatchItem,
) =>
	withWork(patchItem, (channel) =>
		invokeCommand<number | null>("check_files", { dir, files, channel }),
	);

export {
	activeWork,
	checkFiles,
	isBusy,
	itemPercent,
	PHASE_KEYS,
	withWork,
	workPercent,
};
