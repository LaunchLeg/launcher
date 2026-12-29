import { load } from "@tauri-apps/plugin-store";
import { useSyncExternalStore } from "react";
import { LauncherError } from "#lib/core/errors.js";
import { parseShelf, type Shelf } from "#lib/library/shelf.js";

/*
 * The favourites and collections, kept in the preferences so that they are
 * there whatever happens to a registry or to the games' own files.
 */

const store = await load("preferences.json");

let shelf = parseShelf(await store.get("shelf").catch(() => undefined));
const listeners = new Set<() => void>();
// Changes are saved one after the other
let saving: Promise<void> = Promise.resolve();

const publish = (next: Shelf) => {
	shelf = next;
	for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

/** The favourites and collections, updated as they change. */
const useShelfState = () => useSyncExternalStore(subscribe, () => shelf);

const getShelf = () => shelf;

/** Shows a change at once and saves it. */
const updateShelf = (change: (shelf: Shelf) => Shelf): Promise<void> => {
	publish(change(shelf));
	const saved = saving.then(async () => {
		try {
			await store.set("shelf", shelf);
			await store.save();
		} catch {
			throw new LauncherError(
				"errors.preferences.update",
				"Failed to update user preferences.",
			);
		}
	});
	saving = saved.catch(() => {});
	return saved;
};

export { getShelf, updateShelf, useShelfState };
