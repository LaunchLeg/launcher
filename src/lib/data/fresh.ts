import { appConfigDir, join } from "@tauri-apps/api/path";
import { useSyncExternalStore } from "react";
import { z } from "zod";
import { readLibraryFile, writeLibraryFile } from "#lib/data/library.js";
import {
	compareListed,
	type Fresh,
	NOTHING_FRESH,
	withSeen,
} from "#lib/library/fresh.js";
import type { RegistryDetails } from "#schema/registry.js";

/* What the registries list that the player hasn't looked at: new-games.json */

const savedSchema = z.object({
	known: z.record(z.string(), z.record(z.string(), z.array(z.string()))),
	fresh: z.record(z.string(), z.array(z.string())),
});

const filePath = async () => join(await appConfigDir(), "new-games.json");

let state: Fresh = NOTHING_FRESH;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

// Read once, before anything is compared or written
let loaded: Promise<void> | undefined;
const load = () => {
	loaded ??= filePath()
		.then((path) => readLibraryFile(path, savedSchema))
		.then((saved) => {
			state = saved ?? NOTHING_FRESH;
		});
	return loaded;
};

// One change at a time
let changing: Promise<void> = Promise.resolve();
const change = (next: (state: Fresh) => Fresh) => {
	changing = changing
		.then(load)
		.then(async () => {
			const changed = next(state);
			if (changed === state) return;
			state = changed;
			for (const listener of listeners) listener();
			await writeLibraryFile(await filePath(), state);
		})
		.catch((err) => console.warn("Keeping what is new failed:", err));
	return changing;
};

const noteListed = (registries: readonly RegistryDetails[]) =>
	change((now) => compareListed(now, registries));

/** The game was looked at; without an id, all of them were. */
const markSeen = (appId?: string) =>
	change((now) =>
		(
			appId === undefined
				? Object.keys(now.fresh).length
				: Object.hasOwn(now.fresh, appId)
		)
			? withSeen(now, appId)
			: now,
	);

/** By app: its new versions, or none for a game that is new itself. */
const useFresh = (): Fresh["fresh"] =>
	useSyncExternalStore(subscribe, () => state.fresh);

export { markSeen, noteListed, useFresh };
