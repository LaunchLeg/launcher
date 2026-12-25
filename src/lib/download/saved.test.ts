import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryEntry } from "#schema/library.js";
import { type SavedJob, savedQueueSchema } from "#schema/queue.js";
import type { AppDetails, ModDetails } from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn() }));
vi.mock("#lib/settings/preferences.js", () => ({}));
const findOutdated = vi.fn();
vi.mock("#lib/instance/updates.js", () => ({
	findOutdated,
	updateTarget: () => ({}),
}));
const updateInstance = vi.fn(async () => {});
vi.mock("#lib/instance/actions.js", () => ({ updateInstance }));

const { keepQueueSaved, restoreQueue } = await import("#lib/download/saved.js");
type RestoreDeps = import("#lib/download/saved.js").RestoreDeps;

const mod = (id: string, requires?: string): ModDetails =>
	({
		id,
		name: id,
		when: "install",
		...(requires && { requires: [{ mod: requires }] }),
		tasks: [{ type: "download", source: "https", url: `https://x.test/${id}` }],
	}) as unknown as ModDetails;

const app = {
	id: "game",
	name: "Game",
	instances: [
		{
			version: "1",
			tasks: [
				{ type: "download", source: "https", url: "https://x.test/game" },
			],
		},
	],
	mods: [mod("core"), mod("addon", "core")],
} as unknown as AppDetails;

const setup = (change: Partial<LibraryEntry> = {}, resume = false) => {
	const entry = {
		appId: "game",
		instanceId: "1",
		appName: "Game",
		os: "windows",
		installPath: "/g",
		status: "installed",
		...change,
	} as LibraryEntry;
	const enqueue = vi.fn<RestoreDeps["enqueue"]>(async () => {});
	const deps = {
		apps: [app],
		getEntry: (appId: string) => (appId === "game" ? entry : undefined),
		updateEntry: vi.fn(async () => {}),
		addEntry: vi.fn(async () => {}),
		removeEntry: vi.fn(async () => {}),
		isUnlisted: () => false,
		enqueue,
		keptApp: async () => undefined,
		onError: vi.fn(),
		restoreKept: vi.fn(async () => 0),
		resume,
	} satisfies RestoreDeps;
	// What each queued job came with
	const queued = () => enqueue.mock.calls.map(([, options]) => options ?? {});
	return { deps, enqueue, queued };
};

const job = (change: Partial<SavedJob> = {}): SavedJob => ({
	kind: "install",
	appId: "game",
	instanceId: "1",
	installDir: "/g",
	done: ["https:a:"],
	paused: false,
	...change,
});

describe("the queue of the last run", () => {
	it("comes back paused, from the registry as it is now", async () => {
		const { deps, enqueue, queued } = setup({ status: "incomplete" });
		await restoreQueue([job({ shortcuts: ["desktop"] })], deps);
		expect(deps.restoreKept).toHaveBeenCalledWith("/g");
		expect(enqueue.mock.calls[0][0]).toMatchObject([
			{ installDir: "/g", download: { url: "https://x.test/game" } },
		]);
		expect(queued()[0]).toMatchObject({
			retry: true,
			record: { kind: "install", shortcuts: ["desktop"] },
			restored: { done: ["https:a:"], paused: true },
		});
	});

	it("goes on by itself when asked to, but not what was paused", async () => {
		const { deps, queued } = setup({}, true);
		await restoreQueue([job()], deps);
		await restoreQueue([job({ paused: true })], deps);
		expect(queued().map(({ restored }) => restored?.paused)).toEqual([
			false,
			true,
		]);
	});

	it("leaves out the install of a version no longer listed", async () => {
		const { deps, enqueue } = setup({ status: "incomplete" });
		await restoreQueue([job()], { ...deps, isUnlisted: () => true });
		expect(enqueue).not.toHaveBeenCalled();
		expect(deps.updateEntry).not.toHaveBeenCalled();
	});

	it("lists what had failed for a retry", async () => {
		const { deps, queued } = setup();
		await restoreQueue(
			[job({ error: { key: "errors.download.failed", params: { a: "b" } } })],
			deps,
		);
		expect(queued()[0].restored).toMatchObject({
			paused: false,
			error: { key: "errors.download.failed", params: { a: "b" } },
		});
	});

	it("leaves out what is gone or has moved", async () => {
		const { deps, enqueue } = setup({ installPath: "/elsewhere" });
		await restoreQueue(
			[
				job(),
				job({ appId: "gone" }),
				job({ kind: "mod", modId: "core" }),
				job({ kind: "localMod", modId: "local:x", installDir: "/mods/x" }),
			],
			deps,
		);
		expect(enqueue).not.toHaveBeenCalled();
	});

	it("queues a game's mods together, without those the registry dropped", async () => {
		const { deps, queued } = setup();
		await restoreQueue(
			[
				job({ kind: "mod", modId: "addon", done: ["2"] }),
				job({ kind: "mod", modId: "core", done: ["1"] }),
				job({ kind: "mod", modId: "dropped" }),
			],
			deps,
		);
		expect(
			queued().map(({ record, restored }) => [record?.modId, restored?.done]),
		).toEqual([
			["core", ["1"]],
			["addon", ["2"]],
		]);
	});

	it("looks again for what an update still has to bring", async () => {
		const { deps } = setup();
		findOutdated.mockResolvedValueOnce([]);
		await restoreQueue([job({ kind: "update" })], deps);
		expect(updateInstance).not.toHaveBeenCalled();
		findOutdated.mockResolvedValueOnce([{ installDir: "/g" }]);
		await restoreQueue([job({ kind: "update" })], deps);
		expect(updateInstance).toHaveBeenCalledTimes(1);
	});
});

describe("saving the queue", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("writes once after a burst, and only what changed", async () => {
		let jobs = [job()];
		let listener = () => {};
		const save = vi.fn(async () => {});
		const stop = keepQueueSaved(
			{
				savedJobs: () => jobs,
				subscribe: (next) => {
					listener = next;
					return () => {};
				},
			},
			save,
		);
		listener();
		listener();
		await vi.advanceTimersByTimeAsync(1000);
		expect(save).toHaveBeenCalledTimes(1);
		listener();
		await vi.advanceTimersByTimeAsync(1000);
		expect(save).toHaveBeenCalledTimes(1);
		jobs = [];
		listener();
		await vi.advanceTimersByTimeAsync(1000);
		expect(save).toHaveBeenLastCalledWith([]);
		stop();
	});

	it("takes back what it wrote, and nothing damaged", () => {
		const file = { version: 1, jobs: [job({ kept: ["a"] })] };
		expect(savedQueueSchema.parse(JSON.parse(JSON.stringify(file)))).toEqual(
			file,
		);
		expect(savedQueueSchema.safeParse({ version: 2, jobs: [] }).success).toBe(
			false,
		);
	});
});
