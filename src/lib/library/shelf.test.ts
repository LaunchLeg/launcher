import { describe, expect, it } from "vitest";
import { groupGames } from "#lib/library/groups.js";
import {
	addCollection,
	collectionNamed,
	EMPTY_SHELF,
	favouritesFirst,
	hasGame,
	parseShelf,
	removeCollection,
	renameCollection,
	setFavourite,
	setInCollection,
	shelfGame,
} from "#lib/library/shelf.js";
import type { AppDetails } from "#schema/registry.js";

const app = (id: string, name: string) => ({ id, name }) as AppDetails;
const registry = (id: string, ...apps: AppDetails[]) => ({
	id,
	name: id,
	apps,
});

const both = groupGames([
	registry("one", app("one-half", "Half Life"), app("one-other", "Other")),
	registry("two", app("two-half", "Half-Life")),
]);

describe("favourites", () => {
	it("count a game of several registries once", () => {
		const shelf = setFavourite(EMPTY_SHELF, shelfGame(both, "one-half"), true);
		expect(hasGame(shelf.favourites, shelfGame(both, "two-half"))).toBe(true);
		expect(hasGame(shelf.favourites, shelfGame(both, "one-other"))).toBe(false);
		expect(
			setFavourite(shelf, shelfGame(both, "two-half"), false).favourites,
		).toEqual([]);
	});

	it("are found again in a registry added back, or one that renames", () => {
		const { favourites } = setFavourite(
			EMPTY_SHELF,
			shelfGame(groupGames([registry("one", app("a", "Portal"))]), "a"),
			true,
		);
		const newIds = groupGames([registry("three", app("z", "PORTAL"))]);
		expect(hasGame(favourites, shelfGame(newIds, "z"))).toBe(true);
		const renamed = groupGames([registry("one", app("a", "Portal: Redux"))]);
		expect(hasGame(favourites, shelfGame(renamed, "a"))).toBe(true);
	});

	it("tell apart two games one registry lists under a name", () => {
		const twice = groupGames([
			registry("one", app("a", "Game"), app("b", "Game")),
		]);
		const shelf = setFavourite(EMPTY_SHELF, shelfGame(twice, "b"), true);
		expect(hasGame(shelf.favourites, shelfGame(twice, "a"))).toBe(false);
	});

	it("keep a tool by its id, and come first in their order", () => {
		expect(shelfGame(both, "tool")).toEqual({ key: "id:tool", ids: ["tool"] });
		expect(favouritesFirst([1, 2, 3, 4], (n) => n % 2 === 0)).toEqual([
			2, 4, 1, 3,
		]);
	});
});

describe("collections", () => {
	it("are made, filled, renamed and deleted", () => {
		const game = shelfGame(both, "one-other");
		let shelf = addCollection(EMPTY_SHELF, "c1", " Co-op ");
		expect(collectionNamed(shelf, "CO-OP")?.id).toBe("c1");
		shelf = setInCollection(shelf, "c1", game, true);
		shelf = setInCollection(shelf, "c1", game, true);
		expect(shelf.collections[0].games).toEqual([game]);
		shelf = renameCollection(shelf, "c1", "Together");
		expect(shelf.collections[0].name).toBe("Together");
		expect(removeCollection(shelf, "c1").collections).toEqual([]);
	});

	it("are read back, without what is broken", () => {
		expect(parseShelf(undefined)).toEqual(EMPTY_SHELF);
		expect(
			parseShelf({
				favourites: "x",
				collections: [{ id: "a", name: "A" }, { id: "" }, 3],
			}),
		).toEqual({
			favourites: [],
			collections: [{ id: "a", name: "A", games: [] }],
		});
	});
});
