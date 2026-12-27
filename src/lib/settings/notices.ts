import { load } from "@tauri-apps/plugin-store";
import { useSyncExternalStore } from "react";

/*
 * The registries' announcements the player dismissed, by noticeKey (see
 * lib/library/notices), in the preferences.
 */

// Announcements come and go: the oldest are long gone by then
const MOST = 200;

const store = await load("preferences.json");
const read = (value: unknown): readonly string[] =>
	Array.isArray(value) ? value.filter((key) => typeof key === "string") : [];

let dismissed = read(await store.get("dismissedNotices").catch(() => []));
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

const useDismissedNotices = (): readonly string[] =>
	useSyncExternalStore(subscribe, () => dismissed);

const dismissNotice = async (key: string): Promise<void> => {
	dismissed = [...dismissed.filter((other) => other !== key), key].slice(-MOST);
	for (const listener of listeners) listener();
	await store.set("dismissedNotices", dismissed);
	await store.save();
};

export { dismissNotice, useDismissedNotices };
