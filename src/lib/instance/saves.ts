import { invokeCommand } from "#lib/core/errors.js";
import { entryExecutable } from "#lib/instance/uninstall.js";
import { entryVariant } from "#lib/instance/variants.js";
import { forVariant } from "#lib/launch/options.js";
import type { GameProcess } from "#lib/launch/running.js";
import type { AppSettings, LibraryEntry } from "#schema/library.js";
import {
	type AppDetails,
	isSaveBase,
	type Os,
	type SaveBase,
} from "#schema/registry.js";

/*
 * Backups of a game's saves (src-tauri/src/files/saves): which files they
 * are comes from the registry's `saves`, or from a folder the player picked
 * for a game whose registry names none.
 */

/** Why a backup was made, shown next to it. */
type BackupReason =
	| "manual"
	| "update"
	| "verify"
	| "uninstall"
	| "reset"
	| "session"
	| "restore";

const DEFAULT_KEEP = 10;
const KEEP_CHOICES = [3, 5, 10, 20, 50] as const;

interface SavesRequest {
	appId: string;
	instanceId: string;
	installDir: string;
	variant: Os;
	executable: string;
	prefix?: string;
	saves: { base: SaveBase; path: string }[];
	folder?: string;
	// The only files to take from `folder`; all without any
	files?: string[];
	running?: GameProcess;
}

/** A backup, as the backend lists it. */
interface SaveBackup {
	file: string;
	instanceId: string;
	reason: string;
	// Milliseconds since 1970
	created: number;
	size: number;
	files: number;
	// Nothing changed since it was made, so no new one was
	unchanged: boolean;
	// What the player called it, "" for nothing
	name: string;
	// Never deleted to make room for a newer one
	locked: boolean;
	// The other computer it was made on; null for this one's
	computer?: string | null;
	// The Steam account its saves are of; null when they are not an account's
	account?: string | null;
	// That account is not the one in use
	otherAccount?: boolean;
	// When its newest file was changed, in milliseconds since 1970
	saved?: number | null;
}

/** A folder that may have a game's saves. */
interface SavesGuess {
	folder: string;
	files: number;
	bytes: number;
	// When a file in it last changed, in milliseconds since 1970
	modified: number;
}

// A synced folder may fetch the backups first: a launch doesn't wait long
const NEWER_TIMEOUT = 10_000;

/** The saves there are now. */
interface FoundSaves {
	files: number;
	bytes: number;
	folders: string[];
}

/** Something in the folder the player picked. */
interface FolderEntry {
	name: string;
	folder: boolean;
	// null for a folder
	size: number | null;
}

/** What the registry says of an instance's saves, for the files installed. */
const registrySaves = (
	app: AppDetails,
	instanceId: string,
	os: Os,
): SavesRequest["saves"] => {
	const instance = app.instances.find((i) => i.version === instanceId);
	return (instance?.saves ?? app.saves ?? [])
		.filter(forVariant(os))
		.flatMap(({ base = "install", path }) =>
			isSaveBase(base) ? [{ base, path }] : [],
		);
};

/**
 * What to back up for an installed instance; undefined when neither the
 * registry nor the player says where its saves are.
 */
const savesRequest = (
	app: AppDetails,
	entry: LibraryEntry,
	settings: AppSettings,
	running?: GameProcess,
): SavesRequest | undefined => {
	const variant = entryVariant(entry) ?? "windows";
	const saves = registrySaves(app, entry.instanceId, variant);
	const folder = saves.length ? undefined : settings.savesFolder;
	if (!saves.length && !folder) return undefined;
	return {
		appId: entry.appId,
		instanceId: entry.instanceId,
		installDir: entry.installPath,
		variant,
		executable: entryExecutable(app, entry),
		prefix: entry.protonPrefix?.trim() || undefined,
		saves,
		folder,
		files: folder ? settings.savesFiles : undefined,
		running,
	};
};

/** Whether a backup is made before the game's files change or go. */
const backsUpOnChange = (settings: AppSettings) =>
	settings.backupOnChange ?? true;

/**
 * Whether one is made each time the game was played: unless the player says
 * otherwise, only when a cloud keeps them for another computer.
 */
const backsUpOnExit = (settings: AppSettings, inCloud: boolean) =>
	settings.backupOnExit ?? inCloud;

const findSaves = (request: SavesRequest) =>
	invokeCommand<FoundSaves>("find_saves", { request });

/** What is in the folder the player picked, or at `path` in it. */
const listSaveFolder = (request: SavesRequest, path: string) =>
	invokeCommand<FolderEntry[]>("list_save_folder", {
		request,
		path: path.replace(/^\//, ""),
	});

/**
 * Folders on this computer that may have the saves of an installed game, by
 * its names; the likeliest first.
 */
const guessSaves = (entry: LibraryEntry, names: string[]) =>
	invokeCommand<SavesGuess[]>("guess_saves", {
		request: {
			appId: entry.appId,
			instanceId: entry.instanceId,
			installDir: entry.installPath,
			variant: entryVariant(entry) ?? "windows",
			executable: entry.executable ?? "",
			prefix: entry.protonPrefix?.trim() || undefined,
			saves: [],
		} satisfies SavesRequest,
		names,
	});

/**
 * Another computer's backup with newer saves than there are here, in a
 * backups folder they share or brought from the cloud. A folder that can't be read has none: the game
 * starts all the same.
 */
const newerBackup = async (
	request: SavesRequest,
): Promise<SaveBackup | undefined> => {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const found = await Promise.race([
			invokeCommand<SaveBackup | null>("newer_save_backup", { request }),
			new Promise<null>((resolve) => {
				timer = setTimeout(() => resolve(null), NEWER_TIMEOUT);
			}),
		]);
		return found ?? undefined;
	} catch (err) {
		console.warn("Looking for newer saves failed:", err);
		return undefined;
	} finally {
		clearTimeout(timer);
	}
};

const backupListeners = new Set<(appId: string) => void>();

/** Calls `listener` with a game's id after each new backup; returns the unsubscribe. */
const onBackup = (listener: (appId: string) => void) => {
	backupListeners.add(listener);
	return () => {
		backupListeners.delete(listener);
	};
};

/** Resolves with nothing when the game has no saves yet. */
const backupSaves = async (
	request: SavesRequest,
	reason: BackupReason,
	settings: AppSettings,
): Promise<SaveBackup | undefined> => {
	const made = await invokeCommand<SaveBackup | null>("backup_saves", {
		request,
		reason,
		keep: settings.backupKeep ?? DEFAULT_KEEP,
	});
	if (made && !made.unchanged)
		for (const listener of backupListeners) listener(request.appId);
	return made ?? undefined;
};

const listBackups = (appId: string) =>
	invokeCommand<SaveBackup[]>("list_save_backups", { appId });

const restoreBackup = (
	request: SavesRequest,
	file: string,
	settings: AppSettings,
) =>
	invokeCommand<void>("restore_saves", {
		request,
		file,
		keep: settings.backupKeep ?? DEFAULT_KEEP,
	});

const deleteBackup = (appId: string, file: string) =>
	invokeCommand<void>("delete_save_backup", { appId, file });

/** Names a backup ("" for no name), and locks it or no longer does. */
const labelBackup = (
	appId: string,
	{ file, name, locked }: Pick<SaveBackup, "file" | "name" | "locked">,
) => invokeCommand<void>("label_save_backup", { appId, file, name, locked });

const backupsDir = (appId: string) =>
	invokeCommand<string>("save_backups_dir", { appId });

/**
 * Keeps every game's backups in `folder`, or in the launcher's own without
 * one, and moves those there are. The backend saves the setting itself (see
 * getSaveBackupsFolder). `installed`: the games' folders, to stay out of.
 */
const setBackupsFolder = (folder: string | undefined, installed: string[]) =>
	invokeCommand<void>("set_save_backups_dir", { folder, installed });

export type {
	BackupReason,
	FolderEntry,
	FoundSaves,
	SaveBackup,
	SavesGuess,
	SavesRequest,
};
export {
	backsUpOnChange,
	backsUpOnExit,
	backupSaves,
	backupsDir,
	DEFAULT_KEEP,
	deleteBackup,
	findSaves,
	guessSaves,
	KEEP_CHOICES,
	labelBackup,
	listBackups,
	listSaveFolder,
	newerBackup,
	onBackup,
	registrySaves,
	restoreBackup,
	savesRequest,
	setBackupsFolder,
};
