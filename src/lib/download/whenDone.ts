import { useSyncExternalStore } from "react";
import type { PowerAction } from "#lib/system/power.js";

/*
 * What to do once everything has downloaded: picked on the Downloads page,
 * done by components/download/unattended. For once, so it is not saved: a
 * computer never turns off because of what was picked days ago.
 */

type WhenDone = PowerAction | "none";

interface State {
	action: WhenDone;
	// The queue ended well, and what was picked is due
	due: boolean;
}

let state: State = { action: "none", due: false };
const listeners = new Set<() => void>();

const change = (next: State) => {
	state = next;
	for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => listeners.delete(listener);
};

/** Picks what happens once everything listed now is over. */
const setWhenDone = (action: WhenDone) => change({ action, due: false });

/** The queue is empty, see QueueServices.onFinished. */
const queueFinished = (well: boolean) => {
	if (state.action === "none") return;
	change(well ? { ...state, due: true } : { action: "none", due: false });
};

/** Something was queued since: what was picked waits for that too. */
const notDueYet = () => {
	if (state.due) change({ ...state, due: false });
};

const useWhenDone = (): State => useSyncExternalStore(subscribe, () => state);

export type { WhenDone };
export { notDueYet, queueFinished, setWhenDone, useWhenDone };
