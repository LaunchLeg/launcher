import {
	type DownloadItem,
	DownloadStatus,
	isPending,
} from "#schema/download.js";

interface DownloadNews {
	installDir: string;
	instanceId: string;
	// Set when the download waits for the user; otherwise it started
	waitingOn?: NonNullable<DownloadItem["waitingOn"]>;
}

const waitKey = (item: DownloadItem) =>
	item.waitingOn &&
	[
		item.installDir,
		item.waitingOn.host,
		item.waitingOn.step,
		item.waitingOn.part?.index ?? "",
	].join("|");

/**
 * What a screen reader should hear about the queue: that a game's download
 * started, once however many steps it has, and each time one waits for the
 * user. How they end comes from the queue itself, along with the system
 * notification (DownloadQueue.notifyBatch).
 */
class DownloadNewsReader {
	private started = new Set<string>();
	private waiting = new Set<string>();

	/** What is new in the queue since the last call. */
	read(items: readonly DownloadItem[]): DownloadNews[] {
		const pending = items.filter(isPending);
		const folders = new Set(pending.map((item) => item.installDir));
		for (const folder of this.started)
			if (!folders.has(folder)) this.started.delete(folder);
		const waits = new Set(pending.map(waitKey));
		for (const key of this.waiting)
			if (!waits.has(key)) this.waiting.delete(key);

		const news: DownloadNews[] = [];
		for (const item of pending) {
			const { installDir, instanceId, waitingOn } = item;
			// A patch before a launch or a move is not a download
			if (
				item.download &&
				item.status !== DownloadStatus.Queued &&
				!this.started.has(installDir)
			) {
				this.started.add(installDir);
				news.push({ installDir, instanceId });
			}
			const key = waitKey(item);
			if (key && waitingOn && !this.waiting.has(key)) {
				this.waiting.add(key);
				news.push({ installDir, instanceId, waitingOn });
			}
		}
		return news;
	}
}

export { DownloadNewsReader };
