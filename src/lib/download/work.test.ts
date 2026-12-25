import { expect, it } from "vitest";
import { isBusy, itemPercent, workPercent } from "#lib/download/work.js";
import { type DownloadItem, DownloadStatus } from "#schema/download.js";

const item = (change: Partial<DownloadItem>): DownloadItem => ({
	id: "i",
	instanceId: "1",
	installDir: "/g",
	status: DownloadStatus.Downloading,
	total: { size: 100, files: 1 },
	progress: { size: 50, files: 0, fetched: 50 },
	workingFile: "",
	...change,
});

it("tells how far work is, over all of a patch's tasks", () => {
	const work = { phase: "patching", done: 1, total: 2 } as const;
	expect(workPercent(work)).toBe(50);
	expect(workPercent({ ...work, step: { index: 1, count: 1 } })).toBe(50);
	expect(workPercent({ ...work, step: { index: 3, count: 4 } })).toBe(62.5);
	// Unknown on its own, but not which of the tasks it is
	expect(workPercent({ ...work, total: 0 })).toBeUndefined();
	expect(workPercent({ ...work, total: 0, step: { index: 3, count: 4 } })).toBe(
		50,
	);
});

it("shows the work of a running item only", () => {
	const work = { phase: "unpacking", done: 1, total: 4 } as const;
	expect(itemPercent(item({ work }))).toBe(25);
	expect(isBusy(item({ work }))).toBe(true);
	// One that stopped and waits again
	const queued = item({ work, status: DownloadStatus.Queued });
	expect(itemPercent(queued)).toBe(50);
	expect(isBusy(queued)).toBe(false);
});

it("is busy when its size says nothing", () => {
	expect(isBusy(item({}))).toBe(false);
	expect(isBusy(item({ checkingFile: true }))).toBe(true);
	const preparing = item({
		status: DownloadStatus.Preparing,
		total: { size: 0, files: 0 },
	});
	expect(itemPercent(preparing)).toBeUndefined();
	expect(isBusy(preparing)).toBe(true);
	// The user's turn: nothing runs
	const waitingOn = { host: "h", step: "verify" } as const;
	expect(itemPercent({ ...preparing, waitingOn })).toBe(0);
});
