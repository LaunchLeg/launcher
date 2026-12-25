import { useEffect, useState } from "react";
import { navigate } from "wouter/use-browser-location";
import { useDownload } from "#components/providers/download.js";
import { useAppSettings, useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { useSaves } from "#components/providers/saves.js";
import { useGamesFolderOf } from "#components/shell/tools.js";
import { useErrors } from "#lib/core/hooks.js";
import { verifyInstance } from "#lib/instance/actions.js";
import { isSupportedInstance } from "#lib/instance/choices.js";
import { assertInstallDir, instanceInstallDir } from "#lib/instance/dirs.js";
import type { BackupReason } from "#lib/instance/saves.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import { usePreferences } from "#lib/settings/preferences.js";
import type { LibraryEntry } from "#schema/library.js";
import type { Os } from "#schema/registry.js";

/**
 * Where a new install of an instance would go (see lib/instance/dirs), and
 * the games folder it has to be in when its tool requires that. Empty until
 * known.
 */
const useDefaultInstallPath = (
	appId: string,
	instanceId: string,
): { path: string; gamesDir?: string } => {
	const { settings: appSettings } = useAppSettings(appId);
	const preferences = usePreferences();
	const [found, setFound] = useState<{ path: string; gamesDir?: string }>({
		path: "",
	});
	const gamesFolderOf = useGamesFolderOf();
	useEffect(() => {
		if (!preferences.ready) return;
		gamesFolderOf(appId, preferences.storage, instanceId)
			.then(async (games) => {
				const gamesDir = games?.required ? games.dir : undefined;
				const path = await instanceInstallDir(
					appId,
					instanceId,
					appSettings,
					undefined,
					preferences.storage,
					games,
				);
				// The same again changes nothing
				setFound((last) =>
					last.path === path && last.gamesDir === gamesDir
						? last
						: { path, gamesDir },
				);
			})
			.catch((err) => console.warn("Finding the install folder failed:", err));
	}, [
		appSettings,
		preferences.ready,
		preferences.storage,
		appId,
		instanceId,
		gamesFolderOf,
	]);

	return found;
};

/** What changes an instance's files, or checks that they may change. */
const useGameFiles = ({
	appId,
	instanceId,
	appData,
	instanceData,
}: LaunchTarget) => {
	const { showError } = useErrors();
	const { getEntry, updateEntry } = useLibrary();
	const { enqueue } = useDownload();
	const { backupBefore } = useSaves();
	// Nothing to check its files against
	const delisted = useRegistry().isUnlisted(appId, instanceId);

	// Backs the saves up first, where the game's settings say so. Without a
	// backup the files stay as they are: false, and shown why.
	const savesKept = (kept: LibraryEntry, reason: BackupReason) =>
		backupBefore(kept, reason).then(
			() => true,
			async (err) => {
				await showError(err);
				return false;
			},
		);

	const validDir = (dir: string) => {
		try {
			assertInstallDir(dir);
			return true;
		} catch (err) {
			showError(err);
			return false;
		}
	};

	// It uses a task this launcher doesn't know: verifying asks for an update
	const supported = isSupportedInstance(appData, instanceData);

	// See verifyInstance; the progress shows on the instance page
	const startVerify = (target: LibraryEntry, os: Os) => {
		if (!supported || delisted) return;
		verifyInstance({ appId, instanceId, appData, instanceData }, target, os, {
			getEntry,
			updateEntry,
			enqueue,
		});
		navigate(`/apps/${appId}/instances/${instanceId}`);
	};

	return { supported, delisted, savesKept, validDir, startVerify };
};

type GameFiles = ReturnType<typeof useGameFiles>;

export type { GameFiles };
export { useDefaultInstallPath, useGameFiles };
