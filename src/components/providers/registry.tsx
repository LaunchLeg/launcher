import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	removeRegistry as deleteRegistry,
	initRegistries,
	isBuiltinRegistry,
	isRefreshed,
	isUnreachable,
	keepInstalledAssets,
	lookUpRegistry,
	recoverRegistry,
	rereadRegistry,
	saveRefreshed,
	addRegistry as saveRegistry,
	syncBuiltinRegistry,
} from "#lib/data/registry.js";
import { registryApps } from "#lib/tools/core.js";

export { isBuiltinRegistry };

import { useLibrary } from "#components/providers/library.js";
import BRAND from "#lib/core/brand.js";
import { LauncherError, toLauncherError } from "#lib/core/errors.js";
import { coverUrl } from "#lib/data/library.js";
import {
	allKept,
	type KeptAssets,
	registryWithKeptAssets,
	wantedAssets,
	withKeptAssets,
} from "#lib/data/registryAssets.js";
import { type Provider, providersInUse } from "#lib/download/providers.js";
import { type CatalogGame, groupGames } from "#lib/library/groups.js";
import { customLooks, type Look, withLook } from "#lib/library/look.js";
import { ownApps } from "#lib/library/own.js";
import {
	appOwners,
	keepOwners,
	ownedApps,
	shadowedNames,
} from "#lib/library/owners.js";
import { type Renames, renamesOf, withRenames } from "#lib/library/renamed.js";
import {
	type DelistedInstance,
	delistedInstances,
	withDelisted,
} from "#lib/library/unlisted.js";
import {
	getRegistryRefresh,
	onRegistryRefreshChange,
} from "#lib/settings/preferences.js";
import type {
	AppDetails,
	RegistryDetails,
	ToolDetails,
} from "#schema/registry.js";

// Minutes between refreshes: the user's setting, or
// BRAND_REGISTRY_REFRESH_MINUTES (10 unless set). 0 is only at startup.
const refreshMinutes = async () =>
	(await getRegistryRefresh().catch(() => undefined)) ??
	BRAND.registryRefreshMinutes;

interface RegistryManager {
	registries: RegistryDetails[];
	// Everything that installs as an app: the games and the tools, with the
	// games the player added from this computer (see lib/library/own). A game
	// also has its installed versions its registry lists no more, last.
	apps: AppDetails[];
	// The same without the tools
	games: AppDetails[];
	// The registries' tools, as their registries list them
	tools: ToolDetails[];
	// The tool an app id is, if it is one
	toolOf: (appId: string) => ToolDetails | undefined;
	// The apps as games: the same game of several registries is one
	catalog: CatalogGame[];
	loading: boolean;
	// Why the last refresh couldn't read a registry, by its id. A hosted one
	// that can't be reached has none and is in `unreachable`: most likely this
	// computer is offline. The registry keeps its saved copy meanwhile.
	failures: Record<string, LauncherError>;
	unreachable: ReadonlySet<string>;
	// When each registry was last read from its server or file (ms), by its
	// id; one the app ships, or not read since this is kept, has none
	refreshed: Record<string, number>;
	// The ids of registries whose saved copy is damaged and couldn't be read
	// from its source again so far: each refresh tries once more
	unreadable: string[];
	// The registry an app is from, by the app's id
	registryOf: (appId: string) => RegistryDetails | undefined;
	// Whether a version is one its game no longer lists (lib/library/unlisted)
	isUnlisted: (appId: string, instanceId: string) => boolean;
	// The names of a registry's games and tools that another registry lists
	// under the same id and is used for (see lib/library/owners), by registry id
	shadowed: Record<string, string[]>;
	add: (data: RegistryDetails) => Promise<void>;
	remove: (id: string) => Promise<void>;
	/**
	 * Reads the registries again. Each shows as soon as it is read; this ends
	 * once the checksums and releases of their downloads are looked up too.
	 */
	refresh: (id?: string) => Promise<void>;
	/**
	 * The app with its kept images, once the images of what is installed are
	 * kept: for what reads an image itself, like a shortcut's picture.
	 */
	keptApp: (appId: string) => Promise<AppDetails | undefined>;
}

// How long the first look at the kept images may hold the launcher's start
const ASSETS_WAIT_MS = 300;

const RegistryContext = createContext<RegistryManager | undefined>(undefined);

export const RegistryProvider = ({ children }: { children: ReactNode }) => {
	const [saved, setSaved] = useState<RegistryDetails[]>([]);
	const [loading, setLoading] = useState(true);
	const [failures, setFailures] = useState<Record<string, LauncherError>>({});
	const [unreachable, setUnreachable] = useState<ReadonlySet<string>>(
		new Set(),
	);
	const [refreshed, setRefreshed] = useState<Record<string, number>>({});
	const [unreadable, setUnreadable] = useState<string[]>([]);
	// What each server calls the copy that is kept, by registry id: it sends
	// the registry again only when it has another
	const etags = useRef(new Map<string, string>());
	const unreadableRef = useRef(unreadable);
	unreadableRef.current = unreadable;
	const registriesRef = useRef<RegistryDetails[]>([]);
	// The ref first, so what runs in the background sees each change at once
	const change = useCallback(
		(next: (current: RegistryDetails[]) => RegistryDetails[]) => {
			registriesRef.current = next(registriesRef.current);
			setSaved(registriesRef.current);
		},
		[],
	);
	const {
		entries,
		appSettings,
		loading: libraryLoading,
		updateEntry,
	} = useLibrary();
	const entriesRef = useRef(entries);
	entriesRef.current = entries;
	const settingsRef = useRef(appSettings);
	settingsRef.current = appSettings;

	// The registries as they are saved, with the games the player has under an
	// earlier id under that one (lib/library/renamed); made again only when
	// that changes, not on every write to the library
	const renamesKey = useMemo(
		() =>
			JSON.stringify(
				renamesOf(saved, {
					entries,
					settings: appSettings,
					unreadable: unreadable.length > 0,
				}),
			),
		[saved, entries, appSettings, unreadable],
	);
	const registries = useMemo(() => {
		const renames: Renames = JSON.parse(renamesKey);
		return saved.map((registry) => withRenames(registry, renames));
	}, [saved, renamesKey]);
	// The same as things are now, for what runs in the background
	const currentRegistries = useCallback(() => {
		const renames = renamesOf(registriesRef.current, {
			entries: entriesRef.current,
			settings: settingsRef.current,
			unreadable: unreadableRef.current.length > 0,
		});
		return registriesRef.current.map((registry) =>
			withRenames(registry, renames),
		);
	}, []);

	// Images are kept only for installed games (registryAssets.ts). The
	// registries hold the images' own addresses; the kept files' addresses,
	// by registry id, are put in their place for the page.
	const [kept, setKept] = useState<Record<string, KeptAssets>>({});
	const keptRef = useRef(kept);
	const [assetsReady, setAssetsReady] = useState(false);
	const installedKey = JSON.stringify(
		entries.map(({ appId, instanceId }) => [appId, instanceId]),
	);
	const installed = useMemo(() => {
		const byApp = new Map<string, Set<string>>();
		for (const [appId, instanceId] of JSON.parse(installedKey)) {
			const tags = byApp.get(appId) ?? new Set<string>();
			tags.add(instanceId);
			byApp.set(appId, tags);
		}
		return byApp;
	}, [installedKey]);
	const installedRef = useRef(installed);
	installedRef.current = installed;
	// Registries refreshed since their images were last kept: the servers are
	// asked whether the images changed
	const revalidate = useRef(new Set<string>());
	// What was kept for each registry, so a library change that installs or
	// removes nothing (most of them) does nothing here
	const keptFor = useRef(new Map<string, string>());
	const assetsSync = useRef<Promise<void>>(Promise.resolve());

	const syncAssets = useCallback(() => {
		const show = (next: Record<string, KeptAssets>) => {
			const before = keptRef.current;
			const ids = Object.keys(next);
			if (
				ids.length === Object.keys(before).length &&
				ids.every((id) => next[id] === before[id])
			)
				return;
			keptRef.current = next;
			setKept(next);
		};
		const keep = async (
			registry: RegistryDetails,
			...how: [typeof installed, "nothing" | "missing" | "all"]
		) => {
			const files = await keepInstalledAssets(registry, ...how);
			// The same files as before are the same object: nothing to show again
			const previous = keptRef.current[registry.id];
			return JSON.stringify(files) === JSON.stringify(previous)
				? previous
				: files;
		};
		const failed = (id: string, err: unknown) =>
			console.error(`Images of "${id}" could not be kept:`, err);
		const sync = async () => {
			const installed = installedRef.current;
			const next: Record<string, KeptAssets> = {};
			const toFetch: (() => Promise<void>)[] = [];
			for (const registry of currentRegistries()) {
				const { id } = registry;
				const wanted = wantedAssets(registry, installed);
				const plan = JSON.stringify(wanted);
				const previous = keptRef.current[id];
				if (previous) next[id] = previous;
				if (
					previous &&
					keptFor.current.get(id) === plan &&
					!revalidate.current.has(id)
				)
					continue;
				const fresh = revalidate.current.delete(id);
				try {
					next[id] = await keep(registry, installed, "nothing");
				} catch (err) {
					failed(id, err);
					continue;
				}
				if (!fresh && allKept(wanted, next[id])) {
					keptFor.current.set(id, plan);
					continue;
				}
				toFetch.push(async () => {
					// Removed while another's images were fetched
					if (!registriesRef.current.some((r) => r.id === id)) return;
					try {
						const files = await keep(
							registry,
							installed,
							fresh ? "all" : "missing",
						);
						keptFor.current.set(id, plan);
						show({ ...keptRef.current, [id]: files });
					} catch (err) {
						failed(id, err);
					}
				});
			}
			// What is there already first: a slow server holds up only the images
			// that come from it and after it
			show(next);
			for (const fetchImages of toFetch) await fetchImages();
		};
		// One after another, each with the registries and library as they are
		// when its turn comes
		const result = assetsSync.current.then(sync, sync);
		assetsSync.current = result.catch(() => {});
		return result;
	}, [currentRegistries]);

	// Before the library is read nothing is installed as far as this knows,
	// and every kept image would be removed
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs again when a registry or what is installed changes
	useEffect(() => {
		if (loading || libraryLoading) return;
		// Not longer than a moment: an installed game's image that was never
		// kept is fetched first, and its server may be slow
		Promise.race([
			syncAssets().catch(() => {}),
			new Promise((resolve) => setTimeout(resolve, ASSETS_WAIT_MS)),
		]).finally(() => setAssetsReady(true));
	}, [loading, libraryLoading, registries, installed, syncAssets]);

	useEffect(() => {
		initRegistries()
			.then((loaded) => {
				change(() => loaded.registries);
				setUnreadable(loaded.unreadable);
				const read = Object.entries(loaded.refreshed);
				setRefreshed(Object.fromEntries(read.map(([id, { at }]) => [id, at])));
				for (const [id, { etag }] of read)
					if (etag) etags.current.set(id, etag);
			})
			.catch((err) =>
				// Show the launcher without registries rather than not at all
				console.error("The registries could not be loaded:", err),
			)
			.finally(() => setLoading(false));
	}, [change]);

	// Registries being removed: nothing in the background saves them again
	const removing = useRef(new Set<string>());
	const listed = useCallback(
		(id: string) =>
			removing.current.has(id)
				? undefined
				: registriesRef.current.find((r) => r.id === id),
		[],
	);

	const markReachable = useCallback((id: string, reachable: boolean) => {
		setUnreachable((prev) => {
			if (prev.has(id) !== reachable) return prev;
			const next = new Set(prev);
			if (reachable) next.delete(id);
			else next.add(id);
			return next;
		});
	}, []);
	const markRefreshed = useCallback(
		(registry: RegistryDetails, etag?: string) => {
			markReachable(registry.id, true);
			if (etag) etags.current.set(registry.id, etag);
			else etags.current.delete(registry.id);
			if (!isRefreshed(registry)) return;
			const at = Date.now();
			setRefreshed((prev) => ({ ...prev, [registry.id]: at }));
			saveRefreshed(registry.id, { at, etag }).catch((err) =>
				console.warn("Saving when a registry was refreshed failed:", err),
			);
		},
		[markReachable],
	);

	// Looks up what a registry's downloads need from the network (checksums,
	// releases), while the registry shows without it. One lookup at a time for
	// each registry.
	const lookups = useRef(new Map<string, Promise<void>>());
	const lookUp = useCallback(
		(id: string) => {
			const run = async () => {
				const before = listed(id);
				if (!before) return;
				const found = await lookUpRegistry(before);
				if (!found) {
					revalidate.current.add(id);
					syncAssets().catch(() => {});
					return;
				}
				// Put into the registry as it is by now: it may have been read
				// again meanwhile, or while it was being saved
				for (;;) {
					const current = listed(id);
					if (!current) return;
					const saved = await saveRegistry(structuredClone(current), found);
					if (listed(id) !== current) continue;
					revalidate.current.add(id);
					// Most lookups find nothing new, and showing a registry again
					// takes a while when it is large
					if (JSON.stringify(current) === JSON.stringify(saved))
						syncAssets().catch(() => {});
					else change((prev) => prev.map((r) => (r.id === id ? saved : r)));
					return;
				}
			};
			const result = (lookups.current.get(id) ?? Promise.resolve()).then(
				run,
				run,
			);
			lookups.current.set(id, result);
			return result;
		},
		[change, listed, syncAssets],
	);

	const refresh = useCallback(
		async (targetId?: string) => {
			// The built-in registry refreshes from its URL like the rest. One that
			// couldn't be read at start (a hosted one, offline) is tried again here.
			const retryBuiltin = async () => {
				const builtin = await syncBuiltinRegistry();
				if (!builtin) return;
				change((prev) => [builtin, ...prev.filter((r) => r.id !== builtin.id)]);
				markRefreshed(builtin);
				await lookUp(builtin.id);
			};
			const recoverOne = async (id: string) => {
				const recovered = await recoverRegistry(id);
				// Removed while it was read, or added again meanwhile
				if (!recovered || !unreadableRef.current.includes(id)) return;
				setUnreadable((prev) => prev.filter((other) => other !== id));
				change((prev) =>
					prev.some((r) => r.id === id) ? prev : [...prev, recovered],
				);
				markRefreshed(recovered);
				await lookUp(id);
			};
			const refreshOne = async (reg: RegistryDetails) => {
				const fail = (failure: LauncherError) =>
					setFailures((prev) => ({ ...prev, [reg.id]: failure }));
				const known = etags.current.get(reg.id);
				let read: Awaited<ReturnType<typeof rereadRegistry>>;
				try {
					read = await rereadRegistry(reg, known);
				} catch (err) {
					console.error(`Registry "${reg.id}" could not be refreshed:`, err);
					const offline = isUnreachable(err);
					markReachable(reg.id, !offline);
					if (!offline)
						fail(toLauncherError(err, "errors.registry.file_unreadable"));
					return;
				}
				// Removed while it was read: saving would bring it back
				if (!read || !listed(reg.id)) return;
				markReachable(reg.id, true);
				const updated = read.registry;
				if (!updated) {
					setFailures(({ [reg.id]: _, ...rest }) => rest);
					// Not once it was added again meanwhile, with another copy
					if (etags.current.get(reg.id) === known) markRefreshed(reg, known);
					await lookUp(reg.id);
					return;
				}
				// One that now has another id would be saved as a second registry,
				// or over the one whose id it took, leaving this one behind
				if (updated.id !== reg.id) {
					fail(
						reg.path
							? new LauncherError(
									"errors.registry.file_id_changed",
									undefined,
									{ path: reg.path, id: updated.id },
								)
							: new LauncherError("errors.registry.url_id_changed", undefined, {
									id: updated.id,
								}),
					);
					return;
				}
				const saved = await saveRegistry(updated);
				// Most refreshes bring nothing new
				if (JSON.stringify(listed(saved.id)) !== JSON.stringify(saved))
					change((prev) => prev.map((r) => (r.id === saved.id ? saved : r)));
				setFailures(({ [saved.id]: _, ...rest }) => rest);
				if (listed(saved.id)) markRefreshed(saved, read.etag);
				await lookUp(saved.id);
			};
			const current = registriesRef.current;
			// All at once, so a slow registry doesn't hold back the others. One that
			// can't be saved fails the refresh once the others are done.
			const results = await Promise.allSettled([
				...(!targetId && !current.some(isBuiltinRegistry)
					? [retryBuiltin()]
					: []),
				...(targetId ? [] : unreadableRef.current.map(recoverOne)),
				...current
					.filter((r) => (r.url || r.path) && (!targetId || r.id === targetId))
					.map(refreshOne),
			]);
			const failed = results.find((result) => result.status === "rejected");
			if (failed) throw failed.reason;
		},
		[change, listed, lookUp, markReachable, markRefreshed],
	);

	useEffect(() => {
		if (loading) return;
		// Nobody waits for it: what went wrong with a registry shows in its row
		const refreshAll = () => {
			refresh().catch((err) =>
				console.error("Refreshing the registries failed:", err),
			);
		};
		refreshAll();
		let timer: number | undefined;
		let stopped = false;
		const schedule = async () => {
			const minutes = await refreshMinutes();
			window.clearInterval(timer);
			timer = undefined;
			if (stopped || minutes <= 0) return;
			timer = window.setInterval(refreshAll, minutes * 60 * 1000);
		};
		schedule();
		// A new interval applies at once
		const unlisten = onRegistryRefreshChange(() => {
			schedule();
		});
		return () => {
			stopped = true;
			window.clearInterval(timer);
			unlisten.then((stop) => stop()).catch(() => {});
		};
	}, [loading, refresh]);

	const add = useCallback(
		async (data: RegistryDetails) => {
			if (!BRAND.customRegistries)
				throw new LauncherError("errors.registry.custom_disabled");
			const saved = await saveRegistry(structuredClone(data));
			change((prev) => [...prev.filter((r) => r.id !== saved.id), saved]);
			setUnreadable((prev) => prev.filter((id) => id !== saved.id));
			setFailures(({ [saved.id]: _, ...rest }) => rest);
			markRefreshed(saved);
			// Not waited for: the registry is there already
			lookUp(saved.id).catch((err) =>
				console.error(`Looking up "${saved.id}" failed:`, err),
			);
		},
		[change, lookUp, markRefreshed],
	);

	const remove = useCallback(
		async (id: string) => {
			removing.current.add(id);
			try {
				await deleteRegistry(id);
				change((prev) => prev.filter((r) => r.id !== id));
				setUnreadable((prev) => prev.filter((other) => other !== id));
			} finally {
				removing.current.delete(id);
			}
			setFailures(({ [id]: _, ...rest }) => rest);
			setRefreshed(({ [id]: _, ...rest }) => rest);
			markReachable(id, true);
		},
		[change, markReachable],
	);

	// The player's own games, made again only when one of them changes, not on
	// every write to the library
	const ownKey = JSON.stringify(ownApps(entries, coverUrl));
	const own = useMemo((): AppDetails[] => JSON.parse(ownKey), [ownKey]);
	const ownRef = useRef(own);
	ownRef.current = own;

	const keptApp = useCallback(
		async (appId: string) => {
			const mine = ownRef.current.find((app) => app.id === appId);
			if (mine) return mine;
			await assetsSync.current;
			const now = currentRegistries();
			const owner = appOwners(now, entriesRef.current).get(appId);
			const registry = now.find((r) => r.id === owner);
			const app =
				registry && registryApps(registry).find((a) => a.id === appId);
			return app && withKeptAssets(app, keptRef.current[registry.id]);
		},
		[currentRegistries],
	);

	const shown = useMemo(
		() =>
			registries.map((registry) =>
				registryWithKeptAssets(registry, kept[registry.id]),
			),
		[registries, kept],
	);
	// The same map until a game changes registries: the whole catalogue is made
	// from it, which is too much for every write to the library
	const ownersRef = useRef<ReadonlyMap<string, string>>(new Map());
	const owners = useMemo(() => {
		ownersRef.current = keepOwners(
			ownersRef.current,
			appOwners(registries, entries),
		);
		return ownersRef.current;
	}, [registries, entries]);
	const registryOf = useCallback(
		(appId: string) => registries.find((r) => r.id === owners.get(appId)),
		[registries, owners],
	);
	const owned = useMemo(
		() => shown.map((registry) => ownedApps(registry, owners)),
		[shown, owners],
	);
	const shadowed = useMemo(
		() =>
			Object.fromEntries(
				registries.map((registry) => [
					registry.id,
					shadowedNames(registry, owners),
				]),
			),
		[registries, owners],
	);
	// The installed versions their games list no more, made again only when
	// one of them changes, as the player's own games are
	const listedGames = useMemo(
		() =>
			new Map(
				owned.flatMap((r) => r.apps).map((app) => [app.id, app] as const),
			),
		[owned],
	);
	const delistedKey = JSON.stringify(delistedInstances(listedGames, entries));
	const delisted = useMemo(
		(): DelistedInstance[] => JSON.parse(delistedKey),
		[delistedKey],
	);
	const isUnlisted = useCallback(
		(appId: string, instanceId: string) =>
			delisted.some(
				({ appId: id, instance }) =>
					id === appId && instance.version === instanceId,
			),
		[delisted],
	);
	// How the player shows their games, over what the registries say; made
	// again only when a look changes, and one app stays one object
	const looksKey = JSON.stringify(customLooks(appSettings, coverUrl));
	const looked = useMemo(() => {
		const looks: Record<string, Look> = JSON.parse(looksKey);
		const made = new Map<AppDetails, AppDetails>();
		return (app: AppDetails) => {
			if (!Object.hasOwn(looks, app.id)) return app;
			const shown = made.get(app) ?? withLook(app, looks[app.id]);
			made.set(app, shown);
			return shown;
		};
	}, [looksKey]);
	const apps = useMemo(
		() =>
			[...withDelisted(owned.flatMap(registryApps), delisted), ...own].map(
				looked,
			),
		[owned, delisted, own, looked],
	);
	const games = useMemo(
		() =>
			[
				...withDelisted(
					owned.flatMap((r) => r.apps),
					delisted,
				),
				...own,
			].map(looked),
		[owned, delisted, own, looked],
	);
	const tools = useMemo(() => owned.flatMap((r) => r.tools ?? []), [owned]);
	const toolOf = useCallback(
		(appId: string) => tools.find((tool) => tool.id === appId),
		[tools],
	);
	// Grouped by the registries' names, then shown by the player's
	const grouped = useMemo(() => groupGames(owned), [owned]);
	const catalog = useMemo(
		() =>
			grouped.map((game) => {
				const offers = game.offers.map((offer) => {
					const app = looked(offer.app);
					return app === offer.app ? offer : { ...offer, app };
				});
				return offers.every((offer, index) => offer === game.offers[index])
					? game
					: { ...game, name: offers[0].app.name, offers };
			}),
		[grouped, looked],
	);

	// Each installed game keeps the registry it comes from. Not while a
	// registry is missing that may be the one.
	useEffect(() => {
		if (loading || libraryLoading || unreadable.length) return;
		for (const { appId, instanceId, registryId } of entries) {
			const owner = owners.get(appId);
			if (registryId || !owner) continue;
			updateEntry(appId, instanceId, { registryId: owner }).catch((err) =>
				console.warn(`The registry of ${appId} could not be kept:`, err),
			);
		}
	}, [loading, libraryLoading, unreadable, entries, owners, updateEntry]);

	return (
		<RegistryContext
			value={{
				registries: shown,
				apps,
				games,
				tools,
				toolOf,
				catalog,
				// Until the installed games' images are kept, they would load
				// from their servers first
				loading: loading || !assetsReady,
				failures,
				unreachable,
				refreshed,
				unreadable,
				registryOf,
				isUnlisted,
				shadowed,
				add,
				remove,
				refresh,
				keptApp,
			}}
		>
			{children}
		</RegistryContext>
	);
};

export const useRegistry = (): RegistryManager => {
	const context = useContext(RegistryContext);
	if (!context)
		throw new LauncherError(
			"errors.registry.manager_not_found",
			"useRegistry must be used within RegistryProvider",
		);
	return context;
};

/** The download providers whose settings to show: see providersInUse. */
export const useProvidersInUse = (): ReadonlySet<Provider> => {
	const { registries } = useRegistry();
	return useMemo(() => providersInUse(registries), [registries]);
};
