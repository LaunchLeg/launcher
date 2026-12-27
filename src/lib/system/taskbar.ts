import { getCurrentWindow, ProgressBarStatus } from "@tauri-apps/api/window";
import type { Hold } from "#lib/download/queue.js";
import {
	type DownloadItem,
	DownloadStatus,
	isPending,
} from "#schema/download.js";

/* How far the downloads are, on the launcher's icon in the taskbar. */

interface TaskbarProgress {
	status: ProgressBarStatus;
	// 0 to 100
	progress?: number;
}

/**
 * What the icon shows for the queue as listed: yellow while all of it waits
 * or the user is needed, and red after a failure nobody has seen yet, once
 * nothing else runs.
 */
const taskbarProgress = (
	items: DownloadItem[],
	holdOf: (item: DownloadItem) => Hold | undefined,
	unseenFailure: boolean,
): TaskbarProgress => {
	const pending = items.filter(isPending);
	if (!pending.length)
		return unseenFailure
			? { status: ProgressBarStatus.Error, progress: 100 }
			: { status: ProgressBarStatus.None };
	// What finished counts too until the queue is empty, or the bar would
	// go back at each step
	let done = 0;
	let total = 0;
	for (const item of items) {
		if (item.status === DownloadStatus.Failed) continue;
		total += item.total.size;
		done +=
			item.status === DownloadStatus.Done
				? item.total.size
				: Math.min(item.progress.size, item.total.size);
	}
	const runs = pending.filter((item) => item.status !== DownloadStatus.Queued);
	const waits = runs.length
		? runs.every((item) => item.waitingOn)
		: pending.every((item) => holdOf(item));
	const progress = total > 0 ? Math.floor((done / total) * 100) : undefined;
	if (waits)
		return { status: ProgressBarStatus.Paused, progress: progress ?? 100 };
	return progress === undefined
		? { status: ProgressBarStatus.Indeterminate }
		: { status: ProgressBarStatus.Normal, progress };
};

const showTaskbarProgress = (state: TaskbarProgress) =>
	getCurrentWindow().setProgressBar(state);

export type { TaskbarProgress };
export { showTaskbarProgress, taskbarProgress };
