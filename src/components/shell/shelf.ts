import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import BRAND from "#lib/core/brand.js";
import { useErrors } from "#lib/core/hooks.js";
import { compareNames } from "#lib/library/catalog.js";
import {
	addCollection,
	hasGame,
	removeCollection,
	renameCollection,
	type Shelf,
	setFavourite,
	setInCollection,
	shelfGame,
} from "#lib/library/shelf.js";
import { updateShelf, useShelfState } from "#lib/settings/shelf.js";

/** The favourites and collections, by app id, and what changes them. */
const useShelf = () => {
	const shelf = useShelfState();
	const { catalog } = useRegistry();
	const { entries } = useLibrary();
	const { showError } = useErrors();

	const update = (change: (shelf: Shelf) => Shelf) => {
		updateShelf(change).catch(showError);
	};
	const isFavourite = (appId: string) =>
		shelf.favourites.length > 0 &&
		hasGame(shelf.favourites, shelfGame(catalog, appId));

	return {
		collections: [...shelf.collections].sort((a, b) =>
			compareNames(a.name, b.name),
		),
		isFavourite,
		/**
		 * Whether the game can be sorted: it is in the library, or listed all
		 * the time in a launcher without one.
		 */
		canSort: (appId: string) =>
			BRAND.layout !== "library" ||
			isFavourite(appId) ||
			entries.some((entry) => entry.appId === appId && !entry.hidden),
		toggleFavourite: (appId: string) =>
			update((now) => {
				const game = shelfGame(catalog, appId);
				return setFavourite(now, game, !hasGame(now.favourites, game));
			}),
		isIn: (collectionId: string, appId: string) =>
			hasGame(
				shelf.collections.find(({ id }) => id === collectionId)?.games ?? [],
				shelfGame(catalog, appId),
			),
		setIn: (collectionId: string, appId: string, on: boolean) =>
			update((now) =>
				setInCollection(now, collectionId, shelfGame(catalog, appId), on),
			),
		/** Makes a collection, with a game in it when one is given. */
		create: (name: string, appId?: string) => {
			const id = crypto.randomUUID();
			update((now) =>
				addCollection(
					now,
					id,
					name,
					appId ? [shelfGame(catalog, appId)] : undefined,
				),
			);
			return id;
		},
		rename: (id: string, name: string) =>
			update((now) => renameCollection(now, id, name)),
		remove: (id: string) => update((now) => removeCollection(now, id)),
	};
};

export default useShelf;
