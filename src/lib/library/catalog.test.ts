import { describe, expect, it } from "vitest";
import {
	countTags,
	filterCatalog,
	gameDownloads,
	groupByLetter,
	indexLetter,
	indexLetters,
	libraryGames,
	openingApp,
	queuePercent,
	sortCatalog,
	sortLibrary,
} from "#lib/library/catalog.js";
import { groupGames } from "#lib/library/groups.js";
import { type DownloadItem, DownloadStatus } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails } from "#schema/registry.js";

const app = (id: string, name: string, extra: Partial<AppDetails> = {}) =>
	({
		id,
		name,
		instances: [
			{ version: "1.0", downloads: [] },
			{ version: "2.0", tasks: [] },
		],
		...extra,
	}) as unknown as AppDetails;

const entry = (
	appId: string,
	instanceId: string,
	extra: Partial<LibraryEntry> = {},
) =>
	({
		appId,
		instanceId,
		appName: appId,
		downloads: [],
		installPath: `/games/${appId}/${instanceId}`,
		addedAt: "2026-01-01T00:00:00.000Z",
		...extra,
	}) as LibraryEntry;

const item = (
	instanceId: string,
	installDir: string,
	status: DownloadStatus,
	done: number,
	total: number,
) =>
	({
		id: `${installDir}:${done}`,
		instanceId,
		installDir,
		status,
		total: { size: total, files: 1 },
		progress: { size: done, files: 0, fetched: done },
		workingFile: "",
	}) as DownloadItem;

describe("names", () => {
	it("files names under a letter, ignoring a leading The and accents", () => {
		expect(indexLetter("The Iron Hive")).toBe("I");
		expect(indexLetter("Ödland")).toBe("O");
		expect(indexLetter("99 Rooms")).toBe("#");
		expect(indexLetter("[Chilla's Art] Aka Manto")).toBe("C");
		expect(indexLetter("(the) Gnorp Apologue")).toBe("G");
		expect(indexLetter("#DRIVE Rally")).toBe("D");
		expect(indexLetter("???")).toBe("#");
		expect(indexLetter("éclair")).toBe("E");
		expect(indexLetter("Łódź")).toBe("L");
		expect(indexLetter("Ведьмак")).toBe("В");
	});

	it("adds the letters of another alphabet after Z, once used", () => {
		expect(indexLetters(["B", "#"])).toHaveLength(27);
		expect(indexLetters(["Я", "B", "А"]).slice(-3)).toEqual(["Z", "А", "Я"]);
		expect(
			groupByLetter(["Ведьмак", "Zeta", "Арена"], (n) => n).map(
				({ letter }) => letter,
			),
		).toEqual(["Z", "А", "В"]);
	});

	it("groups by letter with # first and names sorted", () => {
		const groups = groupByLetter(
			["Beta", "The Alpha", "3 Doors", "Apple", "Bacon"],
			(n) => n,
		);
		expect(groups).toEqual([
			{ letter: "#", items: ["3 Doors"] },
			{ letter: "A", items: ["The Alpha", "Apple"] },
			{ letter: "B", items: ["Bacon", "Beta"] },
		]);
	});
});

describe("libraryGames", () => {
	const apps = [app("a", "Alpha"), app("b", "Beta"), app("c", "Gamma")];

	it("makes one game per app and opens the instance played last", () => {
		const games = libraryGames(apps, [
			entry("a", "1.0", { lastLaunchedAt: "2026-03-01T00:00:00.000Z" }),
			entry("a", "2.0", {
				lastLaunchedAt: "2026-02-01T00:00:00.000Z",
				addedAt: "2025-12-01T00:00:00.000Z",
			}),
			entry("b", "2.0"),
		]);
		expect(games.map((g) => [g.app.id, g.instanceId])).toEqual([
			["a", "1.0"],
			["b", "2.0"],
		]);
		expect(
			libraryGames(apps, [
				entry("a", "1.0", { lastLaunchedAt: "2026-01-01T00:00:00.000Z" }),
				entry("a", "2.0", { lastLaunchedAt: "2026-03-01T00:00:00.000Z" }),
			])[0].instanceId,
		).toBe("2.0");
		expect(games[0].lastLaunched).toBe(Date.parse("2026-03-01T00:00:00.000Z"));
		expect(games[0].addedAt).toBe(Date.parse("2025-12-01T00:00:00.000Z"));
		expect(games[1].lastLaunched).toBeUndefined();
	});

	it("sorts by the time played, over all versions", () => {
		const games = libraryGames(
			apps,
			[entry("a", "1.0"), entry("b", "1.0"), entry("c", "1.0")],
			{
				b: { played: { seconds: 60, launches: 1 } },
				c: {
					playtime: {
						"1.0": { seconds: 3600, launches: 1 },
						"2.0": { seconds: 3600, launches: 1 },
					},
				},
			},
		);
		expect(sortLibrary(games, "time").map((g) => g.app.id)).toEqual([
			"c",
			"b",
			"a",
		]);
	});

	it("opens an installed instance before an unfinished one", () => {
		const entries = [
			entry("a", "1.0", {
				status: "incomplete",
				lastLaunchedAt: "2026-03-01T00:00:00.000Z",
			}),
			entry("a", "2.0", { status: "installed" }),
		];
		expect(libraryGames(apps, entries)[0].instanceId).toBe("2.0");
		// One whose files are gone from the disk is as good as unfinished
		expect(
			libraryGames(
				apps,
				[
					entry("a", "1.0", { lastLaunchedAt: "2026-03-01T00:00:00.000Z" }),
					entry("a", "2.0"),
				],
				{},
				({ instanceId }) => instanceId === "2.0",
			)[0].instanceId,
		).toBe("2.0");
	});

	it("opens the first listed of those never played, whatever was added first", () => {
		const games = libraryGames(apps, [
			entry("a", "2.0", { addedAt: "2026-01-01T00:00:00.000Z" }),
			entry("a", "1.0", { addedAt: "2026-02-01T00:00:00.000Z" }),
		]);
		expect(games[0].instanceId).toBe("1.0");
		const hidden = [
			app("a", "Alpha", {
				instances: [
					{ version: "1.0", tasks: [], hidden: true },
					{ version: "2.0", tasks: [] },
				] as AppDetails["instances"],
			}),
		];
		expect(
			libraryGames(hidden, [entry("a", "1.0"), entry("a", "2.0")])[0]
				.instanceId,
		).toBe("2.0");
	});

	it("leaves out hidden entries and instances the app no longer offers", () => {
		const games = libraryGames(apps, [
			entry("a", "1.0", { hidden: true }),
			entry("b", "9.9"),
			entry("gone", "1.0"),
		]);
		expect(games).toEqual([]);
	});

	it("sorts by last played, name or when added", () => {
		const games = libraryGames(apps, [
			entry("a", "1.0", { addedAt: "2026-01-03T00:00:00.000Z" }),
			entry("b", "1.0", {
				lastLaunchedAt: "2026-02-01T00:00:00.000Z",
				addedAt: "2026-01-01T00:00:00.000Z",
			}),
			entry("c", "1.0", { addedAt: "2026-01-02T00:00:00.000Z" }),
		]);
		const ids = (sort: "played" | "name" | "added") =>
			sortLibrary(games, sort).map((g) => g.app.id);
		expect(ids("played")).toEqual(["b", "a", "c"]);
		expect(ids("name")).toEqual(["a", "b", "c"]);
		expect(ids("added")).toEqual(["a", "c", "b"]);
	});

	it("sorts by the space on disk, over all versions", () => {
		const games = libraryGames(apps, [
			entry("a", "1.0", { installPath: "C:\\a" }),
			entry("b", "1.0", { installPath: "C:\\b1" }),
			entry("b", "2.0", { installPath: "C:\\b2" }),
			entry("c", "1.0", { installPath: "C:\\c" }),
		]);
		const sizes = new Map([
			["C:\\a", 5],
			["C:\\b1", 4],
			["C:\\b2", 3],
		]);
		// One that isn't measured comes last
		expect(sortLibrary(games, "size", sizes).map((g) => g.app.id)).toEqual([
			"b",
			"a",
			"c",
		]);
	});
});

describe("openingApp", () => {
	const a = app("a", "Alpha");
	const b = app("b", "Beta");
	const c = app("c", "Gamma");

	it("opens the registry's first game with an empty library", () => {
		expect(openingApp([a, b], [])?.id).toBe("a");
		expect(openingApp([], [])).toBeUndefined();
	});

	it("opens the library's first game when none was played", () => {
		const games = libraryGames(
			[a, b, c],
			[entry("c", "1.0"), entry("b", "1.0")],
		);
		expect(openingApp([a, b, c], games)?.id).toBe("b");
	});

	it("opens the game played last", () => {
		const games = libraryGames(
			[a, b, c],
			[
				entry("b", "1.0", { lastLaunchedAt: "2026-02-01T00:00:00.000Z" }),
				entry("c", "2.0", { lastLaunchedAt: "2026-03-01T00:00:00.000Z" }),
			],
		);
		expect(openingApp([a, b, c], games)?.id).toBe("c");
	});
});

describe("downloads", () => {
	const entries = [entry("a", "1.0"), entry("b", "1.0")];

	it("adds up a game's items, matched by instance and folder", () => {
		const items = [
			item("1.0", "/games/a/1.0", DownloadStatus.Downloading, 30, 100),
			item("1.0", "/games/a/1.0", DownloadStatus.Queued, 0, 100),
			item("1.0", "/games/b/1.0", DownloadStatus.Queued, 0, 0),
			item("1.0", "/elsewhere", DownloadStatus.Downloading, 1, 2),
			item("1.0", "/games/b/1.0", DownloadStatus.Done, 5, 5),
		];
		const downloads = gameDownloads(items, entries);
		expect(downloads.get("a")).toEqual({ percent: 15, queued: false });
		expect(downloads.get("b")).toEqual({ percent: undefined, queued: true });
		expect(downloads.size).toBe(2);
		expect(queuePercent(items)).toBe(15);
		expect(queuePercent([])).toBeUndefined();
	});

	it("tells what runs between downloads, and how far it is", () => {
		const unpacking = {
			...item("1.0", "/games/a/1.0", DownloadStatus.Patching, 100, 100),
			work: { phase: "unpacking", done: 1, total: 3 },
		} as DownloadItem;
		expect(gameDownloads([unpacking], entries).get("a")).toEqual({
			percent: 33,
			phase: "unpacking",
			queued: false,
		});
	});

	it("leaves out patches run on a game that is installed", () => {
		const patch = {
			...item("1.0", "/games/a/1.0", DownloadStatus.Patching, 0, 0),
			patch: { id: "p" },
		} as DownloadItem;
		const moving = {
			...item("1.0", "/games/a/1.0", DownloadStatus.Downloading, 10, 100),
			moveTo: "/elsewhere",
		};
		expect(gameDownloads([moving], entries).get("a")).toMatchObject({
			percent: 10,
			moving: true,
		});
		expect(gameDownloads([patch], entries).size).toBe(1);
		expect(
			gameDownloads([patch], [entry("a", "1.0", { status: "installed" })]).size,
		).toBe(0);
	});
});

describe("catalogue", () => {
	const mods = [{ id: "m" }] as AppDetails["mods"];
	const games = groupGames([
		{
			id: "one",
			name: "One",
			apps: [
				app("z", "Zebra"),
				app("i", "The Iron Hive", { mods }),
				app("h", "Hollow Iron"),
			],
		},
	]);
	const facts = {
		inLibrary: new Set(["z"]),
		playable: new Set(["z", "i"]),
		fresh: { h: [] },
	};
	const none = {
		query: "",
		hideLibrary: false,
		mods: false,
		playable: false,
		tags: [] as string[],
		tagMatch: "all" as const,
		platform: "",
		fresh: false,
	};

	it("filters by search, library, mods and system", () => {
		const ids = (filter: Partial<typeof none>) =>
			filterCatalog(games, { ...none, ...filter }, facts).map((a) => a.id);
		expect(ids({ query: "iron" })).toEqual(["i", "h"]);
		expect(ids({ hideLibrary: true })).toEqual(["i", "h"]);
		expect(ids({ mods: true })).toEqual(["i"]);
		expect(ids({ playable: true })).toEqual(["z", "i"]);
		expect(ids({ fresh: true })).toEqual(["h"]);
	});

	it("keeps registry order, or sorts by name with prefix matches first", () => {
		expect(sortCatalog(games, "registry", "").map((a) => a.id)).toEqual([
			"z",
			"i",
			"h",
		]);
		expect(sortCatalog(games, "name", "").map((a) => a.id)).toEqual([
			"h",
			"i",
			"z",
		]);
		expect(sortCatalog(games, "registry", "iron").map((a) => a.id)).toEqual([
			"i",
			"h",
			"z",
		]);
	});

	it("lists the newest first by release date, those without one last", () => {
		const games = groupGames([
			{
				id: "r",
				name: "R",
				apps: [
					app("n", "Nameless"),
					app("o", "Old", { releasedAt: "2001-02-03" }),
					app("b", "Brand new", { releasedAt: "2026-02-03" }),
				],
			},
		]);
		expect(sortCatalog(games, "released", "").map((g) => g.id)).toEqual([
			"b",
			"o",
			"n",
		]);
	});

	it("finds a game by a tag as it is shown, after those found by name", () => {
		const tagged = groupGames([
			{
				id: "r",
				name: "R",
				apps: [
					app("a", "Arena", { tags: ["coop"] }),
					app("k", "Kooperatywa"),
					app("o", "Old Koopa"),
				],
			},
		]);
		const found = filterCatalog(
			tagged,
			{ ...none, query: "koop" },
			facts,
			(tag) => (tag === "coop" ? "Kooperacja" : tag),
		);
		expect(sortCatalog(found, "name", "koop").map((g) => g.id)).toEqual([
			"k",
			"o",
			"a",
		]);
	});

	it("filters a game of two registries by what either offers", () => {
		const shared = groupGames([
			{ id: "one", name: "One", apps: [app("a", "Who's There")] },
			{ id: "two", name: "Two", apps: [app("b", "Whos There", { mods })] },
		]);
		const found = (
			filter: Partial<typeof none>,
			inLibrary: string[] = [],
			playable = ["a", "b"],
		) =>
			filterCatalog(
				shared,
				{ ...none, ...filter },
				{
					inLibrary: new Set(inLibrary),
					playable: new Set(playable),
					fresh: {},
				},
			).length === 1;
		expect(found({ query: "who's" })).toBe(true);
		expect(found({ query: "whos" })).toBe(true);
		expect(found({ hideLibrary: true })).toBe(true);
		expect(found({ hideLibrary: true }, ["b"])).toBe(false);
		expect(found({ mods: true, playable: true })).toBe(true);
		// One has the mods and the other runs here: neither does both
		expect(found({ mods: true, playable: true }, [], ["a"])).toBe(false);
	});

	it("filters by platform, and keeps one title on two platforms apart", () => {
		const both = groupGames([
			{
				id: "one",
				name: "One",
				apps: [app("s", "Racer", { platform: "switch" }), app("p", "Solo")],
			},
			{
				id: "two",
				name: "Two",
				apps: [
					app("t", "Racer", { platform: "Switch" }),
					app("q", "Racer", { platform: "ps2" }),
				],
			},
		]);
		expect(both.map((game) => game.offers.length)).toEqual([2, 1, 1]);
		const ids = (platform: string) =>
			filterCatalog(both, { ...none, platform }, facts).map((game) => game.id);
		expect(ids("pc")).toEqual(["p"]);
		expect(ids("SWITCH")).toEqual(["s"]);
		expect(ids("ps2")).toEqual(["q"]);
		expect(ids("")).toEqual(["s", "p", "q"]);
	});

	it("filters by a known or own tag of any registry, whatever its case", () => {
		const tagged = groupGames([
			{
				id: "one",
				name: "One",
				apps: [
					app("a", "Arena", { tags: ["online", "Deathmatch"] }),
					app("s", "Solo", { tags: ["singleplayer"] }),
				],
			},
			{ id: "two", name: "Two", apps: [app("b", "Arena", { tags: ["coop"] })] },
		]);
		const ids = (tags: string[], tagMatch: "all" | "any" = "all") =>
			filterCatalog(tagged, { ...none, tags, tagMatch }, facts).map(
				(game) => game.id,
			);
		expect(ids([])).toEqual(["a", "s"]);
		expect(ids(["ONLINE"])).toEqual(["a"]);
		expect(ids(["deathmatch"])).toEqual(["a"]);
		expect(ids(["coop"])).toEqual(["a"]);
		expect(ids(["vr"])).toEqual([]);
		// Several: every one of them, or any of them
		expect(ids(["online", "coop"])).toEqual(["a"]);
		expect(ids(["online", "singleplayer"])).toEqual([]);
		expect(ids(["online", "singleplayer"], "any")).toEqual(["a", "s"]);
		expect(ids(["vr", "singleplayer"], "any")).toEqual(["s"]);
	});

	it("counts each tag once per game, over all its registries", () => {
		const tagged = groupGames([
			{
				id: "one",
				name: "One",
				apps: [
					app("a", "Arena", { tags: ["online", "Coop"] }),
					app("s", "Solo", { tags: ["singleplayer"] }),
				],
			},
			{ id: "two", name: "Two", apps: [app("b", "Arena", { tags: ["coop"] })] },
		]);
		expect(Object.fromEntries(countTags(tagged))).toEqual({
			online: 1,
			coop: 1,
			singleplayer: 1,
		});
	});
});
