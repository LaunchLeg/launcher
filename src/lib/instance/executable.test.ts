import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryEntry } from "#schema/library.js";
import { libraryEntrySchema } from "#schema/library.js";
import type { AppDetails, InstanceDetails } from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: vi.fn(() => "windows") }));
vi.mock("@tauri-apps/plugin-fs", () => ({ exists: vi.fn() }));
vi.mock("@tauri-apps/api/path", () => ({
	join: vi.fn(async (...parts: string[]) => parts.join("/")),
}));

const { invoke } = await import("@tauri-apps/api/core");
const { diskLookup, gameNames, relativeExecutable, resolveExecutable } =
	await import("#lib/instance/executable.js");
type ExecutableLookup = import("#lib/instance/executable.js").ExecutableLookup;

const unnamed = { name: "Space Game", mods: [] } as unknown as AppDetails;
const named = {
	...unnamed,
	launch: { executable: { windows: "Game.exe" } },
} as AppDetails;
const instance = {
	version: "1",
	name: "Beta",
	tasks: [],
} as InstanceDetails;
const entryOf = (fields: Partial<LibraryEntry> = {}) =>
	({ os: "windows", installPath: "/g", ...fields }) as LibraryEntry;

/** A folder holding `files`, whose search finds `found` */
const lookupOf = (files: string[], found: string[]): ExecutableLookup => ({
	search: vi.fn(async () => found.map((path) => ({ path, size: 1 }))),
	has: vi.fn(async (_dir: string, file: string) => files.includes(file)),
	// A pattern finds the files the folder holds, as given
	match: vi.fn(async () => files),
});

beforeEach(() => {
	vi.clearAllMocks();
});

describe("resolveExecutable", () => {
	it("takes the registry's file without looking", async () => {
		const lookup = lookupOf([], ["Other.exe"]);
		expect(
			await resolveExecutable(
				"/g",
				named,
				instance,
				entryOf(),
				"windows",
				lookup,
			),
		).toEqual({ file: "Game.exe", searched: false });
		expect(lookup.search).not.toHaveBeenCalled();
	});

	it("takes an instance's file over the app's, and doesn't look for it", async () => {
		const lookup = lookupOf([], ["Other.exe"]);
		const own = {
			...instance,
			launch: { executable: { windows: "Beta.exe" } },
		} as InstanceDetails;
		for (const app of [named, unnamed])
			expect(
				await resolveExecutable("/g", app, own, entryOf(), "windows", lookup),
			).toEqual({ file: "Beta.exe", searched: false });
		expect(lookup.search).not.toHaveBeenCalled();
		// The app's for the systems the instance doesn't name
		expect(
			await resolveExecutable("/g", named, own, entryOf(), "linux", lookup),
		).toEqual({ file: undefined, searched: false });
	});

	it("keeps the remembered file while it is there", async () => {
		const lookup = lookupOf(["bin/Game.exe"], ["Other.exe"]);
		const entry = entryOf({ executable: "bin/Game.exe" });
		expect(
			await resolveExecutable(
				"/g",
				unnamed,
				instance,
				entry,
				"windows",
				lookup,
			),
		).toEqual({ file: "bin/Game.exe", searched: false });
		expect(lookup.search).not.toHaveBeenCalled();
	});

	it("looks again once the remembered file is gone", async () => {
		const lookup = lookupOf(["New.exe"], ["New.exe", "Tool.exe"]);
		const entry = entryOf({ executable: "Old.exe" });
		expect(
			await resolveExecutable(
				"/g",
				unnamed,
				instance,
				entry,
				"windows",
				lookup,
			),
		).toEqual({ file: "New.exe", searched: true });
	});

	it("looks in a folder without an entry", async () => {
		const lookup = lookupOf([], ["Game.exe"]);
		expect(
			await resolveExecutable(
				"/g",
				unnamed,
				instance,
				undefined,
				"windows",
				lookup,
			),
		).toEqual({ file: "Game.exe", searched: true });
	});

	it("finds nothing when the search does", async () => {
		const lookup = lookupOf([], []);
		lookup.search = vi.fn(async () => {
			throw new Error("unreadable");
		});
		vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(
			await resolveExecutable(
				"/g",
				unnamed,
				instance,
				entryOf(),
				"windows",
				lookup,
			),
		).toEqual({ file: undefined, searched: true });
	});

	it("ignores a file remembered for another variant", async () => {
		const lookup = lookupOf(["Game.exe"], ["game.x86_64"]);
		const entry = entryOf({ executable: "Game.exe" });
		expect(
			await resolveExecutable("/g", unnamed, instance, entry, "linux", lookup),
		).toEqual({ file: "game.x86_64", searched: true });
	});
});

describe("diskLookup", () => {
	it("searches a folder once per variant, with the game's names", async () => {
		vi.mocked(invoke).mockResolvedValue([{ path: "Game.exe", size: 5 }]);
		const lookup = diskLookup(unnamed, instance);
		await lookup.search("/g", "windows");
		await lookup.search("/g", "windows");
		await lookup.search("/g", "linux");
		expect(invoke).toHaveBeenCalledTimes(2);
		expect(invoke).toHaveBeenCalledWith("find_executables", {
			dir: "/g",
			os: "windows",
			names: ["Space Game", "Beta"],
		});
		expect(gameNames(unnamed, { version: "1" })).toEqual(["Space Game"]);
	});
});

describe("relativeExecutable", () => {
	it("gives a picked file's path from the folder", () => {
		expect(
			relativeExecutable("C:\\Games\\X", "C:\\Games\\X\\bin\\x.exe", true),
		).toBe("bin/x.exe");
		// Windows paths ignore case
		expect(relativeExecutable("C:/games/x/", "C:\\Games\\X\\x.exe", true)).toBe(
			"x.exe",
		);
		expect(relativeExecutable("/home/u/x", "/home/u/x/game", false)).toBe(
			"game",
		);
	});

	it("refuses a file outside the folder", () => {
		expect(relativeExecutable("/home/u/x", "/home/u/X/game", false)).toBe(
			undefined,
		);
		expect(relativeExecutable("/home/u/x", "/home/u/xy/game", false)).toBe(
			undefined,
		);
		expect(relativeExecutable("/home/u/x", "/home/u/x", false)).toBe(undefined);
	});
});

describe("library entry", () => {
	it("drops a remembered file that leaves the folder", () => {
		const base = {
			appId: "a",
			instanceId: "1",
			appName: "A",
			tasks: [],
			installPath: "/g",
			addedAt: "2026-01-01T00:00:00.000Z",
		};
		expect(
			libraryEntrySchema.parse({ ...base, executable: "bin/Game.exe" })
				.executable,
		).toBe("bin/Game.exe");
		expect(
			libraryEntrySchema.parse({ ...base, executable: "../evil.exe" })
				.executable,
		).toBeUndefined();
	});

	it("finds a tool's file by its pattern, the first by path, and keeps it", async () => {
		const rom = {
			...unnamed,
			launch: { file: "regex:^BASE/.*[.]nsp$" },
		} as AppDetails;
		const lookup = lookupOf(["BASE/b.nsp", "BASE/a.nsp"], []);
		expect(
			await resolveExecutable(
				"/g",
				rom,
				instance,
				entryOf(),
				"windows",
				lookup,
			),
		).toEqual({ file: "BASE/a.nsp", searched: true });
		expect(lookup.search).not.toHaveBeenCalled();
		// Kept while it is there
		expect(
			await resolveExecutable(
				"/g",
				rom,
				instance,
				entryOf({ executable: "BASE/b.nsp" }),
				"windows",
				lookup,
			),
		).toEqual({ file: "BASE/b.nsp", searched: false });
		// A plain path is never looked for
		const named = { ...unnamed, launch: { file: "game.xci" } } as AppDetails;
		expect(
			await resolveExecutable(
				"/g",
				named,
				instance,
				entryOf(),
				"linux",
				lookup,
			),
		).toEqual({ file: "game.xci", searched: false });
	});
});
