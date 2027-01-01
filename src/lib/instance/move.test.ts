import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryEntry } from "#schema/library.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn() }));

const { invoke } = await import("@tauri-apps/api/core");
const { isInside, movedEntry, moveJobs, rebasePath, runMove, samePath } =
	await import("#lib/instance/move.js");

const entry = (over: Partial<LibraryEntry> = {}) =>
	({
		appId: "game",
		instanceId: "1",
		installPath: "/old/game",
		checksums: { a: "b" },
		...over,
	}) as LibraryEntry;

const setup = (entries: LibraryEntry[]) => {
	let current = entries;
	const controller = new AbortController();
	const updateEntry = vi.fn(
		async (
			appId: string,
			instanceId: string,
			patch: (e: LibraryEntry) => Partial<LibraryEntry>,
		) => {
			current = current.map((e) =>
				e.appId === appId && e.instanceId === instanceId
					? { ...e, ...patch(e) }
					: e,
			);
		},
	);
	const move = () =>
		runMove(
			{
				appId: "game",
				instanceId: "1",
				from: "/old/game",
				to: "/new/game",
				executable: "game.exe",
			},
			{
				id: "move",
				signal: controller.signal,
				patchItem: () => {},
				entries: () => current,
				updateEntry,
			},
		);
	return { move, updateEntry, controller, list: () => current };
};

const calls = () =>
	vi
		.mocked(invoke)
		.mock.calls.map(([command, args]) => [
			command,
			(args as { installDir: string }).installDir,
		]);

beforeEach(() => {
	vi.mocked(invoke).mockReset();
});

describe("rebasePath", () => {
	it("moves only paths inside the folder", () => {
		expect(rebasePath("/a/game/pfx", "/a/game", "/b")).toBe("/b/pfx");
		expect(rebasePath("C:\\a\\pfx", "C:\\a\\", "D:\\b")).toBe("D:\\b\\pfx");
		expect(rebasePath("/a/game", "/a/game/", "/b")).toBe("/b");
		expect(rebasePath("/a/game2/pfx", "/a/game", "/b")).toBe("/a/game2/pfx");
		expect(rebasePath("~/pfx", "/a/game", "/b")).toBe("~/pfx");
	});
});

describe("samePath", () => {
	it("looks past the ways one folder is written", () => {
		expect(samePath("\\\\?\\C:\\Games\\A", "c:/games/a/")).toBe(true);
		expect(samePath("C:/Games/A", "C:/Games/AB")).toBe(false);
	});
});

describe("isInside", () => {
	it("knows a folder's own from its neighbours", () => {
		expect(isInside("C:\\Eden\\Games\\a", "c:/eden/games/")).toBe(true);
		expect(isInside("C:/Eden/Games", "C:/Eden/Games")).toBe(false);
		expect(isInside("C:/Eden/Games2/a", "C:/Eden/Games")).toBe(false);
	});
});

describe("moveJobs", () => {
	it("gives each game the folder an install there would have", () => {
		const jobs = moveJobs(
			[],
			[
				entry(),
				// In the same folder: goes along
				entry({ instanceId: "2" }),
				entry({ appId: "b", installPath: "/b" }),
			],
			"D:\\",
		);
		expect(jobs.map(({ from, to }) => [from, to])).toEqual([
			["/old/game", "D:\\game\\1"],
			["/b", "D:\\b\\1"],
		]);
		expect(moveJobs([], [entry()], "/mnt/games/")[0].to).toBe(
			"/mnt/games/game/1",
		);
		// A game a tool opens goes into the tool's games folder all the same
		expect(
			moveJobs([], [entry()], "/mnt/games", ({ appId }) =>
				appId === "game" ? "/s/r.eden/Games" : undefined,
			)[0].to,
		).toBe("/s/r.eden/Games/game/1");
	});
});

describe("movedEntry", () => {
	it("keeps the records, which are about the same files", () => {
		const moved = movedEntry(
			entry({ protonPrefix: "/old/game/pfx" }),
			"/old/game",
			"/new/game",
		);
		expect(moved).toEqual({
			installPath: "/new/game",
			protonPrefix: "/new/game/pfx",
		});
	});

	it("leaves an entry alone whose folder changed meanwhile", () => {
		expect(
			movedEntry(entry({ installPath: "/x" }), "/old/game", "/new/game"),
		).toEqual({});
	});
});

describe("runMove", () => {
	it("deletes the old folder only once the library names the new one", async () => {
		const other = entry({ appId: "other", installPath: "/other" });
		const { move, list } = setup([entry(), entry({ instanceId: "2" }), other]);
		vi.mocked(invoke).mockImplementation(async (command) => {
			if (command === "move_instance") return true;
			expect(list().map((e) => e.installPath)).toEqual([
				"/new/game",
				"/new/game",
				"/other",
			]);
			return true;
		});
		expect(await move()).toEqual({ copied: true });
		expect(calls()).toEqual([
			["move_instance", "/old/game"],
			["uninstall_instance", "/old/game"],
		]);
		expect(vi.mocked(invoke).mock.calls[1][1]).toMatchObject({
			keep: ["/other", "/new/game"],
			appId: "game",
		});
	});

	it("only renames on the same drive", async () => {
		const { move } = setup([entry()]);
		vi.mocked(invoke).mockResolvedValue(false);
		expect(await move()).toEqual({ copied: false });
		expect(calls()).toEqual([["move_instance", "/old/game"]]);
		expect(vi.mocked(invoke).mock.calls[0][1]).toMatchObject({ appId: "game" });
	});

	it("says when the old folder stays", async () => {
		const { move, list } = setup([entry()]);
		vi.mocked(invoke).mockImplementation(async (command) => {
			if (command === "uninstall_instance") throw "errors.x";
			return true;
		});
		expect(await move()).toMatchObject({
			copied: true,
			leftover: { key: "errors.move.leftover", params: { path: "/old/game" } },
		});
		expect(list()[0].installPath).toBe("/new/game");
	});

	it("takes the files back when the library cannot be saved", async () => {
		const { move, updateEntry } = setup([entry()]);
		updateEntry.mockRejectedValueOnce(new Error("disk full"));
		vi.mocked(invoke).mockResolvedValue(false);
		await expect(move()).rejects.toMatchObject({
			key: "errors.library.save_failed",
		});
		expect(calls()).toEqual([
			["move_instance", "/old/game"],
			["move_instance", "/new/game"],
		]);
	});

	it("finishes a move the cancel came too late for", async () => {
		const { move, controller, list } = setup([entry()]);
		vi.mocked(invoke).mockImplementation(async (command) => {
			if (command === "move_instance") controller.abort();
			return false;
		});
		await move();
		expect(list()[0].installPath).toBe("/new/game");
	});
});
