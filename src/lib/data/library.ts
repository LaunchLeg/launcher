import { convertFileSrc } from "@tauri-apps/api/core";
import { appConfigDir, join } from "@tauri-apps/api/path";
import {
	copyFile,
	exists,
	mkdir,
	readDir,
	readFile,
	readTextFile,
	remove,
	rename,
	writeFile,
	writeTextFile,
} from "@tauri-apps/plugin-fs";
import type { z } from "zod";
import { LauncherError } from "#lib/core/errors.js";
import { migrateEntry, migratePlayed } from "#lib/data/migrate.js";
import { type Picture, pictureSchema } from "#schema/launcherData.js";
import {
	type AppSettings,
	appSettingsSchema,
	type LibraryEntry,
	libraryEntrySchema,
} from "#schema/library.js";

// Layout:
//   library/<appId>/settings.json      app-wide settings
//   library/<appId>/<instanceId>.json  one file per instance
const LIBRARY_DIR = await join(await appConfigDir(), "library");
const SETTINGS_NAME = "settings";
const SETTINGS_FILE = `${SETTINGS_NAME}.json`;

const appDir = async (appId: string): Promise<string> =>
	join(LIBRARY_DIR, appId);

const ensureAppDir = async (appId: string): Promise<void> => {
	const dir = await appDir(appId);
	if (!(await exists(dir))) await mkdir(dir, { recursive: true });
};

const entryPath = async (
	appId: string,
	instanceId: string,
): Promise<string> => {
	if (instanceId === SETTINGS_NAME)
		throw new LauncherError(
			"errors.library.reserved_instance_id",
			`"${SETTINGS_NAME}" is a reserved name and cannot be used as an instance ID.`,
			{ appId, instanceId },
		);
	return join(await appDir(appId), `${instanceId}.json`);
};

const settingsPath = async (appId: string): Promise<string> =>
	join(await appDir(appId), SETTINGS_FILE);

/**
 * Where a library file that could not be loaded is kept: next to it, named
 * after the time, and no longer ending in `.json`, so it is not loaded again.
 */
const backupPath = (path: string, now = new Date()): string =>
	`${path}.${now.toISOString().replace(/[:.]/g, "-")}.bak`;

/**
 * Writes a library file whole: into `<path>.tmp` first, then moved over the
 * file, so a crash or a full disk mid-write leaves the old file as it was
 * rather than half a new one (which would be set aside as unreadable on the
 * next start, and the game gone from the library). The `.tmp` file doesn't
 * end in `.json`, so one left behind is never loaded. `createNew`: fails
 * instead of replacing a file that is there.
 */
const writeLibraryFile = async (
	path: string,
	data: unknown,
	{ createNew = false } = {},
): Promise<void> => {
	const temp = `${path}.tmp`;
	await writeTextFile(temp, JSON.stringify(data, null, 2));
	try {
		if (createNew && (await exists(path)))
			throw new LauncherError(
				"errors.library.save_failed",
				`${path} is there already and is not replaced.`,
				{ path },
			);
		await rename(temp, path);
	} catch (err) {
		await remove(temp).catch(() => {});
		throw err;
	}
};

type Migration = (raw: unknown) => { value: unknown; changed: boolean };

/**
 * Reads a library file; undefined when there is none. `migrate` brings a file
 * an older release wrote to the current format (see lib/data/migrate), and
 * one it changed is written back. One that is not valid JSON or does not fit
 * `schema` is moved aside (see backupPath) and logged, so the next save
 * cannot write over what it held; also undefined. Throws when the file could
 * not be read or moved.
 */
const readLibraryFile = async <T>(
	path: string,
	schema: z.ZodType<T>,
	migrate?: Migration,
): Promise<T | undefined> => {
	if (!(await exists(path))) return undefined;
	const text = await readTextFile(path);
	let data: T;
	let changed = false;
	try {
		const migrated = migrate
			? migrate(JSON.parse(text))
			: { value: JSON.parse(text), changed: false };
		data = schema.parse(migrated.value);
		changed = migrated.changed;
	} catch (err) {
		const backup = backupPath(path);
		console.error(`${path} could not be loaded; it is kept as ${backup}:`, err);
		await rename(path, backup);
		return undefined;
	}
	if (changed)
		await writeLibraryFile(path, data).catch((err) =>
			console.warn(`${path} could not be brought up to date:`, err),
		);
	return data;
};

/* Instances */

/** Writes an entry. `createNew`: fails instead of replacing a file that is there. */
const saveEntry = async (
	entry: LibraryEntry,
	{ createNew = false } = {},
): Promise<void> => {
	const path = await entryPath(entry.appId, entry.instanceId);
	await ensureAppDir(entry.appId);
	await writeLibraryFile(path, entry, { createNew });
};

const loadEntry = async (
	appId: string,
	instanceId: string,
): Promise<LibraryEntry | null> => {
	try {
		const path = await entryPath(appId, instanceId);
		return (
			(await readLibraryFile(path, libraryEntrySchema, migrateEntry)) ?? null
		);
	} catch (err) {
		console.error(
			`Library entry ${appId}/${instanceId} could not be read:`,
			err,
		);
		return null;
	}
};

const deleteEntry = async (
	appId: string,
	instanceId: string,
): Promise<void> => {
	const path = await entryPath(appId, instanceId);
	if (await exists(path)) await remove(path);
};

/* The pictures the player gave a game (see lib/library/own and look) */

const coverPath = (appId: string, file: string): string =>
	[LIBRARY_DIR, appId, file].join(LIBRARY_DIR.includes("\\") ? "\\" : "/");

/** The address the page shows a picture by. */
const coverUrl = (appId: string, file: string): string =>
	convertFileSrc(coverPath(appId, file));

type PictureKind = "cover" | "background";

const pictureType = (path: string) =>
	/\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();

// A new name each time, so the page doesn't show the one before it
const pictureName = (kind: PictureKind, type: string) =>
	`${kind}-${Date.now()}.${type}`;

/** Copies a picture next to the game's entry; resolves with its name there. */
const saveCover = async (
	appId: string,
	from: string,
	kind: PictureKind = "cover",
): Promise<string> => {
	const file = pictureName(kind, pictureType(from) ?? "png");
	await ensureAppDir(appId);
	await copyFile(from, coverPath(appId, file));
	return file;
};

const deleteCover = async (appId: string, file: string): Promise<void> => {
	const path = coverPath(appId, file);
	if (await exists(path)) await remove(path);
};

// More than this would make the exported file unwieldy
const MOST_PICTURE_BYTES = 10 * 1024 * 1024;
const CHUNK = 0x8000;

/** A picture for the exported data; undefined for one that can't go in it. */
const readPicture = async (
	appId: string,
	file: string,
): Promise<Picture | undefined> => {
	try {
		const bytes = await readFile(coverPath(appId, file));
		if (bytes.length > MOST_PICTURE_BYTES) return undefined;
		let text = "";
		for (let at = 0; at < bytes.length; at += CHUNK)
			text += String.fromCharCode(...bytes.subarray(at, at + CHUNK));
		return pictureSchema.safeParse({
			type: pictureType(file),
			data: btoa(text),
		}).data;
	} catch (err) {
		console.warn(`The picture ${file} of ${appId} could not be read:`, err);
		return undefined;
	}
};

/** Writes a picture from imported data; resolves with its file's name. */
const writePicture = async (
	appId: string,
	kind: PictureKind,
	{ type, data }: Picture,
): Promise<string> => {
	const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
	const file = pictureName(kind, type);
	await ensureAppDir(appId);
	await writeFile(coverPath(appId, file), bytes);
	return file;
};

/* App settings */

/** An app's settings, none when it has no file. Throws when it can't be read. */
const loadAppSettings = async (appId: string): Promise<AppSettings> =>
	(await readLibraryFile(await settingsPath(appId), appSettingsSchema)) ?? {};

const saveAppSettings = async (
	appId: string,
	settings: AppSettings,
): Promise<void> => {
	await ensureAppDir(appId);
	await writeLibraryFile(await settingsPath(appId), settings);
};

/* Whole library */

interface LibraryData {
	entries: LibraryEntry[];
	settings: Record<string, AppSettings>;
	/**
	 * Something could not be read. An app without `settings` may have some then:
	 * they have to be read before anything is written over them.
	 */
	partial: boolean;
}

const loadLibrary = async (): Promise<LibraryData> => {
	const data: LibraryData = { entries: [], settings: {}, partial: false };
	const failed = (what: string, err: unknown) => {
		data.partial = true;
		console.error(`${what} could not be read:`, err);
	};
	const loadApp = async (appId: string) => {
		const files = await readDir(await appDir(appId));
		const instanceFiles = files.filter(
			(f) => f.isFile && f.name.endsWith(".json") && f.name !== SETTINGS_FILE,
		);
		const [settings, loaded] = await Promise.all([
			loadAppSettings(appId).catch((err) =>
				failed(`Settings of ${appId}`, err),
			),
			Promise.all(
				instanceFiles.map((f) => loadEntry(appId, f.name.slice(0, -5))),
			),
		]);
		const entries = loaded.filter((e): e is LibraryEntry => !!e);
		data.entries.push(...entries);
		if (!settings) return;
		// An older release's play record, now that its versions are known
		const moved = migratePlayed(settings, entries);
		if (moved)
			await saveAppSettings(appId, moved).catch((err) =>
				console.warn(`Settings of ${appId} could not be updated:`, err),
			);
		data.settings[appId] = moved ?? settings;
	};
	try {
		if (!(await exists(LIBRARY_DIR))) return data;
		const appDirs = (await readDir(LIBRARY_DIR)).filter((d) => d.isDirectory);
		// One that can't be read doesn't keep the others from loading
		await Promise.all(
			appDirs.map((d) =>
				loadApp(d.name).catch((err) => failed(`The folder of ${d.name}`, err)),
			),
		);
	} catch (err) {
		failed("The library", err);
	}
	return data;
};

export type { LibraryData };
export {
	coverUrl,
	deleteCover,
	deleteEntry,
	loadAppSettings,
	loadLibrary,
	readLibraryFile,
	readPicture,
	saveAppSettings,
	saveCover,
	saveEntry,
	writeLibraryFile,
	writePicture,
};
