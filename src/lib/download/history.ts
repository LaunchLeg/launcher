import { useSyncExternalStore } from "react";
import type { LauncherError } from "#lib/core/errors.js";
import { loadHistory, saveHistory } from "#lib/data/history.js";
import savedError from "#lib/download/queue/savedError.js";
import type { DownloadItem } from "#schema/download.js";
import type { HistoryEntry } from "#schema/queue.js";

/*
 * The last things that went through the queue, for the History tab of the
 * Downloads page. What goes into one folder together is one entry.
 */

const KEPT = 50;

/** An item that is over: finished without an error, or ended by it. */
interface Ended {
	item: DownloadItem;
	// What it transferred, before its pauses too
	bytes: number;
	error?: LauncherError;
	cancelled: boolean;
}

/** How what ended in one folder reads, but for the names and the time. */
type Summary = Pick<HistoryEntry, "kind" | "bytes" | "outcome" | "error"> & {
	modIds: string[];
};

/**
 * Sums up what ended in a folder. Undefined when it was only patches, such as
 * the ones before each launch.
 */
const summarize = (ended: Ended[]): Summary | undefined => {
	const items = ended.map(({ item }) => item);
	const downloads = items.filter((item) => item.download);
	const moved = items.some((item) => item.moveTo);
	const copied = items.some((item) => item.copyFrom);
	if (!downloads.length && !moved && !copied) return undefined;
	const failure = ended.find(({ error, cancelled }) => error && !cancelled);
	return {
		kind: moved
			? "move"
			: downloads.some((item) => !item.modId)
				? "files"
				: copied
					? "copy"
					: "mods",
		modIds: [...new Set(downloads.flatMap((item) => item.modId ?? []))],
		bytes: ended.reduce((sum, { bytes }) => sum + bytes, 0),
		outcome: failure
			? "failed"
			: ended.some(({ cancelled }) => cancelled)
				? "cancelled"
				: "done",
		...(failure?.error && { error: savedError(failure.error) }),
	};
};

let entries: readonly HistoryEntry[] = [];
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};
const publish = (next: readonly HistoryEntry[]) => {
	entries = next;
	for (const listener of listeners) listener();
};

// The file is read once, before anything is written over it
let loaded: Promise<void> | undefined;
const load = () => {
	loaded ??= loadHistory().then((saved) =>
		publish([...entries, ...saved].slice(0, KEPT)),
	);
	return loaded;
};

// One write at a time
let writing: Promise<void> = Promise.resolve();
const save = () => {
	writing = writing
		.then(load)
		.then(() => saveHistory([...entries]))
		.catch((err) => console.warn("Saving the download history failed:", err));
	return writing;
};

const addToHistory = (entry: HistoryEntry) => {
	publish([entry, ...entries].slice(0, KEPT));
	return save();
};

const clearHistory = async () => {
	await load();
	publish([]);
	await save();
};

/** The history, newest first; read from its file the first time. */
const useDownloadHistory = (): readonly HistoryEntry[] =>
	useSyncExternalStore(
		(listener) => {
			load().catch((err) =>
				console.warn("Reading the download history failed:", err),
			);
			return subscribe(listener);
		},
		() => entries,
	);

export type { Ended };
export { addToHistory, clearHistory, summarize, useDownloadHistory };
