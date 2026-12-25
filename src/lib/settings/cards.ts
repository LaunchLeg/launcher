import { load } from "@tauri-apps/plugin-store";
import { useSyncExternalStore } from "react";
import { LauncherError } from "#lib/core/errors.js";
import { type CardLayout, parseCards } from "#lib/instance/cards.js";

/* The arrangement of the cards on the games' pages, in the preferences. */

const store = await load("preferences.json");

let cards = parseCards(await store.get("instanceCards").catch(() => undefined));
const listeners = new Set<() => void>();
// Changes are saved one after the other
let saving: Promise<void> = Promise.resolve();

const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

/** The cards, updated as they change. */
const useCardLayout = () => useSyncExternalStore(subscribe, () => cards);

/** Shows a change at once and saves it. */
const updateCards = (
	change: (cards: CardLayout[]) => CardLayout[],
): Promise<void> => {
	cards = change(cards);
	for (const listener of listeners) listener();
	const saved = saving.then(async () => {
		try {
			await store.set("instanceCards", cards);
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

export { updateCards, useCardLayout };
