import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { useRunningGuard } from "#components/providers/running.js";
import { useSaves } from "#components/providers/saves.js";
import {
	fullscreenHref,
	useInFullscreen,
} from "#components/shell/fullscreen.js";
import { closeDialog, openDialog } from "#components/ui/dialog.js";
import { useErrors } from "#lib/core/hooks.js";
import { pickChoices } from "#lib/instance/choices.js";
import { installUpgrade } from "#lib/instance/install.js";
import { entryExecutable } from "#lib/instance/uninstall.js";
import {
	beginUpgrade,
	newerVersion,
	upgradeOptions,
} from "#lib/instance/upgrade.js";
import { entryVariant } from "#lib/instance/variants.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import { type ShortcutPlace, shortcutPlaces } from "#lib/system/shortcuts.js";
import { isPending } from "#schema/download.js";
import type { InstanceDetails } from "#schema/registry.js";

const UPGRADE_DIALOG = "upgrade-dialog";

/**
 * Going from an installed version its registry no longer lists to one it
 * does, in the same folder (see lib/instance/upgrade), and whether the game
 * has a newer version than the ones installed.
 */
const useUpgrade = ({
	appId,
	instanceId,
	appData,
	instanceData,
}: LaunchTarget) => {
	const library = useLibrary();
	const { isUnlisted, keptApp } = useRegistry();
	const { downloadState, enqueue, cancel, isHeld } = useDownload();
	const { backupBefore } = useSaves();
	const blockedByRunningGame = useRunningGuard();
	const { showError } = useErrors();
	const [, setLocation] = useLocation();
	const inFullscreen = useInFullscreen();
	const [picked, setPicked] = useState<string>();
	const [busy, setBusy] = useState(false);

	const entry = library.getEntry(appId, instanceId);
	const delisted = isUnlisted(appId, instanceId);
	const options = entry
		? upgradeOptions(appData, entry, library.entries, isUnlisted)
		: [];
	// With several, the player picks
	const next =
		options.length === 1
			? options[0]
			: options.find(({ version }) => version === picked);

	// The version the page shows, for when a download ends much later
	const shown = useRef<string | undefined>(instanceId);
	useEffect(() => {
		shown.current = instanceId;
		return () => {
			shown.current = undefined;
		};
	}, [instanceId]);
	const show = (version: string) =>
		setLocation(
			inFullscreen
				? fullscreenHref(appId, version)
				: `~/apps/${appId}/instances/${version}`,
		);

	const ask = () => {
		setPicked(undefined);
		openDialog(UPGRADE_DIALOG);
	};

	const replaceWith = async (next: InstanceDetails) => {
		const old = library.getEntry(appId, instanceId);
		const os = entryVariant(old);
		if (!old || !os) return;
		const onError = (err: unknown) => {
			showError(err, { params: { game: appData.name } });
		};
		let shortcuts: ShortcutPlace[];
		try {
			shortcuts = await shortcutPlaces(appData, instanceData).catch((err) => {
				console.warn("Looking for the shortcuts failed:", err);
				return [];
			});
			const added = await beginUpgrade(appData, old, next, {
				getEntry: library.getEntry,
				addEntry: library.addEntry,
				removeEntry: library.removeEntry,
				savesFolder: library.getAppSettings(appId).savesFolder,
				busy: (dir) =>
					isHeld(dir) ||
					downloadState.some(
						(item) => item.installDir === dir && isPending(item),
					),
				blockedByRunningGame: () =>
					blockedByRunningGame(
						appId,
						instanceId,
						old.installPath,
						entryExecutable(appData, old),
					),
				backupSaves: () => backupBefore(old, "update"),
				cancel,
				onAdded: () => show(next.version),
			});
			if (!added) return;
		} catch (err) {
			show(instanceId);
			onError(err);
			return;
		}
		const done = installUpgrade(
			{ appId, instanceId: next.version, appData, instanceData: next },
			{
				place: {
					installPath: old.installPath,
					choices: pickChoices(next, os, old.choices),
					os,
				},
				shortcuts,
			},
			{
				getEntry: library.getEntry,
				addEntry: library.addEntry,
				updateEntry: library.updateEntry,
				removeEntry: library.removeEntry,
				enqueue,
				keptApp,
				onError,
			},
		);
		// Back to the old version when it was put back
		done.then((there) => {
			if (
				!there &&
				shown.current === next.version &&
				library.getEntry(appId, instanceId)
			)
				show(instanceId);
		});
	};

	const confirm = async () => {
		if (!next || busy) return;
		closeDialog(UPGRADE_DIALOG);
		setBusy(true);
		try {
			await replaceWith(next);
		} finally {
			setBusy(false);
		}
	};

	return {
		delisted,
		folder: entry?.installPath,
		options,
		next,
		pick: setPicked,
		ask,
		confirm,
		busy,
		newer: newerVersion(appData, library.entries, isUnlisted),
	};
};

type Upgrade = ReturnType<typeof useUpgrade>;

export type { Upgrade };
export { UPGRADE_DIALOG };
export default useUpgrade;
