import { useEffect, useRef, useState } from "react";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { useRunningGuard } from "#components/providers/running.js";
import { useSaves } from "#components/providers/saves.js";
import { closeDialog, openDialog } from "#components/ui/dialog.js";
import { useErrors } from "#lib/core/hooks.js";
import { instanceFiles } from "#lib/instance/choices.js";
import { assertInstallDir } from "#lib/instance/dirs.js";
import {
	installFiles,
	installUpgrade,
	installWithMods,
} from "#lib/instance/install.js";
import { carriedMarks, folderKeep } from "#lib/instance/keep.js";
import { copyLimits, type SteamGame } from "#lib/instance/steamCopy.js";
import { isFreshFolder, stillOwnFolder } from "#lib/instance/unfinished.js";
import { entryExecutable, switchVersion } from "#lib/instance/uninstall.js";
import { entryVariant } from "#lib/instance/variants.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import {
	availableMods,
	enabledMods,
	installMods,
	modChoice,
	requirementsOf,
	sortByRequirements,
} from "#lib/mods/core.js";
import { agreedAtInstall } from "#lib/mods/launchConsent.js";
import {
	getInstallShortcuts,
	setInstallShortcuts,
} from "#lib/settings/preferences.js";
import {
	isShortcutPlace,
	type ShortcutPlace,
	useShortcutPlaces,
} from "#lib/system/shortcuts.js";
import { samePicks } from "#lib/tasks/resolve.js";
import { installTool } from "#lib/tools/install.js";
import {
	clearDownloadRequest,
	isDownloadRequested,
} from "#pages/apps/[appId]/instances/[instanceId]/components/registryPicker.js";
import { REQUIRED_MOD_DIALOG } from "#pages/apps/[appId]/instances/[instanceId]/components/requiredMods.js";
import type { DownloadEstimate } from "#pages/apps/[appId]/instances/[instanceId]/hooks/estimate.js";
import type { InstallFolder } from "#pages/apps/[appId]/instances/[instanceId]/hooks/folder.js";
import type { InstallCheck } from "#pages/apps/[appId]/instances/[instanceId]/hooks/installCheck.js";
import type { ModPicks } from "#pages/apps/[appId]/instances/[instanceId]/hooks/modPicks.js";
import type { PickState } from "#pages/apps/[appId]/instances/[instanceId]/hooks/pickState.js";
import type { InstallSpace } from "#pages/apps/[appId]/instances/[instanceId]/hooks/space.js";
import type { GameTools } from "#pages/apps/[appId]/instances/[instanceId]/hooks/tools.js";
import type { Variants } from "#pages/apps/[appId]/instances/[instanceId]/hooks/variant.js";
import { isPending } from "#schema/download.js";

interface StartInstallOptions extends LaunchTarget {
	folder: InstallFolder;
	install: InstallCheck;
	space: InstallSpace;
	pickState: PickState;
	tools: GameTools;
	variants: Variants;
	mods: ModPicks;
	estimate: DownloadEstimate;
	setBusy: (busy: boolean) => void;
}

/** Opening the install dialog, and what its button and the mods' one do. */
const useStartInstall = ({
	appId,
	instanceId,
	appData,
	instanceData,
	folder: {
		instanceDir: shownDir,
		setInstanceDir,
		folderTool,
		resolveDownloadDir,
	},
	install: { validateInstall },
	space: { replaced },
	pickState: { addonPicks, modOptions, pickedTool, withTool },
	tools: { missingTool },
	variants: { variant, choicePicks },
	mods: { picks, recordPicks, steamDownloadsFor, otherDownloadsFor },
	estimate,
	setBusy,
}: StartInstallOptions) => {
	const { showError } = useErrors();
	const { keptApp } = useRegistry();
	const { downloadState, enqueue, copy, isHeld } = useDownload();
	const library = useLibrary();
	const blockedByRunningGame = useRunningGuard();
	const { backupBefore } = useSaves();
	// Some error messages name the game they are about
	const errorParams = { game: appData.name };

	// Where the download dialog puts shortcuts, as last picked
	const places = useShortcutPlaces();
	const [shortcuts, setShortcuts] = useState<ShortcutPlace[]>([]);
	useEffect(() => {
		getInstallShortcuts()
			.then((saved) => setShortcuts(saved.filter(isShortcutPlace)))
			.catch(() => {});
	}, []);
	const changeShortcuts = (places: ShortcutPlace[]) => {
		setShortcuts(places);
		setInstallShortcuts(places).catch((err) => showError(err));
	};

	const openDownload = async () => {
		if (!variant) return;
		estimate.reset();
		const dir = await resolveDownloadDir();
		if (!dir) return;
		setInstanceDir(dir);
		openDialog("download-dialog");
		// A dialog focuses its first control: the arrow keys should go on from
		// the radio that is picked, and a field nobody asked for stays unmarked
		(
			document.querySelector<HTMLElement>(
				'#download-dialog input[type="radio"]:checked',
			) ?? document.getElementById("download-dialog")
		)?.focus();
		estimate.loadSizes(otherDownloadsFor(variant));
		await estimate.loadManifests(steamDownloadsFor(variant));
	};

	// The registry was switched in another registry's download dialog: goes on
	// in this one's, unless the files turn out to be there
	const openDownloadRef = useRef(openDownload);
	openDownloadRef.current = openDownload;
	// biome-ignore lint/correctness/useExhaustiveDependencies: once per page, with the functions of its first render
	useEffect(() => {
		if (library.loading || !isDownloadRequested(appId)) return;
		let live = true;
		validateInstall()
			.then(async (found) => {
				if (!live) return;
				clearDownloadRequest();
				if (!found) await openDownloadRef.current();
			})
			.catch((err) => console.warn("Going on with the download failed:", err));
		return () => {
			live = false;
		};
	}, [appId, library.loading]);

	// What the download dialog's button does: records where the instance
	// goes, then queues it and the mods that install along with it. With
	// `steam`, the files Steam has go into the folder first.
	const startDownload = async (steam?: SteamGame) => {
		closeDialog("download-dialog");
		// A tool that requires its games folder finds the game only there
		const instanceDir = folderTool ? await resolveDownloadDir() : shownDir;
		if (!instanceDir || !variant) return;
		setInstanceDir(instanceDir);
		// Made once the game is there, so a shortcut never starts a game
		// that isn't
		const newShortcuts = shortcuts.filter((place) => places.includes(place));
		const isNew = !library.getEntry(appId, instanceId);
		try {
			assertInstallDir(instanceDir);
			// Record the chosen location in the library before downloading,
			// so detection/launch target the same dir from now on.
			const existing = library.getEntry(appId, instanceId);
			const freshFolder =
				stillOwnFolder(existing, instanceDir) ||
				(await isFreshFolder(instanceDir));
			// The user agreed to it in the dialog: the installed version goes
			// first, and the files the game keeps come along
			const carried = replaced.length
				? await switchVersion(appData, replaced, instanceDir, {
						entries: library.entries,
						removeEntry: library.removeEntry,
						backupSaves: (entry) => backupBefore(entry, "uninstall"),
						busy: (dir) =>
							isHeld(dir) ||
							downloadState.some(
								(item) => item.installDir === dir && isPending(item),
							),
						blockedByRunningGame: (entry) =>
							blockedByRunningGame(
								entry.appId,
								entry.instanceId,
								entry.installPath,
								entryExecutable(appData, entry),
							),
					})
				: [];
			if (!carried) return;
			// The player's files from the old version: the folder is never one
			// a cancel may delete, and the new version's patches leave them be
			const createdFolder = (freshFolder && !carried.length) || undefined;
			// Goes on replacing the files of a delisted version (see
			// lib/instance/upgrade), while it is in their folder
			const replaces =
				existing?.installPath === instanceDir ? existing.replaces : undefined;
			const keptPatched = carried.length
				? carriedMarks(carried)
				: replaces && existing?.keptPatched;
			const moved =
				!!existing &&
				(existing.installPath !== instanceDir ||
					entryVariant(existing) !== variant ||
					!samePicks(existing.choices, choicePicks));
			if (!existing) {
				await library.addEntry({
					appId,
					instanceId,
					appName: appData.name,
					instanceName: instanceData.name,
					os: variant,
					choices: choicePicks,
					installPath: instanceDir,
					status: "incomplete",
					createdFolder,
					keptPatched,
					tool: pickedTool,
					addedAt: new Date().toISOString(),
				});
			} else
				await library.updateEntry(appId, instanceId, {
					// Another folder, system or source: what was
					// recorded about the old files no longer holds
					...(moved && {
						installPath: instanceDir,
						os: variant,
						choices: choicePicks,
						// Found in other files; looked for again in these
						executable: undefined,
					}),
					// Not installed, so the checksum records describe
					// files that are gone (or in another folder)
					checksums: undefined,
					status: "incomplete",
					createdFolder,
					keptPatched,
					replaces,
					...(pickedTool && { tool: pickedTool }),
				});
			await recordPicks(addonPicks, modOptions);
			// The launch mods it has now come with it: not asked about again
			const agreedMods = await agreedAtInstall(
				appData,
				instanceData,
				library.getEntry(appId, instanceId),
				variant,
			);
			await library.updateEntry(appId, instanceId, { agreedMods });
		} catch (err) {
			await showError(err, { params: errorParams });
			return;
		}
		if (steam) {
			try {
				await copy({
					appId,
					instanceId,
					steamAppId: steam.appId,
					from: steam.dir,
					to: instanceDir,
					...copyLimits(
						steam,
						appData,
						instanceFiles(instanceData, variant, choicePicks),
						steamDownloadsFor(variant),
					),
				});
			} catch {
				// Reported by the queue; nothing of it is there
				if (isNew)
					await library
						.removeEntry(appId, instanceId)
						.catch((err) => console.warn("Forgetting the copy failed:", err));
				return;
			}
		}
		// The tool it opens in, when picked: on its own, so the game
		// installs whether or not the tool does
		if (missingTool && withTool)
			installTool(missingTool, { ...library, enqueue }).catch((err) =>
				showError(err, { params: { tool: missingTool.name } }),
			);
		// The instance itself, then the mods that install along with
		// it, each on its own so a failed one is not recorded as
		// installed. Failures are reported by the download manager.
		const target = { appId, instanceId, appData, instanceData };
		const place = {
			installPath: instanceDir,
			choices: choicePicks,
			os: variant,
		};
		const deps = {
			getEntry: library.getEntry,
			addEntry: library.addEntry,
			updateEntry: library.updateEntry,
			removeEntry: library.removeEntry,
			enqueue,
			keptApp,
			onError: (err: unknown) => {
				showError(err, { params: errorParams });
			},
		};
		const options = {
			place,
			shortcuts: newShortcuts,
			manifests: estimate.manifestData,
			// The ones read so far: a queued download shows its size
			sizes: Object.fromEntries(
				Object.entries(estimate.probedSizes).flatMap(([key, size]) =>
					size ? [[key, size.download]] : [],
				),
			),
		};
		if (library.getEntry(appId, instanceId)?.replaces) {
			installUpgrade(target, options, deps);
			return;
		}
		installFiles(target, options, deps);
		installWithMods(
			enabledMods(
				appData,
				instanceData,
				library.getEntry(appId, instanceId),
				variant,
				"install",
			),
			target,
			place,
			deps,
		);
	};

	// What the required-mod dialog's button does: records the picks and
	// installs the picked mods with what they need. The install check runs
	// again once their files arrived.
	const installRequired = async () => {
		const entry = library.getEntry(appId, instanceId);
		const os = entryVariant(entry);
		if (!entry || !os) return;
		setBusy(true);
		try {
			// Of the picks, only those of the mods installed here: the rest are
			// the install dialog's
			const ofPicked = <T>(byMod: Record<string, T>) =>
				Object.fromEntries(
					Object.entries(byMod).filter(([id]) =>
						Object.values(picks).includes(id),
					),
				);
			await recordPicks(
				{ changes: {}, versions: ofPicked(addonPicks.versions) },
				ofPicked(modOptions),
			);
			const offered = availableMods(appData, instanceData, os);
			const picked = offered.filter((mod) =>
				Object.values(picks).includes(mod.id),
			);
			closeDialog(REQUIRED_MOD_DIALOG);
			installMods(
				sortByRequirements([
					...picked,
					...picked.flatMap((mod) => requirementsOf(mod, offered)),
				]),
				instanceId,
				entry.installPath,
				os,
				{
					appId,
					enqueue,
					keep: folderKeep(appData),
					getEntry: () => library.getEntry(appId, instanceId),
					setModChoice: (modId, on) =>
						library.updateEntry(appId, instanceId, modChoice(modId, on)),
				},
			).catch(() => {});
		} catch (err) {
			await showError(err, { params: errorParams });
		} finally {
			setBusy(false);
		}
	};

	return {
		shortcuts,
		changeShortcuts,
		openDownload,
		startDownload,
		installRequired,
	};
};

type StartInstall = ReturnType<typeof useStartInstall>;

export type { StartInstall };
export default useStartInstall;
