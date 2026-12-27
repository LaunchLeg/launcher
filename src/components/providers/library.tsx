import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { LauncherError } from "#lib/core/errors.js";
import {
	deleteCover,
	deleteEntry,
	loadLibrary,
	saveAppSettings,
	saveEntry,
} from "#lib/data/library.js";
import { type Played, withPlayed } from "#lib/library/playtime.js";
import { sameValue } from "#lib/settings/draft.js";
import type { AppSettings, LibraryEntry } from "#schema/library.js";

type LibraryPatch = Partial<
	Omit<LibraryEntry, "appId" | "instanceId" | "addedAt">
>;

interface LibraryManager {
	entries: LibraryEntry[];
	loading: boolean;
	getEntry: (appId: string, instanceId: string) => LibraryEntry | undefined;
	/** Adds an entry; fails when its file is already there. */
	addEntry: (entry: LibraryEntry) => Promise<void>;
	/**
	 * Changes an entry. Updates run one after another; a patch given as a
	 * function is built from the entry as it is when its turn comes, so a
	 * change that depends on other fields (like one mod in `mods`) cannot
	 * undo an update that finished in between.
	 */
	updateEntry: (
		appId: string,
		instanceId: string,
		patch: LibraryPatch | ((entry: LibraryEntry) => LibraryPatch),
	) => Promise<void>;
	removeEntry: (appId: string, instanceId: string) => Promise<void>;
	appSettings: Record<string, AppSettings>;
	getAppSettings: (appId: string) => AppSettings;
	updateAppSettings: (
		appId: string,
		patch: Partial<AppSettings>,
	) => Promise<void>;
	/** Adds to what a version of a game was played, see lib/library/playtime. */
	recordPlayed: (
		appId: string,
		instanceId: string,
		played: Played,
	) => Promise<void>;
}

const EMPTY_SETTINGS: AppSettings = Object.freeze({});

const LibraryContext = createContext<LibraryManager | undefined>(undefined);

export const LibraryProvider = ({ children }: { children: ReactNode }) => {
	const [entries, setEntries] = useState<LibraryEntry[]>([]);
	const [appSettings, setAppSettings] = useState<Record<string, AppSettings>>(
		{},
	);
	const [loading, setLoading] = useState(true);

	// Refs mirror the latest state so callbacks can merge patches without
	// stale closures (two quick updates must not clobber each other).
	const entriesRef = useRef<LibraryEntry[]>([]);
	const settingsRef = useRef<Record<string, AppSettings>>({});

	useEffect(() => {
		loadLibrary()
			.then((loaded) => {
				entriesRef.current = loaded.entries;
				settingsRef.current = loaded.settings;
				setEntries(loaded.entries);
				setAppSettings(loaded.settings);
			})
			.catch((err) => console.error("The library could not be loaded:", err))
			.finally(() => setLoading(false));
	}, []);

	const commitEntries = useCallback((next: LibraryEntry[]) => {
		entriesRef.current = next;
		setEntries(next);
	}, []);

	const getEntry = useCallback(
		(appId: string, instanceId: string) =>
			entriesRef.current.find(
				(e) => e.appId === appId && e.instanceId === instanceId,
			),
		[],
	);

	const addEntry = useCallback(
		async (entry: LibraryEntry) => {
			// A file the library could not load is never written over
			await saveEntry(entry, { createNew: true });
			commitEntries([
				...entriesRef.current.filter(
					(e) =>
						!(e.appId === entry.appId && e.instanceId === entry.instanceId),
				),
				entry,
			]);
		},
		[commitEntries],
	);

	// Changes to the entries run one after another: an update saved while its
	// entry is removed would bring the entry back
	const changes = useRef<Promise<void>>(Promise.resolve());
	const inTurn = useCallback((change: () => Promise<void>) => {
		const result = changes.current.then(change, change);
		// A failed change is the caller's to handle; the next one still runs
		changes.current = result.catch(() => {});
		return result;
	}, []);

	const updateEntry = useCallback<LibraryManager["updateEntry"]>(
		(appId, instanceId, patch) =>
			inTurn(async () => {
				const existing = entriesRef.current.find(
					(e) => e.appId === appId && e.instanceId === instanceId,
				);
				if (!existing) return;
				const changes = typeof patch === "function" ? patch(existing) : patch;
				// What is already so is not written: every write shows the whole
				// launcher again
				if (sameValue(existing, { ...existing, ...changes })) return;
				const updated: LibraryEntry = { ...existing, ...changes };
				await saveEntry(updated);
				commitEntries(
					entriesRef.current.map((e) =>
						e.appId === appId && e.instanceId === instanceId ? updated : e,
					),
				);
			}),
		[commitEntries, inTurn],
	);

	const removeEntry = useCallback(
		(appId: string, instanceId: string) =>
			inTurn(async () => {
				await deleteEntry(appId, instanceId);
				const own = entriesRef.current.find(
					(e) => e.appId === appId && e.instanceId === instanceId,
				)?.own;
				// A registry's game keeps its look for the next install; one the
				// player added never comes back
				for (const picture of own
					? [own.cover, settingsRef.current[appId]?.customBackground]
					: [])
					if (picture)
						await deleteCover(appId, picture).catch((err) =>
							console.warn("Deleting a game's picture failed:", err),
						);
				commitEntries(
					entriesRef.current.filter(
						(e) => !(e.appId === appId && e.instanceId === instanceId),
					),
				);
			}),
		[commitEntries, inTurn],
	);

	const getAppSettings = useCallback(
		(appId: string) => settingsRef.current[appId] ?? EMPTY_SETTINGS,
		[],
	);

	// One write at a time: two at once could leave either in the file
	const settingsWrites = useRef<Promise<void>>(Promise.resolve());
	const updateAppSettings = useCallback(
		(appId: string, patch: Partial<AppSettings>) => {
			const updated: AppSettings = {
				...(settingsRef.current[appId] ?? {}),
				...patch,
			};
			// Drop cleared keys so the file only holds explicit overrides
			for (const key of Object.keys(updated) as (keyof AppSettings)[])
				if (updated[key] === undefined) delete updated[key];
			settingsRef.current = { ...settingsRef.current, [appId]: updated };
			setAppSettings(settingsRef.current);
			const save = () =>
				saveAppSettings(appId, settingsRef.current[appId] ?? {});
			const result = settingsWrites.current.then(save);
			// A failed write is the caller's to handle; the next one still runs
			settingsWrites.current = result.catch(() => {});
			return result;
		},
		[],
	);

	const recordPlayed = useCallback(
		(appId: string, instanceId: string, played: Played) => {
			const playtime = settingsRef.current[appId]?.playtime;
			return updateAppSettings(appId, {
				playtime: {
					...playtime,
					[instanceId]: withPlayed(playtime?.[instanceId], played),
				},
			});
		},
		[updateAppSettings],
	);

	return (
		<LibraryContext
			value={{
				entries,
				loading,
				getEntry,
				addEntry,
				updateEntry,
				removeEntry,
				appSettings,
				getAppSettings,
				updateAppSettings,
				recordPlayed,
			}}
		>
			{children}
		</LibraryContext>
	);
};

export const useLibrary = (): LibraryManager => {
	const context = useContext(LibraryContext);
	if (!context)
		throw new LauncherError(
			"errors.library.manager_not_found",
			"useLibrary must be used within LibraryProvider",
		);
	return context;
};

/** Settings for a single app, reactive to library changes. */
export const useAppSettings = (appId: string | undefined) => {
	const { appSettings, loading, updateAppSettings } = useLibrary();
	const settings = (appId && appSettings[appId]) || EMPTY_SETTINGS;
	const update = useCallback(
		async (patch: Partial<AppSettings>) => {
			if (!appId) return;
			await updateAppSettings(appId, patch);
		},
		[appId, updateAppSettings],
	);
	return { settings, loading, update };
};
