import { readTextFile, stat } from "@tauri-apps/plugin-fs";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useRegistry } from "#components/providers/registry.js";
import {
	getAuthorRegistries,
	setAuthorRegistries,
} from "#lib/settings/preferences.js";
import type { Report } from "#schema/registry/report/validate.js";

/*
 * Author mode, for a registry read from a file on this computer: the file is
 * watched, read again each time it is saved, and checked as
 * `yarn registry-validate` does. Shown in the registries' settings and the
 * sidebar.
 */

const LOOK_EVERY_MS = 1000;

interface AuthorState {
	// The ids of the registries in author mode
	on: readonly string[];
	// What is wrong with each, once it was checked
	reports: Readonly<Record<string, Report>>;
}

let state: AuthorState = { on: [], reports: {} };
const listeners = new Set<() => void>();
const publish = (next: Partial<AuthorState>) => {
	state = { ...state, ...next };
	for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

const useAuthor = () => useSyncExternalStore(subscribe, () => state);

/** Turns a registry's author mode on or off, now and for the next start. */
const setAuthorMode = async (id: string, on: boolean) => {
	const { [id]: _, ...reports } = state.reports;
	publish({
		on: [...state.on.filter((other) => other !== id), ...(on ? [id] : [])],
		reports,
	});
	await setAuthorRegistries([...state.on]);
};

/** Watches one file; mounted while its registry is in author mode. */
const Watch = ({ id, path }: { id: string; path: string }) => {
	const { refresh } = useRegistry();
	const refreshRef = useRef(refresh);
	refreshRef.current = refresh;

	useEffect(() => {
		let live = true;
		let timer: number | undefined;
		let seen: string | undefined;
		const look = async () => {
			const { mtime, size } = await stat(path);
			const now = `${mtime?.getTime()} ${size}`;
			if (now === seen) return;
			// Loaded only for authors
			const [{ validateRegistry }, text] = await Promise.all([
				import("#schema/registry/report/validate.js"),
				readTextFile(path),
			]);
			if (!live) return;
			const first = seen === undefined;
			seen = now;
			publish({
				reports: { ...state.reports, [id]: validateRegistry(text) },
			});
			if (!first) await refreshRef.current(id);
		};
		const run = async () => {
			// Editors may replace the file: one that is gone for a moment is
			// looked for again
			await look().catch((err) =>
				console.warn(`Checking ${path} failed:`, err),
			);
			if (live) timer = window.setTimeout(run, LOOK_EVERY_MS);
		};
		run();
		return () => {
			live = false;
			window.clearTimeout(timer);
		};
	}, [id, path]);
	return null;
};

/** Keeps the author mode going. Mounted once, in the app. */
const AuthorMode = () => {
	const { registries } = useRegistry();
	const { on } = useAuthor();
	useEffect(() => {
		getAuthorRegistries()
			.then((saved) => publish({ on: saved }))
			.catch((err) => console.warn("Reading the author mode failed:", err));
	}, []);
	return registries.map(
		({ id, path }) =>
			path && on.includes(id) && <Watch key={id} id={id} path={path} />,
	);
};

export { AuthorMode, setAuthorMode, useAuthor };
