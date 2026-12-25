import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	type DownloadItem,
	type DownloadOptions,
	DownloadStatus,
	type PatchJob,
	type PatchStepOptions,
} from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { PatchDetails } from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn() }));
vi.mock("#lib/download/checksums.js", () => ({
	scopedChecksums: vi.fn(async () => []),
}));
vi.mock("@tauri-apps/plugin-fs", () => ({ mkdir: vi.fn(async () => {}) }));
vi.mock("#lib/system/notify.js", () => ({ notify: vi.fn(async () => {}) }));
vi.mock("#lib/patches/run.js", () => ({ runPatch: vi.fn() }));

const { mkdir } = await import("@tauri-apps/plugin-fs");
const { notify } = await import("#lib/system/notify.js");
const { signInCancelledError } = await import("#lib/download/auth.js");
const { cancelledError, downloadId, isCancelled, patchItemId } = await import(
	"#lib/download/index.js"
);
const { LauncherError } = await import("#lib/core/errors.js");
const { DownloadQueue } = await import("#lib/download/queue.js");
type QueueRunners = import("#lib/download/queue.js").QueueRunners;
type QueueServices = import("#lib/download/queue.js").QueueServices;

/* Fakes */

type SetDownload = Parameters<QueueRunners["download"]>[1];

const setStatus = (
	setDownload: SetDownload,
	id: string,
	status: DownloadStatus,
) =>
	setDownload((list) =>
		list.map((item) => (item.id === id ? { ...item, status } : item)),
	);

/**
 * Downloads that run until the test finishes or fails them, the way
 * processDownload reports: started at once, done at the end, rejecting as
 * cancelled once aborted.
 */
const fakeDownloads = () => {
	const running = new Map<
		string,
		{
			finish: (checksum?: string) => void;
			fail: (err: unknown) => void;
			status: (status: DownloadStatus) => void;
		}
	>();
	const started: string[] = [];
	const download = vi.fn<QueueRunners["download"]>(
		(options, setDownload, withAccount, signal) => {
			const id = downloadId(options);
			started.push(id);
			setStatus(setDownload, id, DownloadStatus.Preparing);
			const dl = options.download;
			const needed = dl.source === "steam" && !dl.anonymous;
			return withAccount(
				needed,
				() =>
					new Promise((resolve, reject) => {
						signal?.addEventListener("abort", () => reject(cancelledError()));
						running.set(id, {
							status: (status) => setStatus(setDownload, id, status),
							finish: (checksum) => {
								running.delete(id);
								setStatus(setDownload, id, DownloadStatus.Done);
								resolve(checksum);
							},
							fail: (err) => {
								running.delete(id);
								reject(err);
							},
						});
					}),
			);
		},
	);
	return { download, running, started };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const https = (url: string, installDir = "/g", modId?: string) =>
	({
		instanceId: "1",
		installDir,
		download: { source: "https", url },
		modId,
	}) as DownloadOptions;

const steam = (manifestId: string, installDir = "/g") =>
	({
		instanceId: "1",
		installDir,
		download: { source: "steam", appId: 1, depotId: 2, manifestId },
	}) as DownloadOptions;

const patch = (id: string, when: "install" | "launch" = "install") =>
	({ id, when }) as PatchDetails;

const job = (patches: PatchDetails[], installDir = "/g"): PatchJob => ({
	appId: "game",
	instanceId: "1",
	installDir,
	patches,
});

// A patch as a step of its own, among the downloads
const patchStep = (
	id: string,
	when: "install" | "launch" = "install",
	installDir = "/g",
): PatchStepOptions => ({
	appId: "game",
	instanceId: "1",
	installDir,
	patch: patch(id, when),
});

const entry = {
	appId: "game",
	instanceId: "1",
	appName: "The Game",
	installPath: "/g",
} as LibraryEntry;

const setup = () => {
	const downloads = fakeDownloads();
	const patchRunner = vi.fn<QueueRunners["patch"]>(async () => {});
	const moveRunner = vi.fn<QueueRunners["move"]>(async () => ({
		copied: true,
	}));
	const copyRunner = vi.fn<QueueRunners["copy"]>(async () => {});
	// Nothing kept is there, unless a test says otherwise
	const keep = {
		stash: vi.fn<QueueRunners["keep"]["stash"]>(async () => []),
		restore: vi.fn<QueueRunners["keep"]["restore"]>(async () => 0),
		find: vi.fn<QueueRunners["keep"]["find"]>(async () => []),
		match: vi.fn<QueueRunners["keep"]["match"]>(async () => []),
	};
	const discard = vi.fn<QueueRunners["discard"]>(async () => {});
	const modFiles = {
		begin: vi.fn(async () => 7),
		finish: vi.fn(async () => {}),
		update: vi.fn(async () => {}),
	};
	const queue = new DownloadQueue({
		download: downloads.download,
		patch: patchRunner,
		move: moveRunner,
		copy: copyRunner,
		keep,
		discard,
		modFiles,
	});
	const services = {
		entries: [entry],
		updateEntry: vi.fn<QueueServices["updateEntry"]>(async () => {}),
		showError: vi.fn(async () => {}),
		t: vi.fn((key: string) => key),
		withAccount: vi.fn((_needed, run) => run("account")),
		runScript: vi.fn(async () => true),
	} satisfies QueueServices;
	queue.setServices(services);
	const statuses = () =>
		Object.fromEntries(
			queue.getSnapshot().map((item: DownloadItem) => [item.id, item.status]),
		);
	return {
		queue,
		services,
		patchRunner,
		moveRunner,
		copyRunner,
		keep,
		discard,
		statuses,
		...downloads,
	};
};

/** Records how a promise settled, without an unhandled rejection. */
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

beforeEach(() => {
	vi.mocked(notify).mockClear();
});

describe("DownloadQueue", () => {
	const a = https("https://x/a");
	const b = https("https://x/b");

	it("runs one queued download at a time, in order, then clears the list", async () => {
		const { queue, running, started } = setup();
		const done = outcome(queue.enqueue([a, b]));
		await flush();
		expect(started).toEqual([downloadId(a)]);

		running.get(downloadId(a))?.finish();
		await flush();
		expect(started).toEqual([downloadId(a), downloadId(b)]);
		expect(done.done).toBeUndefined();

		running.get(downloadId(b))?.finish();
		await flush();
		expect(done.done).toBe(true);
		expect(queue.getSnapshot()).toEqual([]);
	});

	it("tells subscribers about changes, with a new list each time", async () => {
		const { queue } = setup();
		const listener = vi.fn();
		const unsubscribe = queue.subscribe(listener);
		const before = queue.getSnapshot();
		outcome(queue.enqueue([a]));
		expect(listener).toHaveBeenCalled();
		expect(queue.getSnapshot()).not.toBe(before);
		// Listing it again changes nothing
		listener.mockClear();
		outcome(queue.enqueue([a]));
		expect(listener).not.toHaveBeenCalled();
		unsubscribe();
	});

	it("starts a priority HTTPS download while another one runs", async () => {
		const { queue, running, started } = setup();
		outcome(queue.enqueue([steam("m1")]));
		await flush();
		const other = https("https://x/o", "/other");
		const now = outcome(queue.enqueue([other], { priority: true }));
		await flush();
		expect(started).toEqual([downloadId(steam("m1")), downloadId(other)]);
		running.get(downloadId(other))?.finish();
		await flush();
		expect(now.done).toBe(true);
	});

	it("puts a priority job behind what goes into its folder, before the rest", async () => {
		const { queue, running, started } = setup();
		outcome(queue.enqueue([steam("m1")]));
		outcome(queue.enqueue([https("https://x/o", "/other")]));
		await flush();
		outcome(queue.enqueue([a], { priority: true }));
		await flush();
		expect(started).toEqual([downloadId(steam("m1"))]);
		running.get(downloadId(steam("m1")))?.finish();
		await flush();
		expect(started.at(-1)).toBe(downloadId(a));
	});

	it("tells once when a job begins to change files", async () => {
		const { queue, running } = setup();
		const onChange = vi.fn();
		// All it brings was there already
		outcome(queue.enqueue([a, b, patchStep("p")], { onChange }));
		await flush();
		running.get(downloadId(a))?.finish();
		await flush();
		expect(onChange).not.toHaveBeenCalled();
		running.get(downloadId(b))?.fail(new LauncherError("errors.x", "404"));
		await flush();
		expect(onChange).not.toHaveBeenCalled();

		outcome(queue.enqueue([a, patchStep("p"), patchStep("q")], { onChange }));
		await flush();
		running.get(downloadId(a))?.finish();
		await flush();
		await flush();
		expect(onChange).toHaveBeenCalledOnce();

		// Steam writes in place as soon as it transfers
		const steamChange = vi.fn();
		outcome(queue.enqueue([steam("m1")], { onChange: steamChange }));
		await flush();
		running.get(downloadId(steam("m1")))?.status(DownloadStatus.Downloading);
		expect(steamChange).toHaveBeenCalledOnce();
	});

	it("reports a failure once with the game's name and goes on", async () => {
		const { queue, running, started, services } = setup();
		const done = outcome(queue.enqueue([a], { notify: true }));
		const next = outcome(queue.enqueue([https("https://x/c", "/other")]));
		await flush();
		running
			.get(downloadId(a))
			?.fail(new LauncherError("errors.download.failed", "broken"));
		await flush();
		expect(services.showError).toHaveBeenCalledTimes(1);
		expect(services.showError).toHaveBeenCalledWith(
			expect.objectContaining({ key: "errors.download.failed" }),
			{ params: { game: "The Game" } },
		);
		expect(done.error).toBeInstanceOf(LauncherError);
		expect(notify).toHaveBeenCalledWith(
			"notifications.download.failed.title",
			"notifications.download.failed.body",
		);
		expect(started).toEqual([
			downloadId(a),
			downloadId(https("https://x/c", "/other")),
		]);
		expect(next.done).toBeUndefined();
	});

	describe("with retry", () => {
		const broken = new LauncherError("errors.download.failed", "broken");
		const other = https("https://x/c", "/other");

		it("keeps a failed step and the ones after it, and goes on", async () => {
			const { queue, running, started, services, statuses } = setup();
			const done = outcome(
				queue.enqueue([a, b], { notify: true, retry: true }),
			);
			outcome(queue.enqueue([other]));
			await flush();
			running.get(downloadId(a))?.fail(broken);
			await flush();
			expect(services.showError).not.toHaveBeenCalled();
			expect(done).toEqual({});
			expect(statuses()[downloadId(a)]).toBe(DownloadStatus.Failed);
			expect(statuses()[downloadId(b)]).toBe(DownloadStatus.Failed);
			expect(queue.getSnapshot()[0].error).toBe(broken);
			expect(started.at(-1)).toBe(downloadId(other));
			expect(notify).toHaveBeenCalledTimes(1);
		});

		it("finishes the job once a retry succeeds", async () => {
			const { queue, running, started } = setup();
			const done = outcome(queue.enqueue([a, b], { retry: true }));
			await flush();
			running.get(downloadId(a))?.fail(broken);
			await flush();
			queue.retry("/g");
			await flush();
			running.get(downloadId(a))?.finish();
			await flush();
			running.get(downloadId(b))?.finish();
			await flush();
			expect(started).toEqual([a, a, b].map(downloadId));
			expect(done.done).toBe(true);
			expect(queue.getSnapshot()).toEqual([]);
		});

		it("ends with its error when cancelled, without a second notification", async () => {
			const { queue, running } = setup();
			const done = outcome(
				queue.enqueue([a, b], { notify: true, retry: true }),
			);
			await flush();
			running.get(downloadId(a))?.fail(broken);
			await flush();
			queue.cancel("/g");
			await flush();
			expect(done.error).toBe(broken);
			expect(queue.getSnapshot()).toEqual([]);
			expect(notify).toHaveBeenCalledTimes(1);
		});

		it("runs again when the same step is queued anew", async () => {
			const { queue, running, services } = setup();
			const first = outcome(queue.enqueue([a], { retry: true }));
			await flush();
			running.get(downloadId(a))?.fail(broken);
			await flush();
			// One that has to hear about a failure, like a launch
			const second = outcome(queue.enqueue([a], { priority: true }));
			await flush();
			running.get(downloadId(a))?.fail(broken);
			await flush();
			expect(first.error).toBe(broken);
			expect(second.error).toBe(broken);
			expect(services.showError).toHaveBeenCalledTimes(1);
		});
	});

	it("goes on while a failure's dialog is open", async () => {
		const { queue, running, started, services } = setup();
		services.showError.mockReturnValue(new Promise(() => {}));
		outcome(queue.enqueue([a]));
		outcome(queue.enqueue([https("https://x/c", "/other")]));
		await flush();
		running.get(downloadId(a))?.fail(new LauncherError("errors.x", "x"));
		await flush();
		expect(started).toHaveLength(2);
	});

	it("records the checksum a download was checked against", async () => {
		const { queue, running, services } = setup();
		outcome(queue.enqueue([a]));
		await flush();
		running.get(downloadId(a))?.finish("abc");
		await flush();
		expect(services.updateEntry).toHaveBeenCalledWith(
			"game",
			"1",
			expect.any(Function),
		);
		const change = services.updateEntry.mock.calls[0][2];
		expect(change(entry)).toEqual({
			checksums: { "https:https://x/a:": "abc" },
		});
	});

	it("cancels the running download and the waiting ones, silently", async () => {
		const { queue, running, services, statuses } = setup();
		const first = outcome(queue.enqueue([a], { notify: true }));
		const second = outcome(queue.enqueue([b]));
		const elsewhere = https("https://x/e", "/other");
		outcome(queue.enqueue([elsewhere]));
		await flush();
		expect(running.has(downloadId(a))).toBe(true);

		queue.cancel("/g");
		await flush();
		expect(isCancelled(first.error)).toBe(true);
		expect(isCancelled(second.error)).toBe(true);
		expect(services.showError).not.toHaveBeenCalled();
		expect(notify).not.toHaveBeenCalled();
		// The other folder's download goes on
		expect(statuses()[downloadId(elsewhere)]).toBe(DownloadStatus.Preparing);
	});

	it("runs a job's patches after its downloads", async () => {
		const { queue, running, patchRunner, services } = setup();
		const p = job([patch("p1")]);
		const done = outcome(queue.enqueue([a], { patches: p }));
		await flush();
		expect(patchRunner).not.toHaveBeenCalled();
		expect(services.updateEntry).not.toHaveBeenCalled();

		running.get(downloadId(a))?.finish();
		await flush();
		expect(patchRunner).toHaveBeenCalledTimes(1);
		expect(patchRunner.mock.calls[0][0]).toBe(p.patches[0]);
		expect(patchRunner.mock.calls[0][1].id).toBe(
			patchItemId("/g", p.patches[0]),
		);
		expect(done.done).toBe(true);
		// Marked for the next launch once files came, until they ran
		expect(services.updateEntry).toHaveBeenCalledTimes(2);
	});

	it("puts a tool's games folder into its patch, and refuses one elsewhere", async () => {
		const ini = {
			id: "task:1",
			when: "install",
			tasks: [
				{
					type: "patch",
					kind: "ini",
					file: "user/config/qt-config.ini",
					set: [{ path: ["UI", "dir"], value: "{gamesDir}" }],
				},
			],
		} as PatchDetails;
		const step = { ...patchStep("task:1"), patch: ini };
		const { queue, patchRunner, services } = setup();
		const tool = {
			...services,
			gamesDir: vi.fn(async () => "C:\\Eden\\Games"),
		};
		queue.setServices(tool);
		await queue.enqueue([step]);
		expect(tool.gamesDir).toHaveBeenCalledWith("game");
		// There before the tool first starts, with no game in it yet
		expect(mkdir).toHaveBeenCalledWith("C:/Eden/Games", { recursive: true });
		expect(patchRunner.mock.calls[0]?.[0].tasks[0]).toMatchObject({
			set: [{ path: ["UI", "dir"], value: "C:/Eden/Games" }],
		});
		// Remembered, to write it again once the folder is another
		expect(
			services.updateEntry.mock.calls
				.map((call) => call[2](entry))
				.find((change) => "gamesDir" in change),
		).toEqual({ gamesDir: "C:/Eden/Games" });

		// A script naming it is left as it is, by a tool or not
		const script = {
			id: "s",
			when: "install",
			tasks: [{ type: "patch", kind: "script", content: "echo {gamesDir}" }],
		} as PatchDetails;
		queue.setServices({ ...services, gamesDir: vi.fn(async () => undefined) });
		await queue.enqueue([{ ...patchStep("s"), patch: script }]);
		expect(patchRunner.mock.calls[1]?.[0]).toBe(script);

		// Not a tool: the placeholder is never written as it is
		queue.setServices({ ...services, gamesDir: vi.fn(async () => undefined) });
		await queue.enqueue([step]).catch(() => {});
		expect(patchRunner).toHaveBeenCalledTimes(2);
		expect(services.showError).toHaveBeenCalledWith(
			expect.objectContaining({ key: "errors.patch.games_dir" }),
			expect.anything(),
		);
	});

	it("marks an install patch between downloads pending until it ran, not until the job ends", async () => {
		const { queue, running, patchRunner, services } = setup();
		const change = (call: number) =>
			services.updateEntry.mock.calls[call]?.[2](entry);
		const done = outcome(queue.enqueue([a, patchStep("between"), b]));
		await flush();
		// Nothing changed in its folder so far
		expect(services.updateEntry).not.toHaveBeenCalled();
		running.get(downloadId(a))?.finish();
		await flush();
		expect(change(0)).toEqual({ patchesPending: true });
		expect(patchRunner).toHaveBeenCalledTimes(1);
		// It ran: the files after it are a download like any other
		expect(change(1)).toEqual({ patchesPending: undefined });
		expect(done.done).toBeUndefined();
		running.get(downloadId(b))?.finish();
		await flush();
		expect(done.done).toBe(true);
	});

	it("leaves the game playable when an update brought nothing", async () => {
		const lost = new LauncherError("errors.download.connection_lost", "lost");
		const marks = (services: { updateEntry: ReturnType<typeof vi.fn> }) =>
			services.updateEntry.mock.calls
				.map((call) => call[2](entry))
				.filter((change) => "patchesPending" in change);

		const failed = setup();
		const done = outcome(
			failed.queue.enqueue([a, patchStep("p")], { priority: true, now: true }),
		);
		await flush();
		failed.running.get(downloadId(a))?.fail(lost);
		await flush();
		expect(done.error).toBe(lost);
		expect(marks(failed.services)).toEqual([]);

		const cancelled = setup();
		outcome(cancelled.queue.enqueue([a, patchStep("p")], { retry: true }));
		await flush();
		cancelled.queue.cancel("/g");
		await flush();
		expect(marks(cancelled.services)).toEqual([]);

		// Its first file came: the patches have to run over it
		const half = setup();
		outcome(half.queue.enqueue([a, b, patchStep("p")]));
		await flush();
		half.running.get(downloadId(a))?.finish();
		await flush();
		half.running.get(downloadId(b))?.fail(lost);
		await flush();
		half.queue.cancel("/g");
		await flush();
		expect(marks(half.services)).toEqual([{ patchesPending: true }]);
	});

	it("records the patches as soon as an archive unpacks or Steam writes", async () => {
		for (const [step, status] of [
			[a, DownloadStatus.Patching],
			[steam("m1"), DownloadStatus.Downloading],
		] as const) {
			const { queue, download, services } = setup();
			outcome(queue.enqueue([step, patchStep("p")]));
			await flush();
			expect(services.updateEntry).not.toHaveBeenCalled();
			setStatus(download.mock.calls[0][1], downloadId(step), status);
			await flush();
			expect(services.updateEntry.mock.calls[0]?.[2](entry)).toEqual({
				patchesPending: true,
			});
		}
	});

	it("makes a patch still waiting wait for both batches", async () => {
		const { queue, running, patchRunner } = setup();
		const p = job([patch("p1")]);
		const first = outcome(queue.enqueue([steam("m1")], { patches: p }));
		await flush();
		const second = outcome(queue.enqueue([a], { priority: true, patches: p }));
		await flush();
		running.get(downloadId(steam("m1")))?.finish();
		await flush();
		expect(patchRunner).not.toHaveBeenCalled();

		running.get(downloadId(a))?.finish();
		await flush();
		expect(patchRunner).toHaveBeenCalledTimes(1);
		expect(first.done).toBe(true);
		expect(second.done).toBe(true);
	});

	it("ends a patch with its download's error, reported only once", async () => {
		const { queue, running, patchRunner, services } = setup();
		const done = outcome(queue.enqueue([a], { patches: job([patch("p1")]) }));
		await flush();
		const error = new LauncherError("errors.download.failed", "broken");
		running.get(downloadId(a))?.fail(error);
		await flush();
		expect(patchRunner).not.toHaveBeenCalled();
		expect(services.showError).toHaveBeenCalledTimes(1);
		expect(done.error).toBe(error);
		expect(queue.getSnapshot()).toEqual([]);
	});

	it("runs patches with no downloads at once with priority, on an idle queue", async () => {
		const { queue, patchRunner } = setup();
		const done = outcome(
			queue.enqueue([], { priority: true, patches: job([patch("p1")]) }),
		);
		await flush();
		expect(patchRunner).toHaveBeenCalledTimes(1);
		expect(done.done).toBe(true);
	});

	it("runs a mod's run once its files arrived, not the instance's", async () => {
		const { queue, running, patchRunner, services } = setup();
		const own = https("https://x/own.zip");
		const mod = https("https://x/mod.zip", "/g", "m");
		const run = { id: "mod:m", when: "launch" } as PatchDetails;
		const done = outcome(queue.enqueue([own, mod], { patches: job([run]) }));
		await flush();
		running.get(downloadId(own))?.finish();
		await flush();
		expect(patchRunner).not.toHaveBeenCalled();
		running.get(downloadId(mod))?.finish();
		await flush();
		expect(patchRunner).toHaveBeenCalledTimes(1);
		expect(done.done).toBe(true);
		// Only install patches are recorded as pending
		expect(services.updateEntry).not.toHaveBeenCalled();
	});

	it("never runs a mod's run when its files failed", async () => {
		const { queue, running, patchRunner } = setup();
		const mod = https("https://x/mod.zip", "/g", "m");
		const run = { id: "mod:m", when: "launch" } as PatchDetails;
		const done = outcome(queue.enqueue([mod], { patches: job([run]) }));
		await flush();
		running
			.get(downloadId(mod))
			?.fail(new LauncherError("errors.download.failed", "broken"));
		await flush();
		expect(patchRunner).not.toHaveBeenCalled();
		expect(done.error).toBeDefined();
	});

	it("runs the latest body of a run queued again while it waits", async () => {
		const { queue, running, patchRunner } = setup();
		const older = { id: "mod:m:settings", when: "launch", tasks: [] };
		const newer = {
			...older,
			tasks: [
				{
					type: "patch",
					kind: "files",
					steps: [{ op: "folder", path: "saves" }],
				},
			],
		};
		const first = outcome(
			queue.enqueue([steam("m1")], {
				patches: job([older as PatchDetails]),
			}),
		);
		await flush();
		const second = outcome(
			queue.enqueue([], { patches: job([newer as PatchDetails]) }),
		);
		await flush();
		expect(patchRunner).not.toHaveBeenCalled();
		running.get(downloadId(steam("m1")))?.finish();
		await flush();
		expect(patchRunner).toHaveBeenCalledTimes(1);
		expect(patchRunner.mock.calls[0][0]).toEqual(newer);
		expect(first.done).toBe(true);
		expect(second.done).toBe(true);
	});

	it("stops downloads waiting for an account once the sign-in is closed", async () => {
		const { queue, services, started } = setup();
		services.withAccount.mockImplementation(async () => {
			throw signInCancelledError();
		});
		const first = outcome(queue.enqueue([steam("m1")]));
		const second = outcome(queue.enqueue([steam("m2", "/other")]));
		await flush();
		expect(started).toEqual([downloadId(steam("m1"))]);
		expect(isCancelled(first.error)).toBe(true);
		expect(isCancelled(second.error)).toBe(true);
		expect(services.showError).not.toHaveBeenCalled();
	});

	it("notifies once for back-to-back calls into one folder", async () => {
		const { queue, running } = setup();
		const mod = https("https://x/m", "/g", "mod");
		outcome(queue.enqueue([a], { notify: true }));
		outcome(queue.enqueue([mod]));
		await flush();
		running.get(downloadId(a))?.finish();
		await flush();
		expect(notify).not.toHaveBeenCalled();
		running.get(downloadId(mod))?.finish();
		await flush();
		expect(notify).toHaveBeenCalledTimes(1);
		expect(notify).toHaveBeenCalledWith(
			"notifications.download.done.title",
			"notifications.download.done.body",
		);
	});

	describe("jobs", () => {
		it("runs a job's steps strictly in the order given, then its patches", async () => {
			const { queue, running, patchRunner, started } = setup();
			const mod = https("https://x/mod.zip", "/g", "m");
			const between = patchStep("between");
			const last = patch("last", "launch");
			const order: string[] = [];
			patchRunner.mockImplementation(async (p) => {
				order.push(p.id);
			});
			const done = outcome(
				queue.enqueue([a, between, mod], { patches: job([last]) }),
			);
			await flush();
			expect(started).toEqual([downloadId(a)]);
			running.get(downloadId(a))?.finish();
			await flush();
			// The patch between ran before the mod's files came
			expect(order).toEqual(["between"]);
			expect(started).toEqual([downloadId(a), downloadId(mod)]);
			running.get(downloadId(mod))?.finish();
			await flush();
			expect(order).toEqual(["between", "last"]);
			expect(done.done).toBe(true);
		});

		it("keeps a patch between downloads in its place when the job comes again", async () => {
			const { queue, running, patchRunner, started } = setup();
			const blocker = steam("m1");
			outcome(queue.enqueue([blocker]));
			const order: string[] = [];
			patchRunner.mockImplementation(async (p) => {
				order.push(p.id);
			});
			const steps = [a, patchStep("between"), b];
			const first = outcome(queue.enqueue(steps));
			const second = outcome(queue.enqueue(steps));
			await flush();
			running.get(downloadId(blocker))?.finish();
			await flush();
			running.get(downloadId(a))?.finish();
			await flush();
			expect(order).toEqual(["between"]);
			expect(started).toEqual([
				downloadId(blocker),
				downloadId(a),
				downloadId(b),
			]);
			running.get(downloadId(b))?.finish();
			await flush();
			expect(order).toEqual(["between"]);
			expect(first.done).toBe(true);
			expect(second.done).toBe(true);
		});

		it("ends the rest of a job when a step fails, reporting it once", async () => {
			const { queue, running, patchRunner, services, started } = setup();
			patchRunner.mockImplementationOnce(async () => {
				throw new LauncherError("errors.download.failed", "broken");
			});
			const done = outcome(
				queue.enqueue([a, patchStep("p1"), https("https://x/m", "/g", "m")], {
					patches: job([patch("p2", "launch")]),
				}),
			);
			const other = outcome(queue.enqueue([https("https://x/o", "/other")]));
			await flush();
			running.get(downloadId(a))?.finish();
			await flush();
			expect(patchRunner).toHaveBeenCalledTimes(1);
			expect(services.showError).toHaveBeenCalledTimes(1);
			expect(done.error).toBeInstanceOf(LauncherError);
			// The mod's files never came; the other job goes on
			expect(started).toEqual([
				downloadId(a),
				downloadId(https("https://x/o", "/other")),
			]);
			expect(other.done).toBeUndefined();
		});

		it("runs a download two waiting jobs share once", async () => {
			const { queue, running, started } = setup();
			outcome(queue.enqueue([steam("m1")]));
			const first = outcome(queue.enqueue([a, b]));
			const second = outcome(queue.enqueue([b]));
			await flush();
			running.get(downloadId(steam("m1")))?.finish();
			await flush();
			running.get(downloadId(a))?.finish();
			await flush();
			running.get(downloadId(b))?.finish();
			await flush();
			expect(started.filter((id) => id === downloadId(b))).toHaveLength(1);
			expect(first.done).toBe(true);
			expect(second.done).toBe(true);
		});

		for (const how of ["failed", "cancelled"] as const)
			it(`runs a job again after it ${how}, while the list goes on`, async () => {
				const { queue, running, started, services } = setup();
				const elsewhere = https("https://x/o", "/other");
				outcome(queue.enqueue([elsewhere]));
				const p = job([patch("p1")]);
				const first = outcome(queue.enqueue([a], { patches: p }));
				await flush();
				running.get(downloadId(elsewhere))?.finish();
				await flush();
				outcome(queue.enqueue([https("https://x/p", "/other")]));
				await flush();
				if (how === "cancelled") queue.cancel("/g");
				else
					running
						.get(downloadId(a))
						?.fail(new LauncherError("errors.download.failed", "broken"));
				await flush();
				expect(first.error).toBeDefined();
				services.showError.mockClear();

				const second = outcome(queue.enqueue([a], { patches: p }));
				await flush();
				running.get(downloadId(https("https://x/p", "/other")))?.finish();
				await flush();
				expect(started.filter((id) => id === downloadId(a))).toHaveLength(2);
				running
					.get(downloadId(a))
					?.fail(new LauncherError("errors.download.failed", "broken"));
				await flush();
				expect(services.showError).toHaveBeenCalledTimes(1);
				expect(second.error).toBeInstanceOf(LauncherError);
			});

		it("never holds up two jobs sharing steps in another order", async () => {
			const { queue, running } = setup();
			outcome(queue.enqueue([steam("m1")]));
			const first = outcome(queue.enqueue([a, b]));
			const second = outcome(queue.enqueue([b, a]));
			await flush();
			for (const id of [steam("m1"), a, b].map((d) => downloadId(d))) {
				running.get(id)?.finish();
				await flush();
			}
			expect(first.done).toBe(true);
			expect(second.done).toBe(true);
		});

		it("lists a finished step anew for a later job", async () => {
			const { queue, running, started } = setup();
			const elsewhere = https("https://x/o", "/other");
			outcome(queue.enqueue([elsewhere]));
			outcome(queue.enqueue([a]));
			await flush();
			running.get(downloadId(elsewhere))?.finish();
			await flush();
			running.get(downloadId(a))?.finish();
			await flush();
			// Another folder's download keeps the list
			outcome(queue.enqueue([https("https://x/p", "/other")]));
			const again = outcome(queue.enqueue([a]));
			await flush();
			running.get(downloadId(https("https://x/p", "/other")))?.finish();
			await flush();
			expect(started.filter((id) => id === downloadId(a))).toHaveLength(2);
			running.get(downloadId(a))?.finish();
			await flush();
			expect(again.done).toBe(true);
		});
	});

	describe("moving and deleting a folder", () => {
		const moveJob = {
			appId: "game",
			instanceId: "1",
			from: "/g",
			to: "/new",
			executable: "game.exe",
		};

		it("deletes files only once the cancelled download stopped", async () => {
			const { queue, download } = setup();
			let stop = () => {};
			// Cancelled at once, still writing until `stop`
			download.mockImplementation(
				() =>
					new Promise((_, reject) => {
						stop = () => reject(cancelledError());
					}),
			);
			const first = outcome(queue.enqueue([a]));
			await flush();
			const remove = vi.fn(async () => {});
			const removed = outcome(queue.cancelAndRemove("/g", remove));
			await flush();
			expect(remove).not.toHaveBeenCalled();
			// Nothing new goes into a folder about to be deleted
			const again = outcome(queue.enqueue([b]));
			await flush();
			expect(again.error).toMatchObject({ key: "errors.download.folder_busy" });

			stop();
			await flush();
			expect(isCancelled(first.error)).toBe(true);
			expect(remove).toHaveBeenCalledTimes(1);
			expect(removed.done).toBe(true);
			outcome(queue.enqueue([b]));
			await flush();
			expect(download).toHaveBeenCalledTimes(2);
		});

		it("moves before what still waits, and holds the folder", async () => {
			const { queue, moveRunner, running, started } = setup();
			const elsewhere = https("https://x/1", "/other");
			const later = https("https://x/2", "/other");
			outcome(queue.enqueue([elsewhere, later]));
			await flush();
			let finish = () => {};
			moveRunner.mockImplementation(
				() =>
					new Promise((resolve) => {
						finish = () => resolve({ copied: true });
					}),
			);
			const moved = outcome(queue.move(moveJob));
			await flush();
			expect(moveRunner).not.toHaveBeenCalled();
			expect(queue.isHeld("/g")).toBe(true);

			running.get(downloadId(elsewhere))?.finish();
			await flush();
			expect(moveRunner).toHaveBeenCalledTimes(1);
			expect(started).toEqual([downloadId(elsewhere)]);

			finish();
			await flush();
			expect(moved.done).toBe(true);
			expect(queue.isHeld("/g")).toBe(false);
			expect(notify).toHaveBeenCalledWith(
				"notifications.move.done.title",
				"notifications.move.done.body",
			);
			expect(started).toEqual([downloadId(elsewhere), downloadId(later)]);
		});

		it("moves a game a tool opens only within the tool's games folder", async () => {
			const { queue, moveRunner, services } = setup();
			const toolGamesOf = vi.fn(async () => "/s/eden/Games");
			queue.setServices({ ...services, toolGamesOf });
			const out = outcome(queue.move(moveJob));
			await flush();
			expect(toolGamesOf).toHaveBeenCalledWith("game", "1");
			expect(out.error).toMatchObject({ key: "errors.move.outside_games" });
			expect(moveRunner).not.toHaveBeenCalled();
			expect(queue.isHeld("/g")).toBe(false);

			const within = outcome(
				queue.move({ ...moveJob, to: "/s/eden/Games/game/1" }),
			);
			await flush();
			expect(within.done).toBe(true);
			expect(moveRunner).toHaveBeenCalledTimes(1);
		});

		it("does not move a folder something goes into", async () => {
			const { queue, moveRunner, services } = setup();
			outcome(queue.enqueue([a]));
			await flush();
			const moved = outcome(queue.move(moveJob));
			await flush();
			expect(moved.error).toMatchObject({ key: "errors.download.folder_busy" });
			expect(services.showError).toHaveBeenCalledTimes(1);
			expect(moveRunner).not.toHaveBeenCalled();
		});

		it("a cancelled move frees the folder once it stopped", async () => {
			const { queue, moveRunner, services } = setup();
			let stop = () => {};
			moveRunner.mockImplementation(
				() =>
					new Promise((_, reject) => {
						stop = () => reject(cancelledError());
					}),
			);
			const moved = outcome(queue.move(moveJob));
			await flush();
			queue.cancel("/g");
			await flush();
			expect(moveRunner.mock.calls[0][1].signal.aborted).toBe(true);
			expect(queue.isHeld("/g")).toBe(true);
			stop();
			await flush();
			expect(isCancelled(moved.error)).toBe(true);
			expect(queue.isHeld("/g")).toBe(false);
			expect(services.showError).not.toHaveBeenCalled();
		});
	});
});

describe("copying from Steam", () => {
	const job = {
		appId: "game",
		instanceId: "1",
		steamAppId: 10,
		from: "/steam/game",
		to: "/new",
	};

	it("holds the folder, then lets the download check the files", async () => {
		const { queue, copyRunner, started } = setup();
		let finish = () => {};
		copyRunner.mockImplementation(
			() =>
				new Promise((resolve) => {
					finish = resolve;
				}),
		);
		const copied = outcome(queue.copy(job));
		await flush();
		expect(queue.getSnapshot()).toMatchObject([
			{ installDir: "/new", copyFrom: "/steam/game" },
		]);
		const early = outcome(queue.enqueue([https("https://x/1", "/new")]));
		await flush();
		expect(early.error).toMatchObject({ key: "errors.download.folder_busy" });
		finish();
		await flush();
		expect(copied.done).toBe(true);
		const check = https("https://x/2", "/new");
		outcome(queue.enqueue([check]));
		await flush();
		expect(started).toEqual([downloadId(check)]);
	});

	it("reports a failure but not a cancel", async () => {
		const { queue, copyRunner, services } = setup();
		copyRunner.mockRejectedValueOnce(new LauncherError("errors.x", "x"));
		const failed = outcome(queue.copy(job));
		await flush();
		expect(failed.error).toMatchObject({ key: "errors.x" });
		expect(services.showError).toHaveBeenCalledTimes(1);

		let stop = () => {};
		copyRunner.mockImplementation(
			() =>
				new Promise((_, reject) => {
					stop = () => reject(cancelledError());
				}),
		);
		const cancelled = outcome(queue.copy(job));
		await flush();
		queue.cancel("/new");
		expect(copyRunner.mock.calls[1][1].signal.aborted).toBe(true);
		stop();
		await flush();
		expect(isCancelled(cancelled.error)).toBe(true);
		expect(services.showError).toHaveBeenCalledTimes(1);
		expect(queue.isHeld("/new")).toBe(false);
	});
});

describe("kept files", () => {
	const kept = (options: DownloadOptions) => ({ ...options, keep: ["cfg/"] });
	const a = kept(https("https://x/a"));
	const b = kept(https("https://x/b"));

	// What the queue last wrote to the entry's keptPatched
	const lastPatched = (services: QueueServices, current: string[]) => {
		const change = vi.mocked(services.updateEntry).mock.calls.at(-1)?.[2];
		return change?.({ ...entry, keptPatched: current }).keptPatched;
	};

	it("puts them aside around a download and brings them back", async () => {
		const { queue, keep, running, started } = setup();
		const done = outcome(queue.enqueue([a]));
		await flush();
		expect(keep.stash).toHaveBeenCalledWith("/g", ["cfg/"]);
		expect(started).toEqual([downloadId(a)]);
		expect(keep.restore).not.toHaveBeenCalled();

		running.get(downloadId(a))?.finish();
		await flush();
		expect(keep.restore).toHaveBeenCalledWith("/g");
		expect(done.done).toBe(true);
	});

	it("brings them back when the download fails or is cancelled", async () => {
		const { queue, keep, running, services } = setup();
		const failed = outcome(queue.enqueue([a]));
		await flush();
		running.get(downloadId(a))?.fail(new LauncherError("errors.x", "x"));
		await flush();
		expect(keep.restore).toHaveBeenCalledTimes(1);
		expect(failed.error).toBeDefined();
		expect(services.showError).toHaveBeenCalled();

		const cancelled = outcome(queue.enqueue([b]));
		await flush();
		queue.cancel("/g");
		await flush();
		expect(keep.restore).toHaveBeenCalledTimes(2);
		expect(isCancelled(cancelled.error)).toBe(true);
	});

	it("leaves a download alone without a list", async () => {
		const { queue, keep, running } = setup();
		const plain = https("https://x/plain");
		outcome(queue.enqueue([plain]));
		await flush();
		running.get(downloadId(plain))?.finish();
		await flush();
		expect(keep.stash).not.toHaveBeenCalled();
		expect(keep.restore).not.toHaveBeenCalled();
	});

	it("puts them aside for one download at a time in a folder", async () => {
		const { queue, keep, running, started } = setup();
		// Quick, so beside the queue; the second goes into the queue itself
		outcome(queue.enqueue([a], { priority: true }));
		await flush();
		outcome(queue.enqueue([b], { priority: true }));
		await flush();
		expect(keep.stash).toHaveBeenCalledTimes(1);
		expect(started).toEqual([downloadId(a)]);

		running.get(downloadId(a))?.finish();
		await flush();
		await flush();
		expect(keep.restore).toHaveBeenCalledTimes(1);
		expect(keep.stash).toHaveBeenCalledTimes(2);
		expect(started).toEqual([downloadId(a), downloadId(b)]);
	});

	it("lets the patch tasks change a kept file that just came", async () => {
		const { queue, keep, running, services } = setup();
		keep.stash.mockResolvedValue(["cfg/old.ini"]);
		keep.find.mockResolvedValue(["cfg/old.ini", "cfg/Game.ini"]);
		outcome(queue.enqueue([a]));
		await flush();
		running.get(downloadId(a))?.finish();
		await flush();
		// It came with the download: its patch tasks run again
		expect(
			lastPatched(services, [
				"mod:m|cfg/game.ini",
				"task:1|cfg/game.ini",
				"task:1|cfg/old.ini",
			]),
		).toEqual(["task:1|cfg/old.ini"]);
	});

	it("checks a missing kept file, so the download isn't skipped", async () => {
		const { queue, keep, download, running } = setup();
		const map = {
			"bin/game.dll": "b".repeat(64),
		};
		const keptMap = { "cfg/game.ini": "a".repeat(64) };
		const withMap = {
			...a,
			download: {
				...a.download,
				resolvedChecksum: map,
				keptChecksum: keptMap,
			},
		} as DownloadOptions;
		// Nothing put aside: the kept file isn't there
		const done = outcome(queue.enqueue([withMap]));
		await flush();
		expect(download.mock.calls[0]?.[0].download.resolvedChecksum).toEqual({
			...map,
			...keptMap,
		});
		running.get(downloadId(withMap))?.finish();
		await flush();
		expect(done.done).toBe(true);
		expect(keep.restore).toHaveBeenCalled();

		// With it there, the registry's checksum as it is
		keep.stash.mockResolvedValue(["cfg/Game.ini"]);
		outcome(queue.enqueue([withMap]));
		await flush();
		expect(download.mock.calls[1]?.[0].download.resolvedChecksum).toEqual(map);
	});

	it("leaves the files aside to a download going into the folder", async () => {
		const { queue, keep, running } = setup();
		outcome(queue.enqueue([a]));
		await flush();
		await expect(queue.restoreKept("/g")).resolves.toBe(0);
		expect(keep.restore).not.toHaveBeenCalled();
		running.get(downloadId(a))?.finish();
		await flush();
		keep.restore.mockClear();
		keep.restore.mockResolvedValue(2);
		await expect(queue.restoreKept("/g")).resolves.toBe(2);
	});

	describe("patch tasks", () => {
		const tasks = [
			{ type: "patch", kind: "ini", file: "cfg\\Game.ini" },
			{ type: "patch", kind: "text", file: "readme.txt" },
		];
		const step = {
			...patchStep("mod:m", "launch"),
			keep: ["cfg/"],
			// Not an install patch, so the entry only hears about kept files
			patch: { id: "mod:m", when: "launch", tasks },
		} as PatchStepOptions;

		it("skip a kept file a patch changed before, while it is there", async () => {
			const { queue, keep, patchRunner, services } = setup();
			services.entries = [{ ...entry, keptPatched: ["mod:m|cfg/game.ini"] }];
			keep.match.mockImplementation(async (paths) =>
				paths.filter((path) => path.startsWith("cfg/")),
			);
			keep.find.mockResolvedValue(["cfg/Game.ini"]);
			await queue.enqueue([step]);
			expect(keep.match).toHaveBeenCalledWith(
				["cfg/Game.ini", "readme.txt"],
				["cfg/"],
			);
			expect(patchRunner.mock.calls[0]?.[0].tasks).toEqual([tasks[1]]);
			expect(services.updateEntry).not.toHaveBeenCalledWith(
				"game",
				"1",
				expect.anything(),
			);
		});

		it("change it and remember it the first time", async () => {
			const { queue, keep, patchRunner, services } = setup();
			keep.match.mockImplementation(async (paths) =>
				paths.filter((path) => path.startsWith("cfg/")),
			);
			keep.find.mockResolvedValue(["cfg/Game.ini"]);
			await queue.enqueue([step]);
			expect(patchRunner.mock.calls[0]?.[0].tasks).toEqual(tasks);
			expect(lastPatched(services, ["task:1|cfg/game.ini"])).toEqual([
				"task:1|cfg/game.ini",
				"mod:m|cfg/game.ini",
			]);
			// Not looked for on disk: no patch ran on it yet
			expect(keep.find).not.toHaveBeenCalled();
		});

		it("change it again when it names another games folder", async () => {
			const { queue, keep, patchRunner, services } = setup();
			const ini = {
				type: "patch",
				kind: "ini",
				file: "user/config/qt-config.ini",
				set: [{ path: ["UI", "dir"], value: "{gamesDir}" }],
			};
			const toolStep = {
				...patchStep("task:1"),
				keep: ["user/"],
				patch: { id: "task:1", when: "install", tasks: [ini] },
			} as PatchStepOptions;
			const marked = {
				...entry,
				keptPatched: ["task:1|user/config/qt-config.ini"],
			};
			keep.match.mockImplementation(async (paths) => paths);
			keep.find.mockResolvedValue(["user/config/qt-config.ini"]);
			// The same folder: the player's file stays
			queue.setServices({
				...services,
				entries: [{ ...marked, gamesDir: "/s/eden/Games" }],
				gamesDir: async () => "/s/eden/Games",
			});
			await queue.enqueue([toolStep]);
			expect(patchRunner.mock.calls[0]?.[0].tasks).toEqual([]);
			// Another one: written again
			queue.setServices({
				...services,
				entries: [{ ...marked, gamesDir: "/old/Games" }],
				gamesDir: async () => "/s/eden/Games",
			});
			await queue.enqueue([toolStep]);
			expect(patchRunner.mock.calls[1]?.[0].tasks).toMatchObject([
				{ set: [{ value: "/s/eden/Games" }] },
			]);
		});

		it("change it again once it is gone", async () => {
			const { queue, keep, patchRunner, services } = setup();
			services.entries = [{ ...entry, keptPatched: ["mod:m|cfg/game.ini"] }];
			keep.match.mockImplementation(async (paths) =>
				paths.filter((path) => path.startsWith("cfg/")),
			);
			await queue.enqueue([step]);
			expect(patchRunner.mock.calls[0]?.[0].tasks).toEqual(tasks);
		});
	});
});
