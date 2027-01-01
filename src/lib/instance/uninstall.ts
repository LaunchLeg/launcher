import { join } from "@tauri-apps/api/path";
import { exists } from "@tauri-apps/plugin-fs";
import { invokeCommand, LauncherError } from "#lib/core/errors.js";
import { checkDiskSpace, type DiskSpace } from "#lib/core/utils.js";
import { uninstallInstance } from "#lib/instance/dirs.js";
import { entryVariant } from "#lib/instance/variants.js";
import { entryVersion } from "#lib/library/renamed.js";
import { instanceExecutable } from "#lib/mods/core.js";
import { modFilesRunner } from "#lib/mods/files.js";
import { removeShortcuts } from "#lib/system/shortcuts.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails } from "#schema/registry.js";

/*
 * Uninstalling an instance: its folder, its library entry and its
 * shortcuts. Also what installing another version of an app with
 * `singleInstance` does first.
 */

const instanceOf = (app: AppDetails, entry: LibraryEntry) =>
	app.instances.find((listed) => listed.version === entry.instanceId);

/**
 * The file an installed instance starts, for its installed variant; empty
 * when its version is gone from the registry.
 */
const entryExecutable = (app: AppDetails, entry: LibraryEntry): string => {
	const instance = instanceOf(app, entry);
	const os = entryVariant(entry);
	return (instance && os && instanceExecutable(app, instance, entry, os)) || "";
};

interface UninstallDeps {
	// Every library entry, so a folder holding another one is never deleted
	entries: readonly LibraryEntry[];
	removeEntry: (appId: string, instanceId: string) => Promise<void>;
}

/**
 * Deletes an installed instance's folder (never of a game the player added),
 * then forgets it and removes its shortcuts. Without `force`, a folder without
 * the game's executable is refused (errors.launcher.uninstall_not_game), as it
 * may be one the user picked by mistake; nothing changes then. `protect` lists
 * more folders that must not go with it.
 */
const uninstallEntry = async (
	app: AppDetails,
	entry: LibraryEntry,
	{ entries, removeEntry }: UninstallDeps,
	{ force = false, protect = [] }: { force?: boolean; protect?: string[] } = {},
) => {
	const instance = instanceOf(app, entry);
	// A game the player added: its files are theirs
	if (entry.own) {
		await removeEntry(entry.appId, entry.instanceId);
		await removeShortcuts(app, { version: entry.instanceId, tasks: [] }).catch(
			(err) => console.warn("Removing the shortcuts failed:", err),
		);
		return;
	}
	await uninstallInstance(entry.installPath, entryExecutable(app, entry), {
		force,
		appId: entry.appId,
		keep: [
			...entries
				.filter(
					(e) => e.appId !== entry.appId || e.instanceId !== entry.instanceId,
				)
				.map((e) => e.installPath),
			...protect,
		],
	});
	await removeEntry(entry.appId, entry.instanceId);
	await modFilesRunner
		.update(
			{
				appId: entry.appId,
				instanceId: entry.instanceId,
				dir: entry.installPath,
			},
			{ type: "forget" },
		)
		.catch((err) => console.warn("Forgetting the mods' files failed:", err));
	// They would start a game that is gone
	if (instance)
		await removeShortcuts(app, instance).catch((err) =>
			console.warn("Removing the shortcuts failed:", err),
		);
};

/**
 * The installed instances that installing `instanceId` of an app with
 * `singleInstance` removes first: the app's others. None for other apps.
 */
const replacedEntries = (
	app: Pick<AppDetails, "id" | "singleInstance">,
	entries: readonly LibraryEntry[],
	instanceId: string,
): LibraryEntry[] =>
	app.singleInstance
		? entries.filter((e) => e.appId === app.id && e.instanceId !== instanceId)
		: [];

const SWITCH_BUSY = "errors.launcher.switch_busy";
const SWITCH_SAME_FOLDER = "errors.launcher.switch_same_folder";
const SWITCH_NOT_GAME = "errors.launcher.switch_not_game";

// A path compared as a folder, whatever slashes and case it is written in
const folderKey = (path: string) =>
	`${path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()}/`;

/** Whether one folder is the other, or inside it. */
const overlaps = (a: string, b: string) =>
	folderKey(a).startsWith(folderKey(b)) ||
	folderKey(b).startsWith(folderKey(a));

interface SwitchDeps extends UninstallDeps {
	// Backs an installed one's saves up before it goes; its failure stops all
	backupSaves?: (entry: LibraryEntry) => Promise<void>;
	// Whether anything still goes into the folder or moves it
	busy: (installDir: string) => boolean;
	// Shows why and returns true when the instance's game is running
	blockedByRunningGame: (entry: LibraryEntry) => Promise<boolean>;
	// Copies the kept files into the new folder (files::keep::carry), and
	// resolves with them
	carry?: (from: string, to: string, patterns: string[]) => Promise<string[]>;
	// Whether the instance's game is in its folder
	hasGame?: (entry: LibraryEntry, executable: string) => Promise<boolean>;
}

/**
 * Makes room for another version of an app with `singleInstance`, once the
 * user agreed to it: each installed one (`replaced`) is checked first, then
 * the files the app keeps go along to `installDir`, and the old folder is
 * deleted. Resolves with the files carried, as paths from the folder, or
 * undefined when a running game stops it, which was shown already; rejects
 * when another reason does. Nothing is carried or deleted before every
 * installed one was checked, a folder without the game included.
 */
const switchVersion = async (
	app: AppDetails,
	replaced: readonly LibraryEntry[],
	installDir: string,
	deps: SwitchDeps,
): Promise<string[] | undefined> => {
	const hasGame =
		deps.hasGame ??
		(async (entry: LibraryEntry, executable: string) =>
			!!executable &&
			(await exists(await join(entry.installPath, executable))));
	for (const entry of replaced) {
		if (overlaps(entry.installPath, installDir))
			throw new LauncherError(
				SWITCH_SAME_FOLDER,
				"The new version would go into the folder being removed",
			);
		if (deps.busy(entry.installPath))
			throw new LauncherError(
				SWITCH_BUSY,
				"The installed version is still downloading",
			);
		if (!(await hasGame(entry, entryExecutable(app, entry))))
			throw new LauncherError(
				SWITCH_NOT_GAME,
				"The installed version's folder doesn't hold the game",
				{ version: instanceOf(app, entry)?.name ?? entryVersion(entry) },
			);
		if (await deps.blockedByRunningGame(entry)) return undefined;
	}
	const carry =
		deps.carry ??
		((from: string, to: string, patterns: string[]) =>
			invokeCommand<string[]>("carry_kept", { from, to, patterns }));
	for (const entry of replaced) await deps.backupSaves?.(entry);
	const carried = new Set<string>();
	for (const entry of replaced) {
		if (app.keep?.length)
			for (const path of await carry(entry.installPath, installDir, app.keep))
				carried.add(path);
		await uninstallEntry(app, entry, deps, { protect: [installDir] });
	}
	return [...carried];
};

// Two folders are on one disk when it reads the same from both. Free space
// may move a little between the two reads.
const sameDisk = (a: DiskSpace, b: DiskSpace) =>
	a.totalBytes === b.totalBytes &&
	Math.abs(a.availableBytes - b.availableBytes) < 256 * 1024 * 1024;

/**
 * What deleting the folders frees on the disk `installDir` is on: their
 * sizes, of those on that disk.
 */
const freedSpace = async (
	dirs: readonly string[],
	installDir: string,
): Promise<number> => {
	if (!dirs.length) return 0;
	const [target, sizes, disks] = await Promise.all([
		checkDiskSpace(installDir),
		invokeCommand<(number | null)[]>("folder_sizes", { dirs }),
		Promise.all(dirs.map((dir) => checkDiskSpace(dir).catch(() => undefined))),
	]);
	return dirs.reduce((freed, _, index) => {
		const disk = disks[index];
		return disk && sameDisk(disk, target) ? freed + (sizes[index] ?? 0) : freed;
	}, 0);
};

export type { SwitchDeps, UninstallDeps };
export {
	entryExecutable,
	freedSpace,
	replacedEntries,
	switchVersion,
	uninstallEntry,
};
