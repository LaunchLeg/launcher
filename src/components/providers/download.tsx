import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { useLocale, useTranslations } from "use-intl";
import { useAuth } from "#components/providers/auth.js";
import { useGuides } from "#components/providers/guide.js";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { useScripts } from "#components/providers/script.js";
import { useGamesFolderOf } from "#components/shell/tools.js";
import { LauncherError } from "#lib/core/errors.js";
import { useErrors } from "#lib/core/hooks.js";
import { loadQueue, saveQueue } from "#lib/data/queue.js";
import { holdSampling, setActivitySource } from "#lib/download/activity.js";
import { addToHistory, summarize } from "#lib/download/history.js";
import { DownloadQueue } from "#lib/download/queue.js";
import { keepQueueSaved, restoreQueue } from "#lib/download/saved.js";
import { queueFinished } from "#lib/download/whenDone.js";
import { toolGamesDir } from "#lib/instance/dirs.js";
import { localModsOf } from "#lib/mods/local.js";
import {
	getContinueDownloads,
	getDownloadHours,
} from "#lib/settings/preferences.js";
import { askBeforeQuitting } from "#lib/system/tray.js";
import {
	type DownloadItem,
	DownloadStatus,
	isPending,
} from "#schema/download.js";

interface DownloadManager {
	downloadState: DownloadItem[];
	/** See DownloadQueue.enqueue. */
	enqueue: DownloadQueue["enqueue"];
	/** See DownloadQueue.cancel. */
	cancel: DownloadQueue["cancel"];
	/** See DownloadQueue.retry. */
	retry: DownloadQueue["retry"];
	/** See DownloadQueue.cancelAndRemove. */
	cancelAndRemove: DownloadQueue["cancelAndRemove"];
	/** See DownloadQueue.restoreKept. */
	restoreKept: DownloadQueue["restoreKept"];
	/** See DownloadQueue.copy. */
	copy: DownloadQueue["copy"];
	/** See DownloadQueue.move. */
	move: DownloadQueue["move"];
	/** See DownloadQueue.isHeld. */
	isHeld: DownloadQueue["isHeld"];
	/** Pausing, the download hours and the order: see DownloadQueue. */
	pause: DownloadQueue["pause"];
	pauseAll: DownloadQueue["pauseAll"];
	resume: DownloadQueue["resume"];
	resumeAll: DownloadQueue["resumeAll"];
	isPaused: DownloadQueue["isPaused"];
	holdOf: DownloadQueue["holdOf"];
	moveGroup: DownloadQueue["moveGroup"];
	setHours: DownloadQueue["setHours"];
	waitsForHours: DownloadQueue["waitsForHours"];
	downloadNow: DownloadQueue["downloadNow"];
	/** What holds it back besides the user: see DownloadQueue. */
	heldBy: DownloadQueue["heldBy"];
	setPlaying: DownloadQueue["setPlaying"];
	setOnline: DownloadQueue["setOnline"];
}

const DownloadContext = createContext<DownloadManager | undefined>(undefined);

/**
 * Shares the download queue (lib/download/queue) with the pages, and hands it
 * what it needs from the other providers on every render.
 */
export const DownloadProvider = ({ children }: { children: ReactNode }) => {
	const { showError } = useErrors();
	const {
		entries,
		getEntry,
		addEntry,
		updateEntry,
		removeEntry,
		getAppSettings,
		loading,
	} = useLibrary();
	const {
		apps,
		toolOf,
		keptApp,
		isUnlisted,
		loading: registryLoading,
	} = useRegistry();
	const t = useTranslations();
	const { withAccount } = useAuth();
	const { runScript } = useScripts();
	const { showGuide } = useGuides();
	const gamesFolderOf = useGamesFolderOf();

	const [queue] = useState(() => new DownloadQueue());
	queue.setServices({
		entries,
		updateEntry,
		showError,
		t,
		withAccount,
		runScript,
		showGuide,
		gamesDir: async (appId) =>
			toolOf(appId) ? toolGamesDir(appId, getAppSettings(appId)) : undefined,
		toolGamesOf: async (appId, instanceId) => {
			const games = await gamesFolderOf(appId, undefined, instanceId);
			return games?.required ? games.dir : undefined;
		},
		onFinished: queueFinished,
		onEnded: ({ instanceId, installDir }, ended) => {
			const summary = summarize(ended);
			if (!summary) return;
			const { modIds, ...rest } = summary;
			const entry = entries.find((e) => e.installPath === installDir);
			const app = apps.find((a) => a.id === entry?.appId);
			addToHistory({
				...rest,
				at: new Date().toISOString(),
				game: entry?.appName ?? app?.name ?? instanceId,
				instance: entry?.instanceName,
				mods: modIds.map(
					(id) =>
						app?.mods?.find((mod) => mod.id === id)?.name ??
						(entry && localModsOf(entry).find((mod) => mod.id === id)?.name) ??
						id,
				),
			});
		},
	});
	const downloadState = useSyncExternalStore(
		queue.subscribe,
		queue.getSnapshot,
	);

	// The Downloads page's charts read the queue from here, and keep a
	// history while anything downloads (see lib/download/activity)
	setActivitySource(queue.getSnapshot);
	const active = downloadState.some(
		(item) => isPending(item) && !queue.holdOf(item),
	);
	useEffect(() => {
		if (!active) return;
		return holdSampling();
	}, [active]);
	const language = useLocale();
	// biome-ignore lint/correctness/useExhaustiveDependencies: the question is read in the current language, so it is set again in each new one
	useEffect(() => {
		askBeforeQuitting(active).catch((err) =>
			console.warn("Setting what to ask before quitting failed:", err),
		);
	}, [active, language]);

	// Once at the start: the hours downloads may run in, then what the last run
	// left. Nothing is saved before that is read, or it would be lost.
	const restored = useRef(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: once, with the library and the registries as they were loaded
	useEffect(() => {
		if (loading || registryLoading || restored.current) return;
		restored.current = true;
		const restore = async () => {
			const hours = await getDownloadHours();
			queue.setHours(hours.enabled ? hours : undefined);
			await restoreQueue(await loadQueue(), {
				apps,
				getEntry,
				addEntry,
				updateEntry,
				removeEntry,
				isUnlisted,
				enqueue: queue.enqueue,
				restoreKept: queue.restoreKept,
				keptApp,
				onError: (err) => {
					showError(err);
				},
				resume: await getContinueDownloads(),
			});
		};
		restore()
			// The file is as it was: saved over only once it could be read
			.then(() => keepQueueSaved(queue, saveQueue))
			.catch((err) => console.error("Restoring the queue failed:", err));
	}, [loading, registryLoading]);

	// What failed for a game that is gone since has nothing to retry
	useEffect(() => {
		if (loading) return;
		for (const item of downloadState)
			if (
				item.status === DownloadStatus.Failed &&
				!entries.some((entry) => entry.installPath === item.installDir)
			)
				queue.cancel(item.installDir);
	}, [queue, downloadState, entries, loading]);

	return (
		<DownloadContext
			value={{
				downloadState,
				enqueue: queue.enqueue,
				cancel: queue.cancel,
				retry: queue.retry,
				cancelAndRemove: queue.cancelAndRemove,
				restoreKept: queue.restoreKept,
				copy: queue.copy,
				move: queue.move,
				isHeld: queue.isHeld,
				pause: queue.pause,
				pauseAll: queue.pauseAll,
				resume: queue.resume,
				resumeAll: queue.resumeAll,
				isPaused: queue.isPaused,
				holdOf: queue.holdOf,
				moveGroup: queue.moveGroup,
				setHours: queue.setHours,
				waitsForHours: queue.waitsForHours,
				downloadNow: queue.downloadNow,
				heldBy: queue.heldBy,
				setPlaying: queue.setPlaying,
				setOnline: queue.setOnline,
			}}
		>
			{children}
		</DownloadContext>
	);
};

export const useDownload = () => {
	const context = useContext(DownloadContext);
	if (!context)
		throw new LauncherError(
			"errors.download.manager_not_found",
			"useDownload must be used within DownloadManager",
		);
	return context;
};
