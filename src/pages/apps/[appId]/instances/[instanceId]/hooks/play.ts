import { path } from "@tauri-apps/api";
import { exists } from "@tauri-apps/plugin-fs";
import { useRef, useState } from "react";
import { openStartFailed } from "#components/dialogs/startFailed.js";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import { useDeepLinks } from "#components/providers/links.js";
import { useRegistry } from "#components/providers/registry.js";
import { useRunning, useRunningGuard } from "#components/providers/running.js";
import { useSaves } from "#components/providers/saves.js";
import { useUpdates } from "#components/providers/updates.js";
import { useErrors } from "#lib/core/hooks.js";
import { updateInstance } from "#lib/instance/actions.js";
import { diskLookup, resolveExecutable } from "#lib/instance/executable.js";
import { ownFiles } from "#lib/instance/updates.js";
import { entryVariant } from "#lib/instance/variants.js";
import { type LaunchTarget, launchInstance } from "#lib/launch/instance.js";
import { scanRunning } from "#lib/launch/running.js";
import { instanceExecutable } from "#lib/mods/core.js";
import type { InstallFolder } from "#pages/apps/[appId]/instances/[instanceId]/hooks/folder.js";
import type { InstallCheck } from "#pages/apps/[appId]/instances/[instanceId]/hooks/installCheck.js";
import useModsOffer from "#pages/apps/[appId]/instances/[instanceId]/hooks/modsOffer.js";
import useNewerSaves from "#pages/apps/[appId]/instances/[instanceId]/hooks/newerSaves.js";
import useToolOffer from "#pages/apps/[appId]/instances/[instanceId]/hooks/toolOffer.js";
import useUmuOffer from "#pages/apps/[appId]/instances/[instanceId]/hooks/umuOffer.js";
import { type DownloadOptions, isPending } from "#schema/download.js";
import type { Os } from "#schema/registry.js";

interface PlayOptions extends LaunchTarget {
	folder: InstallFolder;
	install: InstallCheck;
	outdated: DownloadOptions[];
	// The variant shown
	variant: Os | undefined;
	// Launches without its page (see BackgroundLaunches): called in place of a
	// question only the page can ask
	onAsk?: () => void;
}

/** Launching, stopping and updating an installed instance. */
const usePlay = ({
	appId,
	instanceId,
	appData,
	instanceData,
	folder: { instanceDir, resolveInstallDir },
	install: { installed, detectedVariant, findExecutable, validateInstall },
	outdated,
	variant,
	onAsk,
}: PlayOptions) => {
	const { showError } = useErrors();
	const { tools } = useRegistry();
	const { downloadState, enqueue, isHeld, restoreKept } = useDownload();
	const library = useLibrary();
	const running = useRunning();
	const blockedByRunningGame = useRunningGuard();
	const { backupBefore } = useSaves();
	const { offerUmu, umuDialog } = useUmuOffer(onAsk);
	const { offerTool, toolDialog } = useToolOffer(onAsk);
	const { offerSaves, savesDialog } = useNewerSaves(appId, onAsk);
	const { askMods, modsDialog } = useModsOffer(onAsk);

	const { policyOf } = useUpdates();
	// A launch brings the game's newer files first
	const updatesFirst =
		policyOf(appId, instanceId) === "auto" && ownFiles(outdated).length > 0;

	// A launch or stop is in progress
	const [busy, setBusy] = useState(false);
	// A launch is under way; also guards launches a link starts
	const launching = useRef(false);
	// The same for the page: a launch may bring updates first, the tool's too
	const [preparing, setPreparing] = useState(false);
	// Some error messages name the game they are about
	const errorParams = { game: appData.name };

	const gameRunning = running.isRunning(appId, instanceId);
	// Also while one started elsewhere gets it ready
	const { isLaunching } = useDeepLinks();
	const gameStarting =
		preparing ||
		running.isStarting(appId, instanceId) ||
		(!onAsk && isLaunching(appId, instanceId));
	// Updating overwrites files a running game has locked
	const updateAvailable =
		installed && outdated.length > 0 && !gameRunning && !gameStarting;

	// What the Update button does. Scans for the game right before, like
	// every other action that overwrites its files.
	const startUpdate = async () => {
		if (launching.current || busy) return;
		setBusy(true);
		try {
			const entry = library.getEntry(appId, instanceId);
			const os = entryVariant(entry);
			const updateExecutable =
				os && instanceExecutable(appData, instanceData, entry, os);
			if (!entry || !os || !updateExecutable) return;
			if (
				await blockedByRunningGame(
					appId,
					instanceId,
					entry.installPath,
					updateExecutable,
				)
			)
				return;
			await backupBefore(entry, "update");
			await updateInstance(
				{ appId, instanceId, appData, instanceData },
				entry,
				os,
				outdated,
				{
					getEntry: library.getEntry,
					updateEntry: library.updateEntry,
					enqueue,
					priority: true,
					onModError: (err) => {
						showError(err, { params: errorParams });
					},
				},
			);
		} catch (err) {
			await showError(err, { params: errorParams });
		} finally {
			setBusy(false);
		}
	};

	// What the Launch button does. A link adds its own startup parameters
	// and wants to hear when the instance is not installed. Offline nothing
	// newer can come, so the game starts as it is rather than not at all.
	// Resolves true once it started, or the player was told why it ended.
	const startGame = async (
		linkArgs: string[] = [],
		fromLink = false,
		// Newer files first or not at all, whatever the game's settings say
		updates?: "first" | "none",
	): Promise<boolean> => {
		// One launch at a time, however many clicks or links ask for it
		if (launching.current || gameStarting) return false;
		// Its files are on the way to another folder
		if (instanceDir && isHeld(instanceDir)) {
			await showError("errors.download.folder_busy", { params: errorParams });
			return false;
		}
		let settled = false;
		launching.current = true;
		setPreparing(true);
		setBusy(true);
		try {
			const entry = library.getEntry(appId, instanceId);
			if (entry && !gameRunning && !(await offerSaves(entry))) return false;
			await launchInstance({
				appId,
				instanceId,
				appData,
				instanceData,
				variant,
				detectedVariant: () => detectedVariant.current,
				linkArgs,
				fromLink,
				withoutUpdates: updates === "none" || !navigator.onLine,
				leftUpdates: (appId, instanceId) =>
					updates === "first"
						? undefined
						: policyOf(appId, instanceId) === "auto"
							? "mods"
							: "all",
				library,
				validateInstall,
				resolveInstallDir,
				findExecutable: async (dir, os) =>
					(await findExecutable(dir, os, library.getEntry(appId, instanceId)))
						.file,
				blockedByRunningGame,
				backupSaves: (entry) =>
					backupBefore(entry, "update").catch(async (err) => {
						await showError(err, { params: errorParams });
					}),
				restoreKept,
				enqueue,
				offerUmu,
				askMods,
				running: {
					...running,
					markStarting: (...target) => {
						settled = true;
						running.markStarting(...target);
					},
				},
				showError,
				startFailed: (failure) => {
					settled = true;
					openStartFailed(failure);
				},
				tools: {
					list: tools,
					// The tool's program, when it is in its folder
					findProgram: async (tool, entry, dir, os) => {
						const instance = tool.instances[0];
						const { file } = await resolveExecutable(
							dir,
							tool,
							instance,
							entry,
							os,
							diskLookup(tool, instance),
						);
						return file && (await exists(await path.join(dir, file)))
							? file
							: undefined;
					},
					isRunning: async (dir, executable) =>
						(
							await scanRunning([{ key: "tool", dir, executable }]).catch(
								() => [],
							)
						).length > 0,
					isBusy: (dir) =>
						isHeld(dir) ||
						downloadState.some(
							(item) => item.installDir === dir && isPending(item),
						),
					install: (tool) => offerTool(tool, appData.name),
				},
			});
		} catch (err) {
			await showError(err, {
				defaultKey: "errors.launcher.launch_failed",
				params: errorParams,
			});
		} finally {
			launching.current = false;
			setPreparing(false);
			setBusy(false);
		}
		return settled;
	};

	const executable =
		variant &&
		instanceExecutable(
			appData,
			instanceData,
			library.getEntry(appId, instanceId),
			variant,
		);
	const stopGame = async () => {
		setBusy(true);
		try {
			const dir = await resolveInstallDir();
			if (!dir || !executable) return;
			await running.stop(appId, instanceId, dir, executable);
		} catch (err) {
			await showError(err, {
				defaultKey: "errors.launcher.stop_failed",
				params: errorParams,
			});
		} finally {
			setBusy(false);
		}
	};

	return {
		busy,
		setBusy,
		gameRunning,
		gameStarting,
		// Its first launch still gets the Steam Linux Runtime ready
		gamePreparing: gameRunning && running.isPreparing(appId, instanceId),
		updateAvailable,
		updatesFirst,
		startGame,
		stopGame,
		startUpdate,
		umuDialog,
		toolDialog,
		savesDialog,
		modsDialog,
	};
};

type Play = ReturnType<typeof usePlay>;

export type { Play };
export default usePlay;
