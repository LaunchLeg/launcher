import * as z from "zod";
import { type CatalogGame, gameOf } from "#lib/library/groups.js";
import { foldName } from "#lib/library/search.js";

/*
 * What the player sorted the games into: favourites and named collections.
 * A game is kept by the key the registries' apps are grouped by, so that it
 * is one whatever registry has it and is found again when its registry is
 * removed and added back; the app ids keep it when a registry renames it.
 */

const shelfGameSchema = z.object({
	key: z.string(),
	ids: z.array(z.string()),
});

const collectionSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1),
	games: z.array(shelfGameSchema).catch([]),
});

/** As saved; what can't be read is left out rather than losing the rest. */
const shelfSchema = z.object({
	favourites: z.array(shelfGameSchema).catch([]),
	collections: z
		.array(z.unknown())
		.catch([])
		.transform((list) =>
			list.flatMap((item) => collectionSchema.safeParse(item).data ?? []),
		),
});

type ShelfGame = z.infer<typeof shelfGameSchema>;
type Collection = z.infer<typeof collectionSchema>;
type Shelf = z.infer<typeof shelfSchema>;

const EMPTY_SHELF: Shelf = { favourites: [], collections: [] };

const parseShelf = (saved: unknown): Shelf =>
	shelfSchema.safeParse(saved).data ?? EMPTY_SHELF;

/** The game an app stands for. A tool, or an app nothing lists, is its own. */
const shelfGame = (catalog: CatalogGame[], appId: string): ShelfGame => {
	const game = gameOf(catalog, appId);
	return game
		? {
				key: game.key,
				ids: [
					...new Set(
						// Under an earlier id too, when a registry gave it another
						game.offers.flatMap(({ app }) => [
							app.id,
							...(app.renamedFrom ?? []),
						]),
					),
				],
			}
		: { key: `id:${appId}`, ids: [appId] };
};

const isSame = (a: ShelfGame, b: ShelfGame) =>
	a.key === b.key || a.ids.some((id) => b.ids.includes(id));

const hasGame = (list: ShelfGame[], game: ShelfGame) =>
	list.some((kept) => isSame(kept, game));

/** The list with the game in it, or without it. */
const withGame = (list: ShelfGame[], game: ShelfGame, on: boolean) => {
	const others = list.filter((kept) => !isSame(kept, game));
	return on ? [...others, game] : others;
};

const setFavourite = (shelf: Shelf, game: ShelfGame, on: boolean): Shelf => ({
	...shelf,
	favourites: withGame(shelf.favourites, game, on),
});

const setInCollection = (
	shelf: Shelf,
	id: string,
	game: ShelfGame,
	on: boolean,
): Shelf => ({
	...shelf,
	collections: shelf.collections.map((collection) =>
		collection.id === id
			? { ...collection, games: withGame(collection.games, game, on) }
			: collection,
	),
});

/** The collection of that name, whatever its case and accents. */
const collectionNamed = (shelf: Shelf, name: string) =>
	shelf.collections.find(
		(collection) => foldName(collection.name) === foldName(name.trim()),
	);

const addCollection = (
	shelf: Shelf,
	id: string,
	name: string,
	games: ShelfGame[] = [],
): Shelf => ({
	...shelf,
	collections: [...shelf.collections, { id, name: name.trim(), games }],
});

const renameCollection = (shelf: Shelf, id: string, name: string): Shelf => ({
	...shelf,
	collections: shelf.collections.map((collection) =>
		collection.id === id ? { ...collection, name: name.trim() } : collection,
	),
});

const removeCollection = (shelf: Shelf, id: string): Shelf => ({
	...shelf,
	collections: shelf.collections.filter((collection) => collection.id !== id),
});

/** The items with the favourites before the others, each in their order. */
const favouritesFirst = <T>(items: T[], isFavourite: (item: T) => boolean) => [
	...items.filter(isFavourite),
	...items.filter((item) => !isFavourite(item)),
];

export type { Collection, Shelf, ShelfGame };
export {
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
};
