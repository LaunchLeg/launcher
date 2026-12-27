import { describe, expect, it, vi } from "vitest";
import {
	importedGame,
	importedShelf,
	localGame,
	readLauncherData,
	writeLauncherData,
} from "#lib/data/transfer.js";
import type { AppSettings } from "#schema/library.js";

const game: AppSettings = {
	launchArgs: "-secret",
	env: "A=b",
	savesFolder: "C:\\Saves",
	playtime: {
		"1.0": {
			seconds: 100,
			launches: 2,
			lastAt: "2026-12-01T00:00:00.000Z",
			days: { "2026-12-01": 60 },
		},
	},
	userPresets: [{ id: "user:1", name: "Windowed", args: "-windowed" }],
};
const shelf = {
	favourites: [{ key: "a", ids: ["a"] }],
	collections: [{ id: "1", name: "Co-op", games: [{ key: "a", ids: ["a"] }] }],
};
const registry = (url: string) =>
	({ id: url, name: "Mine", url, description: "", apps: [] }) as const;
const text = writeLauncherData({
	settings: { language: "pl" },
	registries: [
		{ ...registry("https://example.com/r.json"), apps: [] },
		{ ...registry("http://example.com/r.json"), apps: [] },
	],
	shelf,
	games: { a: game, empty: { launchArgs: "-x" } },
});

describe("launcher data", () => {
	it("holds what moves, and nothing that acts or names a folder", () => {
		const data = readLauncherData(text);
		expect(data.registries).toEqual([
			{ name: "Mine", url: "https://example.com/r.json" },
		]);
		expect(Object.keys(data.games)).toEqual(["a"]);
		expect(text).not.toMatch(/secret|A=b|Saves/);
		expect(data.shelf).toEqual(shelf);
	});

	it("refuses another file, and ids that lead out of the library", () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		expect(() => readLauncherData("{}")).toThrow();
		expect(() => readLauncherData("no")).toThrow();
		for (const id of ["../evil", "..", "C:evil", "a\\b"])
			expect(() =>
				readLauncherData(
					JSON.stringify({ ...JSON.parse(text), games: { [id]: {} } }),
				),
			).toThrow();
	});

	it("keeps the most of each figure, so importing twice changes nothing", () => {
		const own: AppSettings = {
			backupKeep: 3,
			playtime: {
				"1.0": {
					seconds: 50,
					launches: 9,
					days: { "2026-12-01": 10, "2026-12-02": 40 },
				},
			},
		};
		const data = readLauncherData(text).games.a;
		const once = { ...own, ...importedGame(own, data) };
		expect(once.playtime?.["1.0"]).toEqual({
			seconds: 100,
			launches: 9,
			lastAt: "2026-12-01T00:00:00.000Z",
			days: { "2026-12-01": 60, "2026-12-02": 40 },
		});
		expect(once.backupKeep).toBe(3);
		expect({ ...once, ...importedGame(once, data) }).toEqual(once);
	});

	it("takes the player's names, notes and pictures along", () => {
		const cover = { type: "png" as const, data: btoa("picture") };
		const write = (type: string) =>
			writeLauncherData({
				settings: {},
				registries: [],
				shelf,
				games: { a: { customName: "Mine", note: "Hi", customCover: "c.png" } },
				pictures: { a: { cover: { ...cover, type: type as "png" } } },
			});
		const data = readLauncherData(write("png")).games.a;
		// The file itself is written by who imports it, under a name of its own
		expect(data).toEqual({ customName: "Mine", note: "Hi", cover });
		expect(importedGame({ customName: "Here" }, data)).toMatchObject({
			customName: "Here",
			note: "Hi",
		});
		vi.spyOn(console, "warn").mockImplementationOnce(() => {});
		expect(() => readLauncherData(write("svg"))).toThrow();
	});

	it("adds to collections of the same name", () => {
		const own = {
			favourites: [{ key: "b", ids: ["b"] }],
			collections: [
				{ id: "9", name: "co-op", games: [{ key: "b", ids: ["b"] }] },
			],
		};
		const once = importedShelf(own, shelf);
		expect(once.favourites.map(({ key }) => key)).toEqual(["b", "a"]);
		expect(once.collections).toHaveLength(1);
		expect(once.collections[0].games.map(({ key }) => key)).toEqual(["b", "a"]);
		expect(importedShelf(once, shelf)).toEqual(once);
	});

	it("puts play time under the versions as they are called here", () => {
		const record = (seconds: number) => ({ seconds, launches: 1 });
		expect(
			localGame(
				{
					instances: [{ version: "1.0", renamedFrom: ["2.0"], tasks: [] }],
				},
				{ playtime: { "1.0": record(5), "2.0": record(9), old: record(1) } },
			).playtime,
		).toEqual({ "1.0": record(9), old: record(1) });
	});
});
