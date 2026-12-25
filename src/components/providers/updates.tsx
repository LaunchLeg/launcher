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
import { useTranslations } from "use-intl";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { useRunning, useRunningGuard } from "#components/providers/running.js";
import { useSaves } from "#components/providers/saves.js";
import { LauncherError } from "#lib/core/errors.js";
import { useErrors } from "#lib/core/hooks.js";
import { eachLimited } from "#lib/core/utils.js";
import { updateInstance } from "#lib/instance/actions.js";
import {
	checkKey,
	findOutdated,
	type GameUpdate,
	unasked,
	updateTarget,
} from "#lib/instance/updates.js";
import { entryVariant } from "#lib/instance/variants.js";
import { gameKey } from "#lib/launch/running.js";
import { instanceExecutable } from "#lib/mods/core.js";
import {
	getGameUpdates,
	onGameUpdatesChange,
} from "#lib/settings/preferences.js";
import { notify } from "#lib/system/notify.js";
import { type DownloadOptions, isPending } from "#schema/download.js";
import type { UpdatePolicy } from "#schema/library.js";
import type { AppDetails } from "#schema/registry.js";

// Games checked at once
const CHECKS = 4;

interface UpdatesManager {
	/** The installed games with newer files, without those updating now. */
	updates: GameUpdate[];
	/** Queues one game's update; says so when the game is running. */
	update: (update: GameUpdate) => Promise<void>;
	/** What happens when newer files of a version are out. */
	policyOf: (appId: string, instanceId: string) => UpdatePolicy;
	/** Queues every update, leaving out the games that are running. */
	updateAll: () => Promise<void>;
}

const UpdatesContext = createContext<UpdatesManager | undefined>(undefined);

interface Checked {
	key: string;
	app: AppDetails;
	outdated: DownloadOptions[];
}

const updateId = ({ appId, instanceId, outdated }: GameUpdate) =>
	JSON.stringify([gameKey(appId, instanceId), ...outdated]);

/**
 * Checks every installed game against the registries, again whenever one
 * refreshes or a game's files change. An update then waits for the player, or
 * downloads on its own, as the game's settings or the launcher's say.
 */
export const UpdatesProvider = ({ children }: { children: ReactNode }) => {
	const { apps, loading: registryLoading } = useRegistry();
	const {
		entries,
		getEntry,
		updateEntry,
		loading: libraryLoading,
	} = useLibrary();
	const { downloadState, enqueue } = useDownload();
	const { checkRunning, playing } = useRunning();
	const t = useTranslations();
	const runningGuard = useRunningGuard();
	const { showError } = useErrors();
	const { backupBefore } = useSaves();

	const [checked, setChecked] = useState<ReadonlyMap<string, Checked>>(
		new Map(),
	);
	const checkedRef = useRef(checked);
	// Nothing starts, and nothing is told, before the setting is read
	const [fallback, setFallback] = useState<UpdatePolicy>();
	useEffect(() => {
		let live = true;
		const read = () => {
			getGameUpdates()
				.then((policy) => live && setFallback(policy))
				.catch((err) =>
					console.warn("Reading the update setting failed:", err),
				);
		};
		read();
		const subscribed = onGameUpdatesChange(read);
		return () => {
			live = false;
			subscribed.then((stop) => stop()).catch(() => {});
		};
	}, []);
	const policyOf = useCallback(
		(appId: string, instanceId: string) =>
			getEntry(appId, instanceId)?.updates ?? fallback ?? "notify",
		[getEntry, fallback],
	);

	const latest = useRef(0);
	useEffect(() => {
		if (registryLoading || libraryLoading) return;
		const run = ++latest.current;
		const check = async () => {
			const next = new Map<string, Checked>();
			await eachLimited(entries, CHECKS, async (entry) => {
				const target = updateTarget(apps, entry);
				if (!target || run !== latest.current) return;
				const id = gameKey(entry.appId, entry.instanceId);
				const key = checkKey(entry);
				const before = checkedRef.current.get(id);
				if (before?.key === key && before.app === target.appData) {
					next.set(id, before);
					return;
				}
				try {
					const outdated = await findOutdated(target, entry);
					next.set(id, { key, app: target.appData, outdated });
				} catch (err) {
					console.warn(`Checking ${id} for updates failed:`, err);
				}
			});
			if (run !== latest.current) return;
			checkedRef.current = next;
			setChecked(next);
		};
		check();
	}, [apps, entries, registryLoading, libraryLoading]);

	// A game with something in the queue is being updated, repaired or moved
	const busy = useMemo(
		() =>
			new Set(
				downloadState.flatMap((item) =>
					isPending(item) ? [item.installDir] : [],
				),
			),
		[downloadState],
	);
	const updates = useMemo(
		() =>
			entries.flatMap((entry): GameUpdate[] => {
				const found = checked.get(gameKey(entry.appId, entry.instanceId));
				const target = updateTarget(apps, entry);
				return found?.outdated.length &&
					target &&
					!busy.has(entry.installPath) &&
					(entry.updates ?? fallback) !== "never"
					? [{ ...target, outdated: found.outdated }]
					: [];
			}),
		[apps, entries, checked, busy, fallback],
	);

	const start = useCallback(
		async (
			update: GameUpdate,
			isBlocked: (dir: string, executable: string) => Promise<boolean>,
		) => {
			const { appId, instanceId, appData, instanceData, outdated } = update;
			const params = { game: appData.name };
			try {
				// As it is now: the list may be a moment old
				const entry = getEntry(appId, instanceId);
				const os = entryVariant(entry);
				if (!entry || !os) return;
				// Updating overwrites files a running game has locked
				const executable = instanceExecutable(appData, instanceData, entry, os);
				if (executable && (await isBlocked(entry.installPath, executable)))
					return;
				await backupBefore(entry, "update");
				await updateInstance(update, entry, os, outdated, {
					getEntry,
					updateEntry,
					enqueue,
					onModError: (err) => {
						showError(err, { params });
					},
				});
			} catch (err) {
				await showError(err, { params });
			}
		},
		[getEntry, updateEntry, enqueue, showError, backupBefore],
	);

	const update = useCallback(
		(target: GameUpdate) =>
			start(target, (dir, executable) =>
				runningGuard(target.appId, target.instanceId, dir, executable),
			),
		[start, runningGuard],
	);
	const updateAll = useCallback(async () => {
		for (const target of updates)
			await start(target, (dir, executable) =>
				checkRunning(target.appId, target.instanceId, dir, executable).catch(
					() => false,
				),
			);
	}, [updates, start, checkRunning]);

	// Each update starts on its own once while the launcher runs: one that
	// failed or was cancelled waits for the player
	const started = useRef(new Set<string>());
	const told = useRef(new Set<string>());
	useEffect(() => {
		if (!fallback) return;
		const run = async () => {
			const news: GameUpdate[] = [];
			for (const target of updates) {
				const id = updateId(target);
				const own = unasked(target);
				if (
					policyOf(target.appId, target.instanceId) === "auto" &&
					own.length &&
					!started.current.has(id)
				) {
					// Never during a game: looked at again when it ends
					if (playing) continue;
					started.current.add(id);
					await start({ ...target, outdated: own }, (dir, executable) =>
						checkRunning(target.appId, target.instanceId, dir, executable),
					);
				} else if (!started.current.has(id) && !told.current.has(id)) {
					told.current.add(id);
					news.push(target);
				}
			}
			// With the launcher in front, the sidebar already says so
			if (news.length && !document.hasFocus())
				notify(
					t("updates.count", { count: news.length }),
					news.map(({ appData }) => appData.name).join(", "),
				);
		};
		run();
	}, [updates, fallback, policyOf, playing, start, checkRunning, t]);

	const value = useMemo(
		() => ({ updates, update, updateAll, policyOf }),
		[updates, update, updateAll, policyOf],
	);
	return <UpdatesContext value={value}>{children}</UpdatesContext>;
};

export const useUpdates = (): UpdatesManager => {
	const context = useContext(UpdatesContext);
	if (!context)
		throw new LauncherError(
			"errors.launcher.manager_not_found",
			"useUpdates must be used within UpdatesProvider",
		);
	return context;
};
