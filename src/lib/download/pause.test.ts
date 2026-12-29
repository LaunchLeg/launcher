import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type DownloadItem,
	type DownloadOptions,
	DownloadStatus,
	type PatchStepOptions,
} from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { JobRecord } from "#schema/queue.js";
import type { PatchDetails } from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn() }));
vi.mock("#lib/download/checksums.js", () => ({
	scopedChecksums: vi.fn(async () => []),
}));
vi.mock("#lib/system/notify.js", () => ({ notify: vi.fn(async () => {}) }));
vi.mock("#lib/patches/run.js", () => ({ runPatch: vi.fn() }));

const { notify } = await import("#lib/system/notify.js");
const { cancelledError, downloadId, isCancelled, PAUSED, patchItemId } =
	await import("#lib/download/index.js");
const { LauncherError } = await import("#lib/core/errors.js");
const { DownloadQueue } = await import("#lib/download/queue.js");
type QueueRunners = import("#lib/download/queue.js").QueueRunners;
type QueueServices = import("#lib/download/queue.js").QueueServices;

/* Pausing, order, hours, retries and what is kept across restarts */

interface Running {
	finish: () => void;
	fail: (err: unknown) => void;
	options: DownloadOptions;
	signal?: AbortSignal;
}

const setup = () => {
	// By url, the downloads under way, and every start in order
	const running = new Map<string, Running>();
	const started: string[] = [];
	const urlOf = (options: DownloadOptions) =>
		(options.download as { url: string }).url;
	const download = vi.fn<QueueRunners["download"]>(
		(options, setDownload, _withAccount, signal) =>
			new Promise((resolve, reject) => {
				if (signal?.aborted) throw cancelledError();
				const id = downloadId(options);
				const url = urlOf(options);
				const change = (patch: Partial<DownloadItem>) =>
					setDownload((list) =>
						list.map((item) => (item.id === id ? { ...item, ...patch } : item)),
					);
				started.push(url);
				change({ status: DownloadStatus.Downloading });
				const end = () => running.delete(url);
				signal?.addEventListener("abort", () => {
					end();
					reject(cancelledError());
				});
				running.set(url, {
					options,
					signal,
					finish: () => {
						end();
						change({ status: DownloadStatus.Done });
						resolve(undefined);
					},
					fail: (err) => {
						end();
						reject(err);
					},
				});
			}),
	);
	const patch = vi.fn<QueueRunners["patch"]>(async () => {});
	const discard = vi.fn<QueueRunners["discard"]>(async () => {});
	const keep = {
		stash: vi.fn<QueueRunners["keep"]["stash"]>(async () => []),
		restore: vi.fn<QueueRunners["keep"]["restore"]>(async () => 0),
		find: vi.fn<QueueRunners["keep"]["find"]>(async () => []),
		match: vi.fn<QueueRunners["keep"]["match"]>(async () => []),
	};
	const queue = new DownloadQueue({ download, patch, keep, discard });
	const services = {
		entries: [
			{ appId: "game", instanceId: "1", appName: "Game", installPath: "/g" },
		] as LibraryEntry[],
		updateEntry: vi.fn<QueueServices["updateEntry"]>(async () => {}),
		showError: vi.fn(async () => {}),
		t: vi.fn((key: string) => key),
		withAccount: vi.fn((_needed, run) => run("account")),
		runScript: vi.fn(async () => true),
	} satisfies QueueServices;
	queue.setServices(services);
	const item = (options: DownloadOptions) =>
		queue.getSnapshot().find((i) => i.id === downloadId(options));
	return {
		queue,
		services,
		running,
		started,
		download,
		patch,
		discard,
		keep,
		item,
	};
};

const flush = () => vi.advanceTimersByTimeAsync(0);

const file = (name: string, installDir = "/g", keep?: string[]) =>
	({
		instanceId: "1",
		installDir,
		download: { source: "https", url: name },
		keep,
	}) as DownloadOptions;

const step = (id: string, installDir = "/g"): PatchStepOptions => ({
	appId: "game",
	instanceId: "1",
	installDir,
	patch: { id, when: "launch" } as PatchDetails,
});

const outcome = (promise: Promise<void>) => {
	const result: { done?: boolean; error?: unknown } = {};
	promise.then(
		() => {
			result.done = true;
		},
		(error) => {
			result.error = error;
		},
	);
	return result;
};

const lost = new LauncherError("errors.download.connection_lost");

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(new Date(2026, 0, 15, 12, 0, 0));
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.mocked(notify).mockClear();
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("pausing", () => {
	const [a, b] = [file("a"), file("b")];
	const other = file("other", "/other");

	it("stops the running download, runs the other games and goes on later", async () => {
		const { queue, running, started, item } = setup();
		const done = outcome(queue.enqueue([a, b], { retry: true, notify: true }));
		outcome(queue.enqueue([other]));
		await flush();
		const { signal } = running.get("a") as Running;
		queue.pause("/g");
		// Shown at once, in its place
		expect(item(a)?.status).toBe(DownloadStatus.Queued);
		expect(queue.isPaused("/g")).toBe(true);
		expect(queue.isPaused("/other")).toBe(false);
		await flush();
		expect(signal?.reason).toBe(PAUSED);
		expect(started).toEqual(["a", "other"]);
		expect(done).toEqual({});
		expect(notify).not.toHaveBeenCalled();
		expect(queue.groups()).toEqual(["/g", "/other"]);

		// Resumed, it takes its place back from the one behind it
		queue.resume("/g");
		await flush();
		expect(started).toEqual(["a", "other", "a"]);
		expect(running.get("a")?.options.resumed).toBe(true);
		running.get("a")?.finish();
		await flush();
		running.get("b")?.finish();
		await flush();
		expect(done.done).toBe(true);
		expect(started.at(-1)).toBe("other");
	});

	it("lets a patch run to its end, and stops before the next step", async () => {
		const { queue, patch, running, started } = setup();
		let finish = () => {};
		patch.mockImplementation(
			() =>
				new Promise((resolve) => {
					finish = () => resolve();
				}),
		);
		outcome(queue.enqueue([step("p"), a]));
		await flush();
		queue.pause("/g");
		await flush();
		const [first] = queue.getSnapshot();
		expect(first.id).toBe(patchItemId("/g", step("p").patch));
		expect(first.status).toBe(DownloadStatus.Patching);
		expect(patch.mock.calls[0][1].signal?.aborted).toBe(false);
		finish();
		await flush();
		expect(started).toEqual([]);
		queue.resumeAll();
		await flush();
		expect(running.has("a")).toBe(true);
	});

	it("ends with what it paused, while other games go on", async () => {
		const { queue, patch, started } = setup();
		let finish = () => {};
		patch.mockImplementation(
			() =>
				new Promise((resolve) => {
					finish = () => resolve();
				}),
		);
		outcome(queue.enqueue([step("p")]));
		outcome(queue.enqueue([other]));
		await flush();
		queue.pause("/g");
		finish();
		await flush();
		expect(started).toEqual(["other"]);
		outcome(queue.enqueue([a]));
		await flush();
		expect(queue.isPaused("/g")).toBe(false);
	});

	it("lets an archive unpack to its end", async () => {
		const { queue, download, item } = setup();
		download.mockImplementation((options, setDownload) => {
			setDownload((list) =>
				list.map((i) =>
					i.id === downloadId(options)
						? { ...i, status: DownloadStatus.Patching }
						: i,
				),
			);
			return new Promise(() => {});
		});
		outcome(queue.enqueue([a]));
		await flush();
		queue.pauseAll();
		await flush();
		expect(item(a)?.status).toBe(DownloadStatus.Patching);
	});

	it("pauses the whole queue and what is added to it", async () => {
		const { queue, started, patch } = setup();
		outcome(queue.enqueue([a]));
		await flush();
		queue.pauseAll();
		outcome(queue.enqueue([other]));
		await flush();
		expect(started).toEqual(["a"]);
		// A mod's setting has nothing to do with it
		await queue.enqueue([step("p", "/third")]);
		expect(patch).toHaveBeenCalledTimes(1);
		// One of them goes on alone
		queue.resume("/other");
		await flush();
		expect(started).toEqual(["a", "other"]);
		expect(queue.isPaused("/g")).toBe(true);
	});

	it("ends a paused download when it is cancelled, and what is left of it", async () => {
		const { queue, discard } = setup();
		const done = outcome(queue.enqueue([a, b], { retry: true }));
		await flush();
		queue.pause("/g");
		// Before the run has even stopped
		queue.cancel("/g");
		await flush();
		expect(isCancelled(done.error)).toBe(true);
		expect(queue.getSnapshot()).toEqual([]);
		expect(discard).toHaveBeenCalledTimes(1);
		expect(discard).toHaveBeenCalledWith({
			installDir: "/g",
			download: a.download,
		});
	});

	it("removes what a running download brought when it is cancelled", async () => {
		const { queue, discard } = setup();
		outcome(queue.enqueue([a, b], { retry: true }));
		await flush();
		queue.cancel("/g");
		await flush();
		// Not for the one that never started
		expect(discard).toHaveBeenCalledTimes(1);
		expect(discard).toHaveBeenCalledWith({
			installDir: "/g",
			download: a.download,
		});
	});

	it("goes on when the same is asked for again", async () => {
		const { queue, started } = setup();
		outcome(queue.enqueue([a], { retry: true }));
		await flush();
		queue.pause("/g");
		await flush();
		outcome(queue.enqueue([file("mod")], { retry: true }));
		await flush();
		expect(started).toEqual(["a"]);
		outcome(queue.enqueue([a], { retry: true }));
		await flush();
		expect(started).toEqual(["a", "a"]);
	});

	it("never holds up a launch", async () => {
		const { queue, running, item } = setup();
		queue.setHours({ from: "01:00", to: "02:00" });
		outcome(queue.enqueue([other], { retry: true }));
		queue.pauseAll();
		await flush();
		const launch = outcome(queue.enqueue([a], { priority: true, now: true }));
		await flush();
		expect(running.has("a")).toBe(true);
		expect(item(other)?.status).toBe(DownloadStatus.Queued);
		// Nor does it wait for the connection to come back
		running.get("a")?.fail(lost);
		await flush();
		expect(launch.error).toBe(lost);
	});

	it("lets a launch pass its game's paused download", async () => {
		const { queue, running, started, item } = setup();
		outcome(queue.enqueue([a, b], { retry: true }));
		queue.pause("/g");
		outcome(queue.enqueue([other]));
		await flush();
		const launch = outcome(
			queue.enqueue([file("mod")], { priority: true, now: true }),
		);
		await flush();
		expect(started).toEqual(["other", "mod"]);
		running.get("mod")?.finish();
		await flush();
		expect(launch.done).toBe(true);
		expect(item(a)?.status).toBe(DownloadStatus.Queued);

		// One it needs itself runs, with what has to come before it
		const again = outcome(queue.enqueue([b], { priority: true, now: true }));
		await flush();
		running.get("other")?.finish();
		await flush();
		running.get("a")?.finish();
		await flush();
		running.get("b")?.finish();
		await flush();
		expect(again.done).toBe(true);
	});

	it("runs a paused priority job again beside the queue", async () => {
		const { queue, running, started } = setup();
		outcome(queue.enqueue([other]));
		await flush();
		const done = outcome(queue.enqueue([a, b], { priority: true }));
		await flush();
		expect(started).toEqual(["other", "a"]);
		queue.pause("/g");
		await flush();
		expect(running.has("other")).toBe(true);
		queue.resume("/g");
		await flush();
		expect(started).toEqual(["other", "a", "a"]);
		running.get("a")?.finish();
		await flush();
		running.get("b")?.finish();
		await flush();
		expect(done.done).toBe(true);
	});
});

describe("the player's kept files", () => {
	const a = file("a", "/g", ["cfg/"]);

	it.each(["torrent", "https"])(
		"come back while paused, and what a %s brought is not theirs",
		async (source) => {
			const a = {
				...file("a", "/g", ["cfg/"]),
				download: { source, url: "a" },
			} as DownloadOptions;
			const { queue, keep, running, services } = setup();
			keep.stash.mockResolvedValueOnce(["cfg/Mine.ini"]);
			outcome(queue.enqueue([a]));
			await flush();
			queue.pause("/g");
			await flush();
			expect(keep.restore).toHaveBeenCalledTimes(1);

			// The first run brought another, maybe not all of it: it stays in the
			// folder for the download to go on with
			keep.stash.mockResolvedValueOnce(["cfg/Mine.ini"]);
			keep.find.mockResolvedValue(["cfg/Mine.ini", "cfg/new.ini"]);
			queue.resume("/g");
			await flush();
			expect(keep.stash).toHaveBeenLastCalledWith(
				"/g",
				source === "torrent" ? ["./cfg/Mine.ini"] : ["cfg/"],
			);
			running.get("a")?.finish();
			await flush();
			expect(keep.restore).toHaveBeenCalledTimes(2);
			// It came with the download, although not in its last run
			const change = services.updateEntry.mock.calls.at(-1)?.[2];
			expect(
				change?.({
					keptPatched: ["task:1|cfg/new.ini", "task:1|cfg/mine.ini"],
				} as LibraryEntry),
			).toEqual({ keptPatched: ["task:1|cfg/mine.ini"] });
		},
	);

	it("come back from a closed launcher while the download is paused", async () => {
		const { queue, keep } = setup();
		outcome(queue.enqueue([a]));
		queue.pause("/g");
		await flush();
		keep.restore.mockResolvedValue(2);
		await expect(queue.restoreKept("/g")).resolves.toBe(2);
	});
});

describe("the order", () => {
	const [a, b, c] = ["a", "b", "c"].map((name) => file(name, `/${name}`));

	it("moves a game before the running one, which goes on after it", async () => {
		const { queue, running, started } = setup();
		outcome(queue.enqueue([a, file("a2", "/a")]));
		outcome(queue.enqueue([b]));
		outcome(queue.enqueue([c, file("c2", "/c")]));
		// A mod of the first, listed last
		outcome(queue.enqueue([file("a3", "/a")]));
		await flush();
		queue.moveGroup("/c", "up");
		await flush();
		expect(queue.groups()).toEqual(["/a", "/c", "/b"]);
		expect(started).toEqual(["a"]);
		queue.moveGroup("/c", "front");
		await flush();
		expect(started).toEqual(["a", "c"]);
		for (const next of ["c", "c2", "a", "a2", "a3", "b"]) {
			expect(started.at(-1)).toBe(next);
			running.get(next)?.finish();
			await flush();
		}
		expect(queue.getSnapshot()).toEqual([]);
	});

	it("leaves the running one alone behind a paused game", async () => {
		const { queue, started } = setup();
		outcome(queue.enqueue([a]));
		outcome(queue.enqueue([b]));
		await flush();
		queue.pause("/b");
		queue.moveGroup("/b", "front");
		await flush();
		expect(queue.groups()).toEqual(["/b", "/a"]);
		expect(started).toEqual(["a"]);
		queue.moveGroup("/b", "up");
		queue.moveGroup("/a", "down");
		expect(queue.groups()).toEqual(["/b", "/a"]);
	});
});

describe("download hours", () => {
	const a = file("a");

	it("start the queue when they open and pause it when they end", async () => {
		const { queue, started, item } = setup();
		queue.setHours({ from: "13:00", to: "14:00" });
		outcome(queue.enqueue([a]));
		await flush();
		expect(started).toEqual([]);
		expect(queue.waitsForHours()).toEqual({ from: "13:00", to: "14:00" });
		await vi.advanceTimersByTimeAsync(61 * 60_000);
		expect(started).toEqual(["a"]);
		expect(queue.waitsForHours()).toBeUndefined();
		await vi.advanceTimersByTimeAsync(60 * 60_000);
		expect(item(a)?.status).toBe(DownloadStatus.Queued);
		expect(queue.waitsForHours()).toBeDefined();
	});

	it("are passed over until the queue is empty", async () => {
		const { queue, running, started } = setup();
		queue.setHours({ from: "13:00", to: "14:00" });
		outcome(queue.enqueue([a]));
		await flush();
		queue.downloadNow();
		await flush();
		running.get("a")?.finish();
		await flush();
		expect(queue.getSnapshot()).toEqual([]);
		outcome(queue.enqueue([a]));
		await flush();
		expect(started).toEqual(["a"]);
	});

	it("are passed over only until they open", async () => {
		const { queue, started, item } = setup();
		queue.setHours({ from: "13:00", to: "14:00" });
		outcome(queue.enqueue([a]));
		await flush();
		queue.downloadNow();
		await flush();
		expect(started).toEqual(["a"]);
		await vi.advanceTimersByTimeAsync(61 * 60_000);
		expect(item(a)?.status).toBe(DownloadStatus.Downloading);
		await vi.advanceTimersByTimeAsync(60 * 60_000);
		expect(item(a)?.status).toBe(DownloadStatus.Queued);
		expect(queue.waitsForHours()).toBeDefined();
	});
});

describe("a running game", () => {
	it("stops the downloads until it ends, but for what a launch needs", async () => {
		const { queue, running, started } = setup();
		const a = file("a");
		outcome(queue.enqueue([a]));
		await flush();
		queue.setPlaying(true);
		await flush();
		expect(running.size).toBe(0);
		expect(queue.heldBy()).toBe("game");
		outcome(
			queue.enqueue([file("launch", "/l")], { priority: true, now: true }),
		);
		await flush();
		expect(started).toEqual(["a", "launch"]);
		running.get("launch")?.finish();
		await flush();
		queue.setPlaying(false);
		await flush();
		expect(started).toEqual(["a", "launch", "a"]);
		expect(running.get("a")?.options.resumed).toBe(true);
	});

	it("is passed over until the next one", async () => {
		const { queue, started } = setup();
		outcome(queue.enqueue([file("a")]));
		queue.setPlaying(true);
		await flush();
		expect(started).toEqual([]);
		queue.downloadNow();
		await flush();
		expect(started).toEqual(["a"]);
		queue.setPlaying(false);
		queue.setPlaying(true);
		await flush();
		expect(queue.heldBy()).toBe("game");
	});
});

describe("the end of the queue", () => {
	const a = file("a");
	const b = file("b", "/b");
	const watched = () => {
		const app = setup();
		const onFinished = vi.fn();
		app.queue.setServices({ ...app.services, onFinished });
		return { ...app, onFinished };
	};

	it("is told once, when everything is over", async () => {
		const { queue, running, onFinished } = watched();
		outcome(queue.enqueue([a, step("p")]));
		outcome(queue.enqueue([b]));
		await flush();
		running.get("a")?.finish();
		await flush();
		expect(onFinished).not.toHaveBeenCalled();
		running.get("b")?.finish();
		await flush();
		expect(onFinished.mock.calls).toEqual([[true]]);
		outcome(queue.enqueue([a]));
		await flush();
		running.get("a")?.finish();
		await flush();
		expect(onFinished).toHaveBeenCalledTimes(2);
	});

	it("isn't a good one after a failure, or when the user cancels the last", async () => {
		const { queue, running, onFinished } = watched();
		outcome(queue.enqueue([a]));
		outcome(queue.enqueue([b]));
		await flush();
		running.get("a")?.fail(new LauncherError("errors.download.write_failed"));
		await flush();
		running.get("b")?.finish();
		await flush();
		expect(onFinished.mock.calls).toEqual([[false]]);
		outcome(queue.enqueue([a]));
		outcome(queue.enqueue([b]));
		await flush();
		running.get("a")?.finish();
		await flush();
		queue.cancel("/b");
		await flush();
		expect(onFinished.mock.calls).toEqual([[false], [false]]);
	});

	it("doesn't come while something waits for a retry", async () => {
		const { queue, running, onFinished } = watched();
		outcome(queue.enqueue([a], { retry: true }));
		outcome(queue.enqueue([b]));
		await flush();
		running.get("a")?.fail(new LauncherError("errors.download.write_failed"));
		await flush();
		running.get("b")?.finish();
		await flush();
		expect(onFinished).not.toHaveBeenCalled();
		queue.retry("/g");
		await flush();
		running.get("a")?.finish();
		await flush();
		expect(onFinished.mock.calls).toEqual([[true]]);
	});
});

describe("a lost connection", () => {
	const a = file("a");

	it("is tried again three times, each later, then fails", async () => {
		const { queue, running, started, item, services } = setup();
		outcome(queue.enqueue([a], { retry: true }));
		outcome(queue.enqueue([file("other", "/other")]));
		await flush();
		for (const [index, delay] of [10_000, 30_000, 90_000].entries()) {
			running.get("a")?.fail(lost);
			await flush();
			expect(item(a)).toMatchObject({
				status: DownloadStatus.Queued,
				retry: { attempt: index + 1, at: Date.now() + delay },
			});
			await vi.advanceTimersByTimeAsync(delay - 1000);
			expect(started).toHaveLength(index + 1);
			await vi.advanceTimersByTimeAsync(1100);
			expect(started).toHaveLength(index + 2);
			expect(item(a)?.retry).toBeUndefined();
		}
		running.get("a")?.fail(lost);
		await flush();
		expect(item(a)).toMatchObject({
			status: DownloadStatus.Failed,
			error: lost,
		});
		expect(services.showError).not.toHaveBeenCalled();
		// The queue goes on, and a retry counts anew
		expect(started.at(-1)).toBe("other");
		running.get("other")?.finish();
		queue.retry("/g");
		await flush();
		running.get("a")?.fail(lost);
		await flush();
		expect(item(a)?.retry?.attempt).toBe(1);
		// Not waited for
		queue.retry("/g");
		await flush();
		expect(running.has("a")).toBe(true);
	});

	it("holds back only downloads from the same place or into the same folder", async () => {
		const { queue, running, started } = setup();
		outcome(queue.enqueue([file("https://one.example/a")], { retry: true }));
		outcome(queue.enqueue([file("https://two.example/mod")], { retry: true }));
		outcome(queue.enqueue([file("https://one.example/b", "/b")]));
		outcome(queue.enqueue([file("https://two.example/c", "/c")]));
		await flush();
		running.get("https://one.example/a")?.fail(lost);
		await flush();
		expect(started).toEqual(["https://one.example/a", "https://two.example/c"]);
		// Its turn comes back once the other is done, which isn't stopped for it
		await vi.advanceTimersByTimeAsync(11_000);
		expect(started).toHaveLength(2);
		running.get("https://two.example/c")?.finish();
		await flush();
		expect(started.at(-1)).toBe("https://one.example/a");
	});

	it("waits for the network without spending a try", async () => {
		const { queue, running, started, item } = setup();
		outcome(queue.enqueue([a], { retry: true }));
		await flush();
		queue.setOnline(false);
		await flush();
		// It may still get through
		expect(running.has("a")).toBe(true);
		running.get("a")?.fail(lost);
		await vi.advanceTimersByTimeAsync(60 * 60_000);
		expect(item(a)).toMatchObject({ status: DownloadStatus.Queued });
		expect(item(a)?.retry).toBeUndefined();
		expect(queue.heldBy()).toBe("offline");
		expect(started).toEqual(["a"]);
		queue.setOnline(true);
		await flush();
		expect(started).toEqual(["a", "a"]);
		expect(running.get("a")?.options.resumed).toBe(true);
		running.get("a")?.fail(lost);
		await flush();
		expect(item(a)?.retry?.attempt).toBe(1);
	});

	it("stops counting down once the network is gone", async () => {
		const { queue, running, started, item } = setup();
		outcome(queue.enqueue([a], { retry: true }));
		await flush();
		running.get("a")?.fail(lost);
		await flush();
		expect(item(a)?.retry).toBeDefined();
		queue.setOnline(false);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(started).toEqual(["a"]);
		// The system can be wrong about it
		queue.downloadNow();
		await flush();
		expect(started).toEqual(["a", "a"]);
		running.get("a")?.fail(lost);
		await flush();
		expect(item(a)?.retry?.attempt).toBe(1);
	});

	it("is no reason to repeat what would only fail again", async () => {
		for (const key of [
			"errors.download.checksum_mismatch",
			"errors.download.write_failed",
			"errors.download.http_failed",
			"errors.auth.session_expired",
			"errors.download.failed",
		]) {
			const { queue, running, item } = setup();
			outcome(queue.enqueue([a], { retry: true }));
			await flush();
			running.get("a")?.fail(new LauncherError(key));
			await flush();
			expect(item(a)?.status, key).toBe(DownloadStatus.Failed);
		}
	});

	it("is not tried again once cancelled or paused", async () => {
		const { queue, running, started, item } = setup();
		const done = outcome(queue.enqueue([a], { retry: true }));
		await flush();
		running.get("a")?.fail(lost);
		await flush();
		queue.pause("/g");
		await vi.advanceTimersByTimeAsync(20_000);
		expect(started).toEqual(["a"]);
		expect(item(a)?.status).toBe(DownloadStatus.Queued);
		queue.cancel("/g");
		await vi.advanceTimersByTimeAsync(20_000);
		expect(isCancelled(done.error)).toBe(true);
		expect(started).toEqual(["a"]);
	});
});

describe("across a restart", () => {
	const record: JobRecord = { kind: "install", appId: "game", instanceId: "1" };
	const [a, b, c] = ["a", "b", "c"].map((name) => file(name));
	const key = (name: string) => `https:${name}:`;

	it("says what each job was for and how far it came", async () => {
		const { queue, running } = setup();
		const done = outcome(
			queue.enqueue([a, step("p"), b], { retry: true, record }),
		);
		// A launch's is not kept
		outcome(queue.enqueue([file("x", "/x")]));
		await flush();
		expect(queue.savedJobs()).toEqual([
			{ ...record, installDir: "/g", done: [], paused: false },
		]);
		running.get("a")?.finish();
		await flush();
		queue.pause("/g");
		expect(queue.savedJobs()).toEqual([
			{
				...record,
				installDir: "/g",
				done: [key("a"), "patch:p"],
				paused: true,
			},
		]);
		queue.resume("/g");
		await flush();
		running.get("b")?.finish();
		await flush();
		expect(done.done).toBe(true);
		expect(queue.savedJobs()).toEqual([]);
	});

	it("keeps an error without what an address may hide", async () => {
		const { queue, running } = setup();
		outcome(queue.enqueue([a], { retry: true, record }));
		await flush();
		running.get("a")?.fail(
			new LauncherError("errors.download.request_no_url", "", {
				url: "https://user:pass@x.test/file?token=secret#part",
				key: "data.url",
			}),
		);
		await flush();
		expect(queue.savedJobs()[0].error).toEqual({
			key: "errors.download.request_no_url",
			params: { url: "https://x.test/file", key: "data.url" },
		});
	});

	it("goes on after the steps that had finished", async () => {
		const { queue, started } = setup();
		outcome(
			queue.enqueue([a, b, c], {
				retry: true,
				record,
				restored: { done: [key("a")] },
			}),
		);
		await flush();
		expect(started).toEqual(["b"]);
		expect(queue.savedJobs()[0].done).toEqual([key("a")]);
	});

	it("comes back paused, and knows a torrent's files from the player's", async () => {
		const { queue, started, keep } = setup();
		const torrent = {
			...file("t", "/g", ["cfg/"]),
			download: { source: "torrent", url: "t" },
		} as DownloadOptions;
		outcome(
			queue.enqueue([torrent], {
				record,
				restored: { done: [], paused: true, kept: ["cfg/mine.ini"] },
			}),
		);
		await flush();
		expect(started).toEqual([]);
		expect(queue.savedJobs()[0]).toMatchObject({
			paused: true,
			kept: ["cfg/mine.ini"],
		});
		queue.resumeAll();
		await flush();
		expect(started).toEqual(["t"]);
		expect(keep.stash).toHaveBeenCalledWith("/g", ["./cfg/mine.ini"]);
	});

	it("starts over when the registry's steps are others now", async () => {
		const { queue, started } = setup();
		outcome(queue.enqueue([c, b], { restored: { done: [key("a")] } }));
		await flush();
		expect(started).toEqual(["c"]);
	});

	it("is done when every step had finished", async () => {
		const { queue, started } = setup();
		const restored = { done: [key("a")] };
		await queue.enqueue([a], { restored, notify: true });
		expect(started).toEqual([]);
	});

	it("lists what had failed for a retry, without telling again", async () => {
		const { queue, started, item } = setup();
		const done = outcome(
			queue.enqueue([a, b], {
				retry: true,
				notify: true,
				record,
				restored: { done: [], error: lost },
			}),
		);
		await flush();
		expect(item(a)).toMatchObject({
			status: DownloadStatus.Failed,
			error: lost,
		});
		expect(item(b)?.status).toBe(DownloadStatus.Failed);
		expect(item(b)?.error).toBeUndefined();
		expect(started).toEqual([]);
		queue.cancel("/g");
		await flush();
		expect(done.error).toBe(lost);
		expect(notify).not.toHaveBeenCalled();

		outcome(
			queue.enqueue([a, b], {
				retry: true,
				restored: { done: [], error: lost },
			}),
		);
		queue.retry("/g");
		await flush();
		expect(started).toEqual(["a"]);
	});
});
