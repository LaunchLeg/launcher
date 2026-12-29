import { useCallback, useEffect, useRef } from "react";
import { useCloud } from "#components/providers/cloud.js";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { useRunning } from "#components/providers/running.js";
import { toLauncherError } from "#lib/core/errors.js";
import { useErrors } from "#lib/core/hooks.js";
import {
	type BackupReason,
	backsUpOnChange,
	backsUpOnExit,
	backupSaves,
	savesRequest,
} from "#lib/instance/saves.js";
import { launchTarget } from "#lib/tools/target.js";
import type { LibraryEntry } from "#schema/library.js";

// How long after a game ends its saves are backed up: some write them last
const SESSION_DELAY = 4000;

/** Backs up the saves of installed games, as each game's settings say. */
export const useSaves = () => {
	const { apps, tools } = useRegistry();
	const { entries, getAppSettings } = useLibrary();

	/** What there is to back up of a game; undefined when nothing says. */
	const requestFor = useCallback(
		(entry: LibraryEntry) => {
			const app = apps.find(({ id }) => id === entry.appId);
			const instance = app?.instances.find(
				({ version }) => version === entry.instanceId,
			);
			return (
				app &&
				savesRequest(
					app,
					entry,
					getAppSettings(entry.appId),
					instance && launchTarget(app, instance, entry, tools, entries),
				)
			);
		},
		[apps, tools, entries, getAppSettings],
	);

	/**
	 * Before a game's files change or go: rejects when its saves could not be
	 * backed up. Does nothing when the player turned it off.
	 */
	const backupBefore = useCallback(
		async (entry: LibraryEntry, reason: BackupReason) => {
			const settings = getAppSettings(entry.appId);
			if (!backsUpOnChange(settings)) return;
			const request = requestFor(entry);
			if (request) await backupSaves(request, reason, settings);
		},
		[requestFor, getAppSettings],
	);

	return { requestFor, backupBefore };
};

/** Backs saves up after each time a game was played, where that is on. */
export const SessionBackups = () => {
	const { entries, getAppSettings } = useLibrary();
	const { isRunning } = useRunning();
	const { requestFor } = useSaves();
	const { showError } = useErrors();
	const { savesOn } = useCloud();
	const playing = useRef(new Map<string, LibraryEntry>());
	const latest = useRef({ requestFor, getAppSettings, showError, savesOn });
	latest.current = { requestFor, getAppSettings, showError, savesOn };

	useEffect(() => {
		const now = new Map(
			entries
				.filter((entry) => isRunning(entry.appId, entry.instanceId))
				.map((entry) => [`${entry.appId}/${entry.instanceId}`, entry]),
		);
		for (const [key, entry] of playing.current) {
			if (now.has(key)) continue;
			// Not cleared: a second game that ends doesn't stop the first's
			window.setTimeout(() => {
				const { requestFor, getAppSettings, showError, savesOn } =
					latest.current;
				const settings = getAppSettings(entry.appId);
				const request = backsUpOnExit(settings, savesOn) && requestFor(entry);
				if (!request) return;
				backupSaves(request, "session", settings).catch((err) => {
					// Started again meanwhile: the next end counts
					if (toLauncherError(err).key !== "errors.launcher.already_running")
						showError(err);
				});
			}, SESSION_DELAY);
		}
		playing.current = now;
	}, [entries, isRunning]);

	return null;
};
