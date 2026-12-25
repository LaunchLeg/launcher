import { describe, expect, it } from "vitest";
import type { LibraryGame } from "#lib/library/catalog.js";
import {
	gameKey,
	gameOf,
	groupGames,
	type OfferFacts,
	preferredOffer,
	registryLabels,
} from "#lib/library/groups.js";
import type { AppDetails } from "#schema/registry.js";

const registry = (id: string, names: Record<string, string>) => ({
	id,
	name: id.toUpperCase(),
	apps: Object.entries(names).map(
		([app, name]) =>
			({ id: `${id}.${app}`, name, instances: [] }) as unknown as AppDetails,
	),
});

const idsOf = (games: ReturnType<typeof groupGames>) =>
	games.map((game) => game.offers.map((offer) => offer.app.id));

describe("gameKey", () => {
	it("ignores case, accents, punctuation and signs", () => {
		for (const [a, b] of [
			["Hela: of Mice & Magic", "Hela of Mice and Magic"],
			["Who's Cheating?", "Whos Cheating?"],
			["Pokémon™ Café", "POKEMON CAFE"],
			["S.O.N.A.R. - Submarine", "S O N A R: Submarine"],
			["Finals Week ✍🏻", "Finals Week"],
		])
			expect(gameKey(a)).toBe(gameKey(b));
	});

	it("keeps different games apart", () => {
		for (const [a, b] of [
			["Portal", "Portal 2"],
			["Nioh", "Nioh+"],
			["HOOD", "Hood Warfare 2"],
			["The Forest", "Forest"],
			["Игра", "Другая"],
		])
			expect(gameKey(a)).not.toBe(gameKey(b));
	});
});

describe("groupGames", () => {
	it("puts the same game of several registries together, in order", () => {
		const games = groupGames([
			registry("a", { x: "Xenon", y: "Yarrow" }),
			registry("b", { z: "Zebra", x: "XENON!" }),
			registry("c", { x: "Xenon" }),
		]);
		expect(idsOf(games)).toEqual([["a.x", "b.x", "c.x"], ["a.y"], ["b.z"]]);
		expect(games[0]).toMatchObject({ id: "a.x", name: "Xenon" });
		expect(games[0].offers[1].registryName).toBe("B");
	});

	it("never groups two apps of one registry", () => {
		const games = groupGames([
			registry("a", { one: "Thief", two: "Thief" }),
			registry("b", { one: "Thief", two: "Thief" }),
		]);
		expect(idsOf(games)).toEqual([["a.one", "b.one"], ["a.two"], ["b.two"]]);
	});

	it("goes by the Steam app id before the name", () => {
		const steam = (id: string, name: string, steamAppId?: number) => ({
			...registry(id, {}),
			apps: [
				{ id: `${id}.x`, name, steamAppId, instances: [] },
			] as unknown as AppDetails[],
		});
		const ids = (...list: ReturnType<typeof steam>[]) =>
			idsOf(groupGames(list));
		expect(ids(steam("a", "Greed", 1), steam("b", "Greed: Gold", 1))).toEqual([
			["a.x", "b.x"],
		]);
		expect(ids(steam("a", "Prey", 1), steam("b", "Prey", 2))).toEqual([
			["a.x"],
			["b.x"],
		]);
		// One without an id goes by its name, and takes on the id of the next
		expect(
			ids(steam("a", "Greed"), steam("b", "GREED", 1), steam("c", "Gold", 1)),
		).toEqual([["a.x", "b.x", "c.x"]]);
	});

	it("takes the Steam app a game runs as, but for Spacewar", () => {
		const runsAs = (id: string, name: string, appId: number, own?: number) => ({
			...registry(id, {}),
			apps: [
				{
					id: `${id}.x`,
					name,
					steamAppId: own,
					launch: { steam: { appId } },
					instances: [],
				},
			] as unknown as AppDetails[],
		});
		const ids = (...list: ReturnType<typeof runsAs>[]) =>
			idsOf(groupGames(list));
		expect(ids(runsAs("a", "Greed", 1), runsAs("b", "Gold", 1))).toEqual([
			["a.x", "b.x"],
		]);
		expect(ids(runsAs("a", "Greed", 480), runsAs("b", "Gold", 480))).toEqual([
			["a.x"],
			["b.x"],
		]);
		expect(ids(runsAs("a", "Greed", 480, 1), runsAs("b", "Gold", 1))).toEqual([
			["a.x", "b.x"],
		]);
	});

	it("leaves names without letters or digits on their own", () => {
		const games = groupGames([
			registry("a", { x: "???" }),
			registry("b", { x: "!!!" }),
		]);
		expect(idsOf(games)).toEqual([["a.x"], ["b.x"]]);
	});

	it("lists an app id two registries use once", () => {
		const twin = registry("a", { x: "Xenon" });
		expect(idsOf(groupGames([twin, { ...twin, id: "b" }]))).toEqual([["a.x"]]);
	});
});

describe("preferredOffer", () => {
	const [{ offers }] = groupGames([
		registry("a", { x: "Xenon" }),
		registry("b", { x: "Xenon" }),
		registry("c", { x: "Xenon" }),
	]);
	const library = (games: Record<string, number | undefined>) =>
		new Map(
			Object.entries(games).map(([id, lastLaunched]) => [
				id,
				{ lastLaunched } as LibraryGame,
			]),
		);
	const pick = (
		facts: Partial<OfferFacts>,
		passes?: (app: AppDetails) => boolean,
	) =>
		preferredOffer(
			offers,
			{
				isPlaying: () => false,
				isInstalled: () => true,
				byApp: new Map(),
				downloads: new Map(),
				playable: new Set(["a.x", "b.x", "c.x"]),
				...facts,
			},
			passes,
		).app.id;

	it("is the first registry's one this machine can run", () => {
		expect(pick({})).toBe("a.x");
		expect(pick({ playable: new Set(["b.x", "c.x"]) })).toBe("b.x");
		expect(pick({ playable: new Set() })).toBe("a.x");
	});

	it("is the one in the library, the last played first", () => {
		expect(pick({ byApp: library({ "c.x": undefined }) })).toBe("c.x");
		expect(pick({ byApp: library({ "b.x": 1, "c.x": 2 }) })).toBe("c.x");
		expect(
			pick({
				byApp: library({ "b.x": undefined, "c.x": undefined }),
				isInstalled: (id) => id === "c.x",
			}),
		).toBe("c.x");
	});

	it("is one that passes the filters, unless another is in the library", () => {
		const passes = (app: AppDetails) => app.id === "b.x";
		expect(pick({}, passes)).toBe("b.x");
		expect(pick({ byApp: library({ "c.x": undefined }) }, passes)).toBe("c.x");
	});

	it("is the one downloading or playing before any other", () => {
		const byApp = library({ "a.x": 5, "b.x": 1, "c.x": undefined });
		const downloads = new Map([["c.x", { queued: false }]]);
		expect(pick({ byApp, downloads })).toBe("c.x");
		expect(pick({ byApp, downloads, isPlaying: (id) => id === "b.x" })).toBe(
			"b.x",
		);
	});
});

describe("finding and naming", () => {
	const games = groupGames([
		registry("a", { x: "Xenon", y: "Yarrow" }),
		registry("b", { x: "Xenon", z: "Zebra" }),
	]);

	it("finds the game of any registry's app", () => {
		expect(gameOf(games, "b.x")?.id).toBe("a.x");
		expect(gameOf(games, "nope")).toBeUndefined();
	});

	it("names registries only where the same game is listed twice", () => {
		expect([...registryLabels(games, ["a.x", "a.y", "b.z"])]).toEqual([]);
		expect([...registryLabels(games, ["a.x", "b.x", "b.z"])]).toEqual([
			["a.x", "A"],
			["b.x", "B"],
		]);
	});
});
