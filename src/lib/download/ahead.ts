import { findPageName } from "#lib/download/hosts.js";
import { asksCheck, passCheck, type WaitingRun } from "#lib/download/https.js";
import { onDisk, pickPages } from "#lib/download/page.js";
import type { DownloadOptions } from "#schema/download.js";

/*
 * Asking the user ahead: what the downloads still waiting for a folder need
 * from them is asked when the first one starts, so they can leave once that
 * is done. The user still does each step in the site's own window; only when
 * it is asked changes.
 */

/** Runs `prepare` on each download waiting behind the running one. */
type AskAhead = (
	prepare: (next: DownloadOptions) => Promise<void>,
) => Promise<void>;

/**
 * Asks the user for what `next` needs from them: to start the files of a
 * page download, to pass the check of an HTTPS one's site, or to go through
 * the guide of their first torrent. Nothing when its files are there
 * already. `run` is the download running meanwhile, which shows the wait.
 * Fails as cancelled when the user closes a window.
 */
const prepareDownload = async (
	next: DownloadOptions,
	run: WaitingRun,
): Promise<void> => {
	const dl = next.download;
	if (dl.source === "page") {
		// It may say where the file is
		await findPageName(dl);
		if (await onDisk(next, dl, run.patchItem)) return;
		await pickPages(next, dl, run);
		return;
	}
	if (dl.source === "torrent") {
		await run.showGuide?.("torrent", run.signal);
		return;
	}
	if (dl.source !== "https") return;
	for (const url of [dl.url, ...(dl.parts ?? [])]) {
		if (!(await asksCheck(url))) continue;
		if (await onDisk(next, dl, run.patchItem)) return;
		await passCheck(url, run);
	}
};

export type { AskAhead };
export { prepareDownload };
