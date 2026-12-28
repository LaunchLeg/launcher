import { useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { canPause } from "#components/download/state.js";
import { useDownload } from "#components/providers/download.js";
import { useLibraryGames } from "#components/providers/libraryGames.js";
import { useDeepLinks } from "#components/providers/links.js";
import { sortLibrary } from "#lib/library/catalog.js";
import {
	showTaskbarProgress,
	type TaskbarProgress,
	taskbarProgress,
} from "#lib/system/taskbar.js";
import {
	launchedFromTray,
	onTrayItem,
	setTrayItems,
	type TrayItem,
} from "#lib/system/tray.js";
import { DownloadStatus, isPending } from "#schema/download.js";

const GAMES = 5;

/**
 * The tray icon's menu: the games played last, to launch, and pausing or
 * resuming the downloads. The icon is there from the start when the launcher
 * runs in the background (src-tauri/src/system/background.rs).
 */
const TrayMenu = () => {
	const t = useTranslations();
	const language = useLocale();
	const { games, downloads, isInstalled, isPlaying } = useLibraryGames();
	const { downloadState, isPaused, pauseAll, resumeAll } = useDownload();
	const { requestLaunch } = useDeepLinks();

	const recent = sortLibrary(games, "played")
		.filter(
			({ app, instanceId, lastLaunched }) =>
				lastLaunched &&
				isInstalled(app.id, instanceId) &&
				!isPlaying(app.id) &&
				!downloads.has(app.id),
		)
		.slice(0, GAMES);
	const pending = downloadState.filter(isPending);
	const pausable = canPause(
		pending.filter((item) => !isPaused(item.installDir)),
	);
	const paused = pending.some((item) => isPaused(item.installDir));
	const items: TrayItem[][] = [
		recent.map(({ app, instanceId }) => ({
			label: t("palette.launch", { name: app.name }),
			action: { do: "launch", appId: app.id, instanceId },
		})),
		[
			...(pausable
				? [{ label: t("palette.pause"), action: { do: "pause" as const } }]
				: []),
			...(paused
				? [{ label: t("palette.resume"), action: { do: "resume" as const } }]
				: []),
		],
	];
	// The queue moves many times a second; the menu only when it reads otherwise
	const key = JSON.stringify(items);
	const shown = useMemo<TrayItem[][]>(() => JSON.parse(key), [key]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: Open and Quit are read in the current language, so the menu is set again in each new one
	useEffect(() => {
		setTrayItems(shown).catch((err) =>
			console.warn("Updating the tray icon failed:", err),
		);
	}, [shown, language]);

	useEffect(
		() =>
			onTrayItem((action) => {
				if (action.do === "launch") {
					launchedFromTray();
					requestLaunch(action.appId, action.instanceId);
				} else if (action.do === "pause") pauseAll();
				else resumeAll();
			}),
		[pauseAll, resumeAll, requestLaunch],
	);

	return null;
};

/** How far the downloads are, on the launcher's icon in the taskbar. */
const Taskbar = () => {
	const { downloadState, holdOf } = useDownload();
	// The failures there were when the window was last looked at
	const seen = useRef(new Set<string>());
	const [, look] = useState(0);
	const failed = downloadState
		.filter((item) => item.status === DownloadStatus.Failed && item.error)
		.map((item) => item.id);
	if (document.hasFocus()) seen.current = new Set(failed);
	const { status, progress } = taskbarProgress(
		downloadState,
		holdOf,
		failed.some((id) => !seen.current.has(id)),
	);
	const last = useRef<TaskbarProgress>({ status });
	last.current = { status, progress };

	useEffect(() => {
		const show = () =>
			showTaskbarProgress(last.current).catch((err) =>
				console.warn("Showing the progress in the taskbar failed:", err),
			);
		// A window that was hidden comes back with a new icon
		const onFocus = () => {
			look((n) => n + 1);
			show();
		};
		window.addEventListener("focus", onFocus);
		return () => window.removeEventListener("focus", onFocus);
	}, []);
	useEffect(() => {
		showTaskbarProgress({ status, progress }).catch((err) =>
			console.warn("Showing the progress in the taskbar failed:", err),
		);
	}, [status, progress]);
	return null;
};

export { Taskbar, TrayMenu };
