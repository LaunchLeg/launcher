import { describe, expect, it } from "vitest";
import { gameChanges, settingChanges } from "#lib/cloud/apply.js";
import { mergeData } from "#lib/cloud/merge.js";
import type { LauncherData } from "#schema/launcherData.js";

const data = (part: Partial<LauncherData> = {}): LauncherData => ({
	format: "launcher-data",
	version: 1,
	settings: {},
	registries: [],
	shelf: { favourites: [], collections: [] },
	games: {},
	...part,
});
const registry = (name: string) => ({
	name,
	url: `https://example.com/${name}.json`,
});
const game = (key: string) => ({ key, ids: [key] });
const shelf = (
	favourites: string[],
	collections: [id: string, name: string, games: string[]][] = [],
) => ({
	favourites: favourites.map(game),
	collections: collections.map(([id, name, games]) => ({
		id,
		name,
		games: games.map(game),
	})),
});
const played = (
	seconds: number,
	launches = 1,
	days?: Record<string, number>,
) => ({
	playtime: { "1.0": { seconds, launches, ...(days && { days }) } },
});

describe("settings", () => {
	it("takes what changed there, and keeps what changed here", () => {
		const { settings } = mergeData(
			data({ settings: { a: 1, b: 1, c: 1, d: 1 } }),
			data({ settings: { a: 1, b: 2, d: 1 } }),
			data({ settings: { a: 3, b: 3, c: 1, e: true } }),
		);
		expect(settings).toEqual({ a: 3, b: 2, e: true });
		expect(settingChanges({ a: 1, d: 1 }, settings)).toEqual({
			a: 3,
			b: 2,
			d: undefined,
			e: true,
		});
	});
});

describe("registries and the shelf", () => {
	it("keeps the additions and removals of both", () => {
		const names = (merged: LauncherData) =>
			merged.registries.map(({ name }) => name);
		const base = data({ registries: ["a", "b", "c"].map(registry) });
		const own = data({ registries: ["a", "c", "own"].map(registry) });
		const remote = data({ registries: ["a", "b", "far"].map(registry) });
		expect(names(mergeData(base, own, remote))).toEqual(["a", "far", "own"]);
		// Never synced: nothing is known to have been removed
		expect(names(mergeData(undefined, own, remote))).toEqual([
			"a",
			"b",
			"far",
			"c",
			"own",
		]);
	});

	it("settles on one order", () => {
		const one = data({ shelf: shelf(["x", "y"]) });
		const other = data({ shelf: shelf(["y", "x"]) });
		expect(mergeData(undefined, one, other)).toEqual(other);
	});

	it("merges collections by id, or by name the first time", () => {
		const first = mergeData(
			undefined,
			data({ shelf: shelf(["x"], [["1", "Co-op", ["x"]]]) }),
			data({ shelf: shelf(["y"], [["2", "co-op", ["y"]]]) }),
		);
		expect(first.shelf).toEqual(
			shelf(["y", "x"], [["2", "Co-op", ["y", "x"]]]),
		);
		const then = mergeData(
			first,
			data({ shelf: shelf(["x"], [["2", "Together", ["x", "y"]]]) }),
			data({
				shelf: shelf(
					["x", "y", "z"],
					[
						["2", "Co-op", ["y", "z"]],
						["3", "Later", []],
					],
				),
			}),
		);
		expect(then.shelf).toEqual(
			shelf(
				["x", "z"],
				[
					["2", "Together", ["y", "z"]],
					["3", "Later", []],
				],
			),
		);
	});
});

describe("play time", () => {
	const at = (
		seconds: number,
		launches?: number,
		days?: Record<string, number>,
	) => data({ games: { a: played(seconds, launches, days) } });

	it("adds what was played on both since", () => {
		const merged = mergeData(
			at(100, 2, { "2026-12-01": 100 }),
			at(150, 3, { "2026-12-01": 100, "2026-12-02": 50 }),
			at(130, 4, { "2026-12-01": 100, "2026-12-02": 30 }),
		);
		expect(merged.games.a).toEqual(
			played(180, 5, { "2026-12-01": 100, "2026-12-02": 80 }),
		);
		// A game first played on both since
		expect(mergeData(data(), at(10), at(5)).games.a).toEqual({
			playtime: { "1.0": { seconds: 15, launches: 2 } },
		});
	});

	it("counts nothing twice without a common start, or when repeated", () => {
		const own = at(150, 3);
		const remote = at(130, 4);
		const merged = mergeData(undefined, own, remote);
		expect(merged.games.a?.playtime?.["1.0"]).toMatchObject({
			seconds: 150,
			launches: 4,
		});
		expect(mergeData(merged, merged, merged)).toEqual(merged);
		expect(mergeData(remote, merged, remote).games).toEqual(merged.games);
	});

	it("keeps what was played while it was merged", () => {
		expect(
			gameChanges(
				{ ...played(160), launchArgs: "-x", note: "mine" },
				{ ...played(150), note: "mine" },
				{ ...played(200, 2), customName: "New" },
			),
		).toEqual({
			playtime: { "1.0": { seconds: 210, launches: 2 } },
			customName: "New",
			note: undefined,
		});
		expect(gameChanges(played(150), played(150), played(150))).toEqual({});
	});
});
