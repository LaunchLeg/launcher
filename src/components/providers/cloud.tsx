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
import { useLibrary } from "#components/providers/library.js";
import {
	isBuiltinRegistry,
	useRegistry,
} from "#components/providers/registry.js";
import { gameChanges, settingChanges } from "#lib/cloud/apply.js";
import {
	type CloudGame,
	type CloudStatus,
	canUse,
	cloudStatus,
	connectCloud,
	disconnectCloud,
	fetchCloudData,
	finishCloud,
	forgetSyncState,
	loadSyncState,
	saveSyncState,
	sendBackups,
	sendCloudData,
} from "#lib/cloud/client.js";
import {
	type SyncState,
	syncData,
	syncedData,
	type WaitingRegistry,
	withNames,
} from "#lib/cloud/sync.js";
import BRAND, { publicRegistryUrl } from "#lib/core/brand.js";
import { LauncherError, toLauncherError } from "#lib/core/errors.js";
import { fetchRegistry } from "#lib/data/registry.js";
import { writeLauncherData } from "#lib/data/transfer.js";
import { onBackup } from "#lib/instance/saves.js";
import { listedName } from "#lib/library/look.js";
import { sameValue } from "#lib/settings/draft.js";
import {
	getCloudChoices,
	onTransferredChange,
	readTransferred,
	saveTransferred,
	setCloudChoice,
} from "#lib/settings/preferences.js";
import { getShelf, updateShelf, useShelfState } from "#lib/settings/shelf.js";

interface Cloud {
	// Undefined while none is connected
	status: CloudStatus | undefined;
	// The server's page is open, and hasn't sent the player back yet
	connecting: boolean;
	choices: { saves: boolean; data: boolean };
	/** Whether the cloud keeps save backups: connected, able to, and wanted. */
	savesOn: boolean;
	syncing: boolean;
	// When the data was last the same as the cloud's
	syncedAt: number | undefined;
	// Why the last sync failed; shown, but never in the way
	error: LauncherError | undefined;
	// Backups the server takes none of, as they are too large
	tooLarge: number;
	// Settings came that count after a restart
	restart: boolean;
	// Registries another computer added, for the player to add here or not
	waiting: WaitingRegistry[];
	connect: (url: string) => Promise<void>;
	/** `state` comes with a link; a code the player pasted has none. */
	finish: (code: string, state?: string) => Promise<void>;
	/** Resolves with whether the server was told. */
	disconnect: () => Promise<boolean>;
	choose: (what: "saves" | "data", on: boolean) => Promise<void>;
	sync: () => Promise<void>;
	addWaiting: (registry: WaitingRegistry) => Promise<void>;
	ignoreWaiting: (registry: WaitingRegistry) => Promise<void>;
}

const CloudContext = createContext<Cloud | undefined>(undefined);

const SYNC_EVERY = 15 * 60_000;
// After a change, so that several made in a row go together
const CHANGE_DELAY = 20_000;

/**
 * The connected cloud (src-tauri/src/cloud): keeps this computer's save
 * backups and data the same as there. Without one it does nothing.
 */
const ConnectedCloud = ({ children }: { children: ReactNode }) => {
	const {
		apps,
		registries,
		registryOf,
		add,
		remove,
		loading: registriesLoading,
	} = useRegistry();
	const {
		entries,
		appSettings,
		getAppSettings,
		readAppSettings,
		updateAppSettings,
		loading: libraryLoading,
	} = useLibrary();
	const shelf = useShelfState();
	const ready = !registriesLoading && !libraryLoading;

	const [status, setStatus] = useState<CloudStatus>();
	const [connecting, setConnecting] = useState(false);
	const [choices, setChoices] = useState({ saves: true, data: true });
	const [syncing, setSyncing] = useState(false);
	const [syncedAt, setSyncedAt] = useState<number>();
	const [error, setError] = useState<LauncherError>();
	const [tooLarge, setTooLarge] = useState(0);
	const [restart, setRestart] = useState(false);
	const [waiting, setWaiting] = useState<WaitingRegistry[]>([]);
	const savesOn = choices.saves && canUse(status, "saves");

	const latest = useRef({ apps, registries, registryOf, entries, remove });
	latest.current = { apps, registries, registryOf, entries, remove };
	const state = useRef<SyncState | undefined>(undefined);
	// One thing at a time: each reads what the one before left
	const turn = useRef<Promise<unknown>>(Promise.resolve());
	const inTurn = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
		const result = turn.current.then(work);
		turn.current = result.catch(() => {});
		return result;
	}, []);

	const keepState = useCallback(async (next: SyncState) => {
		state.current = next;
		setWaiting(next.waiting);
		setSyncedAt(next.at);
		await saveSyncState(next);
	}, []);

	/** Which game a backup is of, for the server's panel. */
	const cloudGame = useCallback((appId: string): CloudGame => {
		const { apps, entries, registryOf } = latest.current;
		return {
			id: appId,
			name:
				apps.find(({ id }) => id === appId)?.name ??
				entries.find((entry) => entry.appId === appId)?.appName ??
				appId,
			registryUrl: publicRegistryUrl(registryOf(appId)?.url),
		};
	}, []);

	const exchangeBackups = useCallback(
		async (appIds: string[]) => {
			if (!appIds.length) return;
			const sent = await sendBackups(appIds.map(cloudGame));
			setTooLarge(sent.tooLarge);
		},
		[cloudGame],
	);

	const exchangeData = useCallback(
		async (account: CloudStatus, onlyChanges: boolean) => {
			state.current ??= await loadSyncState(account);
			// Until the next render has the registries without them
			const removed = new Set<string>();
			const read = async () =>
				withNames(
					syncedData(
						JSON.parse(
							writeLauncherData({
								settings: await readTransferred(),
								registries: latest.current.registries.filter(
									(registry) =>
										!isBuiltinRegistry(registry) && !removed.has(registry.id),
								),
								shelf: getShelf(),
								games: readAppSettings(),
							}),
						),
					),
					state.current?.base,
					(appId) => {
						const { apps, entries } = latest.current;
						const app = apps.find(({ id }) => id === appId);
						return app
							? listedName(app)
							: entries.find((entry) => entry.appId === appId)?.appName;
					},
				);
			if (onlyChanges && sameValue(await read(), state.current.base)) return;
			await syncData(
				{
					read,
					apply: async (own, merged, done) => {
						const settings = settingChanges(own.settings, merged.settings);
						if (Object.keys(settings).length) {
							await saveTransferred(settings);
							setRestart(true);
						}
						if (!sameValue(own.shelf, merged.shelf))
							await updateShelf(() => merged.shelf);
						for (const [appId, game] of Object.entries(merged.games)) {
							const changes = gameChanges(
								getAppSettings(appId),
								own.games[appId],
								game,
							);
							if (Object.keys(changes).length)
								await updateAppSettings(appId, changes);
							done(appId);
						}
						for (const { url } of own.registries) {
							if (merged.registries.some((kept) => kept.url === url)) continue;
							const gone = latest.current.registries.find(
								(registry) => registry.url === url,
							);
							if (!gone) continue;
							await latest.current.remove(gone.id);
							removed.add(gone.id);
						}
					},
					save: keepState,
					fetch: fetchCloudData,
					send: sendCloudData,
				},
				state.current,
			);
		},
		[getAppSettings, readAppSettings, updateAppSettings, keepState],
	);

	/** Everything that is on, or only the data when it changed here. */
	const run = useCallback(
		({ onlyChanges = false } = {}) =>
			inTurn(async () => {
				setSyncing(true);
				try {
					const account = await cloudStatus(!onlyChanges);
					setStatus(account);
					if (!account) return;
					const wanted = await getCloudChoices();
					const results = await Promise.allSettled([
						wanted.data &&
							canUse(account, "data") &&
							exchangeData(account, onlyChanges),
						!onlyChanges &&
							wanted.saves &&
							canUse(account, "saves") &&
							exchangeBackups([
								...new Set(latest.current.entries.map(({ appId }) => appId)),
							]),
					]);
					const failed = results.find((result) => result.status === "rejected");
					if (failed) throw failed.reason;
					setError(undefined);
				} catch (err) {
					console.warn("Syncing with the cloud failed:", err);
					setError(toLauncherError(err, "errors.cloud.failed"));
				} finally {
					setSyncing(false);
				}
			}),
		[inTurn, exchangeData, exchangeBackups],
	);

	// The connection of an earlier start
	useEffect(() => {
		if (!ready) return;
		let live = true;
		Promise.all([cloudStatus(false), getCloudChoices()])
			.then(([account, wanted]) => {
				if (!live) return;
				setChoices(wanted);
				setStatus(account);
				if (account) run();
			})
			.catch((err) => console.warn("Reading the cloud failed:", err));
		return () => {
			live = false;
		};
	}, [ready, run]);

	const connected = !!status;
	useEffect(() => {
		if (!connected) return;
		const timer = window.setInterval(() => run(), SYNC_EVERY);
		const stop = onBackup((appId) => {
			inTurn(async () => {
				if (!(await getCloudChoices()).saves) return;
				if (!canUse(await cloudStatus(false), "saves")) return;
				await exchangeBackups([appId]);
			}).catch((err) => {
				console.warn("Sending a backup to the cloud failed:", err);
				setError(toLauncherError(err, "errors.cloud.failed"));
			});
		});
		return () => {
			window.clearInterval(timer);
			stop();
		};
	}, [connected, run, inTurn, exchangeBackups]);

	// Soon after something that is synced changed here
	const [settingsChanged, setSettingsChanged] = useState(0);
	useEffect(() => {
		const unlisten = onTransferredChange(() =>
			setSettingsChanged((count) => count + 1),
		);
		return () => {
			unlisten.then((stop) => stop()).catch(() => {});
		};
	}, []);
	// biome-ignore lint/correctness/useExhaustiveDependencies: what may have changed
	useEffect(() => {
		if (!connected || !ready) return;
		const timer = window.setTimeout(
			() => run({ onlyChanges: true }),
			CHANGE_DELAY,
		);
		return () => window.clearTimeout(timer);
	}, [
		connected,
		ready,
		run,
		appSettings,
		shelf,
		registries,
		choices,
		settingsChanged,
	]);

	const actions = useMemo(
		() => ({
			connect: async (url: string) => {
				await connectCloud(url);
				setConnecting(true);
			},
			finish: async (code: string, linkState?: string) => {
				const account = await inTurn(async () => {
					const account = await finishCloud(code, linkState);
					state.current = undefined;
					return account;
				});
				setConnecting(false);
				setError(undefined);
				setStatus(account);
				run();
			},
			disconnect: () =>
				inTurn(async () => {
					const told = await disconnectCloud();
					state.current = undefined;
					await forgetSyncState();
					setStatus(undefined);
					setWaiting([]);
					setSyncedAt(undefined);
					setError(undefined);
					setTooLarge(0);
					return told;
				}),
			choose: async (what: "saves" | "data", on: boolean) => {
				await setCloudChoice(what, on);
				setChoices((now) => ({ ...now, [what]: on }));
				if (on) run();
			},
			sync: () => run(),
			addWaiting: async ({ url }: WaitingRegistry) => {
				const registry = await fetchRegistry(url);
				// One with the id of a registry here would replace it
				if (latest.current.registries.some(({ id }) => id === registry.id))
					throw new LauncherError("errors.cloud.registry_known");
				await add(registry);
				setWaiting((now) => now.filter((other) => other.url !== url));
			},
			ignoreWaiting: (registry: WaitingRegistry) =>
				inTurn(async () => {
					if (!state.current) return;
					await keepState({
						...state.current,
						waiting: state.current.waiting.map((other) =>
							other.url === registry.url ? { ...other, ignored: true } : other,
						),
					});
				}),
		}),
		[run, inTurn, add, keepState],
	);

	const value = useMemo<Cloud>(
		() => ({
			status,
			connecting,
			choices,
			savesOn,
			syncing,
			syncedAt,
			error,
			tooLarge,
			restart,
			waiting: BRAND.customRegistries
				? waiting.filter(
						({ ignored, url }) =>
							!ignored && !registries.some((registry) => registry.url === url),
					)
				: [],
			...actions,
		}),
		[
			status,
			connecting,
			choices,
			savesOn,
			syncing,
			syncedAt,
			error,
			tooLarge,
			restart,
			waiting,
			registries,
			actions,
		],
	);

	return <CloudContext value={value}>{children}</CloudContext>;
};

const refuse = () =>
	Promise.reject(new LauncherError("errors.deeplink.cloud_disabled"));

// A cloud connected before is left as it is, unused
const NO_CLOUD: Cloud = {
	status: undefined,
	connecting: false,
	choices: { saves: false, data: false },
	savesOn: false,
	syncing: false,
	syncedAt: undefined,
	error: undefined,
	tooLarge: 0,
	restart: false,
	waiting: [],
	connect: refuse,
	finish: refuse,
	disconnect: refuse,
	choose: refuse,
	sync: refuse,
	addWaiting: refuse,
	ignoreWaiting: refuse,
};

/** The cloud, or none in a brand that goes without (BRAND_CLOUD). */
export const CloudProvider = ({ children }: { children: ReactNode }) =>
	BRAND.cloud ? (
		<ConnectedCloud>{children}</ConnectedCloud>
	) : (
		<CloudContext value={NO_CLOUD}>{children}</CloudContext>
	);

export const useCloud = () => {
	const context = useContext(CloudContext);
	if (!context)
		throw new LauncherError(
			"errors.cloud.failed",
			"useCloud must be used within CloudProvider",
		);
	return context;
};
