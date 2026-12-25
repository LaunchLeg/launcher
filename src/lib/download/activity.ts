import { useEffect, useSyncExternalStore } from "react";
import { invokeCommand } from "#lib/core/errors.js";
import { type DownloadItem, isPending } from "#schema/download.js";

/*
 * What the Downloads page charts: once a second, how fast the queue moves
 * and the launcher's own download traffic and file activity, with every
 * drive's space (download::activity). Other programs never show up in it.
 * Kept out of React state, so only the page re-renders with it. It samples
 * while anything downloads, so the charts have a history when the page
 * opens, and while the page is open; never otherwise, as the launcher can
 * sit in the tray for days.
 */

interface DriveStats {
	mount: string;
	// Its label (Windows) or device (Linux); may be empty
	name: string;
	fileSystem: string;
	removable: boolean;
	totalSpace: number;
	availableSpace: number;
	// The queue's folders that are on this drive
	paths: string[];
}

interface ActivityStats {
	// What the launcher's downloads received and the torrent client uploaded
	network: { received: number; sent: number };
	// The launcher's and its patch scripts' file reads and writes; null when
	// the system keeps no count
	disk: { read: number; written: number } | null;
	drives: DriveStats[];
}

/** Rates over the second before `time`, in bytes per second. */
interface ActivityPoint {
	time: number;
	// What the downloads brought in, as written (Steam counts unpacked bytes)
	download: number;
	// Files read back to check them
	checking: number;
	// The launcher's download traffic
	received: number;
	sent: number;
	// The launcher's file activity; undefined when not counted
	written?: number;
	read?: number;
}

interface ActivitySnapshot {
	// Oldest first, at most HISTORY of them
	points: ActivityPoint[];
	// The latest reading: free space and the like
	stats?: ActivityStats;
	// Bytes per second of each queue item that is moving, by item id
	itemRates: Record<string, number>;
}

const HISTORY = 120;
const EVERY_MS = 1000;
// Per-item speed is taken over a few seconds, so it doesn't jump around
const ITEM_WINDOW = 5;

let snapshot: ActivitySnapshot = { points: [], itemRates: {} };
const listeners = new Set<() => void>();
let getItems: () => DownloadItem[] = () => [];
let holders = 0;
// A reading under way: a slow one is never asked for again meanwhile
let sampling = false;
let timer: ReturnType<typeof setInterval> | undefined;

// What the last sample counted, to take differences from
let last:
	| {
			time: number;
			stats: ActivityStats;
			// fetched and checked bytes of each item
			items: Map<string, { fetched: number; checked: number }>;
	  }
	| undefined;
const itemHistory = new Map<string, { time: number; bytes: number }[]>();

const emit = () => {
	for (const listener of listeners) listener();
};

// Bytes of an item read back rather than fetched
const checkedOf = (item: DownloadItem) =>
	Math.max(0, item.progress.size - item.progress.fetched);

// How far a counter moved; one that went back started over (a retry, or a
// download that began again) and counts from zero
const moved = (now: number, before: number | undefined) =>
	before === undefined ? 0 : now >= before ? now - before : now;

const sample = async () => {
	if (sampling) return;
	sampling = true;
	try {
		await takeSample();
	} finally {
		sampling = false;
	}
};

const takeSample = async () => {
	const items = getItems().filter(isPending);
	const paths = [
		...new Set(items.flatMap((i) => [i.installDir, i.moveTo ?? ""])),
	].filter(Boolean);
	let stats: ActivityStats;
	try {
		stats = await invokeCommand<ActivityStats>("activity_stats", { paths });
	} catch (err) {
		console.warn("Reading the download activity failed:", err);
		return;
	}
	// Stopped while it was being read: the gap would read as one long second
	if (!timer) return;
	const time = performance.now();
	// Moving a game downloads nothing: it only has a speed of its own
	const counts = new Map(
		items
			.filter((i) => !i.moveTo && !i.copyFrom)
			.map((i) => [
				i.id,
				{ fetched: i.progress.fetched, checked: checkedOf(i) },
			]),
	);

	const itemRates: Record<string, number> = {};
	for (const item of items) {
		const history = itemHistory.get(item.id) ?? [];
		const bytes = item.progress.fetched;
		if (history.length && bytes < history[history.length - 1].bytes)
			history.length = 0;
		history.push({ time, bytes });
		while (history.length > ITEM_WINDOW) history.shift();
		itemHistory.set(item.id, history);
		const first = history[0];
		if (history.length > 1 && time > first.time)
			itemRates[item.id] = ((bytes - first.bytes) * 1000) / (time - first.time);
	}
	for (const id of itemHistory.keys())
		if (!items.some((item) => item.id === id)) itemHistory.delete(id);

	let points = snapshot.points;
	if (last) {
		const seconds = (time - last.time) / 1000;
		let download = 0;
		let checking = 0;
		for (const [id, now] of counts) {
			const before = last.items.get(id);
			download += moved(now.fetched, before?.fetched);
			checking += moved(now.checked, before?.checked);
		}
		// A total that went down (a script that read or wrote ended) counts as
		// no activity for that second rather than a negative one
		const rate = (now?: number, before?: number) =>
			now === undefined || before === undefined || seconds <= 0
				? undefined
				: Math.max(0, now - before) / seconds;
		const point: ActivityPoint = {
			time: Date.now(),
			download: seconds > 0 ? download / seconds : 0,
			checking: seconds > 0 ? checking / seconds : 0,
			received: rate(stats.network.received, last.stats.network.received) ?? 0,
			sent: rate(stats.network.sent, last.stats.network.sent) ?? 0,
			written: rate(stats.disk?.written, last.stats.disk?.written),
			read: rate(stats.disk?.read, last.stats.disk?.read),
		};
		points = [...points, point].slice(-HISTORY);
	}
	last = { time, stats, items: counts };
	snapshot = { points, stats, itemRates };
	emit();
};

const start = () => {
	if (timer) return;
	sample();
	timer = setInterval(sample, EVERY_MS);
};

const stop = () => {
	if (!timer) return;
	clearInterval(timer);
	timer = undefined;
	// A gap would read as one long second: the next run starts afresh,
	// keeping the history to show
	last = undefined;
	itemHistory.clear();
};

/** Keeps sampling until the returned function is called. */
const holdSampling = (): (() => void) => {
	holders++;
	start();
	let released = false;
	return () => {
		if (released) return;
		released = true;
		holders--;
		if (holders <= 0) {
			holders = 0;
			stop();
		}
	};
};

/** Where the queue is read from; set once by the download manager. */
const setActivitySource = (source: () => DownloadItem[]) => {
	getItems = source;
};

const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => listeners.delete(listener);
};

/** The activity, sampled for as long as the calling component is mounted. */
const useDownloadActivity = (): ActivitySnapshot => {
	useEffect(() => holdSampling(), []);
	return useSyncExternalStore(subscribe, () => snapshot);
};

export type { ActivityPoint, ActivitySnapshot, ActivityStats, DriveStats };
export { holdSampling, setActivitySource, useDownloadActivity };
