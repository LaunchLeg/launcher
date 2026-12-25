import BRAND from "#lib/core/brand.js";
import { invokeCommand } from "#lib/core/errors.js";
import { placeFiles } from "#lib/mods/sites/layout.js";
import type { DownloadOptions, JobInput } from "#schema/download.js";
import {
	type LibraryEntry,
	LOCAL_MOD_PREFIX,
	type LocalMod,
	localModSchema,
} from "#schema/library.js";
import type { JobRecord } from "#schema/queue.js";

/**
 * Mods the user adds to an instance themself (see mods::local). The
 * launcher keeps a copy of what they picked, by app, instance and mod id;
 * turning one on copies that copy into the instance's folder and records the
 * files it wrote, which turning it off removes again.
 */

/** Where a user's mod is kept: the backend works the folder out from these. */
interface LocalModKey {
	appId: string;
	instanceId: string;
}

type PickedKind = Exclude<LocalMod["source"]["kind"], "url">;

/** A new mod of the user's, not kept yet and off. */
const newLocalMod = (
	name: string,
	source: LocalMod["source"],
	target?: string,
): LocalMod => ({
	id: `${LOCAL_MOD_PREFIX}${crypto.randomUUID()}`,
	name: name.trim(),
	source,
	target: target?.trim() || undefined,
	files: [],
	enabled: false,
	addedAt: new Date().toISOString(),
});

/** The user's mods of an instance, as the library entry stores them. */
const localModsOf = (
	entry: Pick<LibraryEntry, "localMods"> | undefined,
): LocalMod[] => (entry?.localMods ?? []) as LocalMod[];

/**
 * The user's mods the launcher shows and applies. A brand that doesn't let
 * users add their own (BRAND_CUSTOM_MODS) has none: ones added by an earlier
 * build stay in the library entry, but are neither shown nor applied again.
 */
const usableLocalModsOf = (
	entry: Pick<LibraryEntry, "localMods"> | undefined,
	customMods = BRAND.customMods,
): LocalMod[] => (customMods ? localModsOf(entry) : []);

/**
 * Whether an instance has a Mods section: when its registry offers mods for
 * it, or when it is in the library and the user may add mods of their own.
 */
const hasModsSection = ({
	registryMods,
	inLibrary,
	customMods = BRAND.customMods,
}: {
	registryMods: number;
	inLibrary: boolean;
	customMods?: boolean;
}) => registryMods > 0 || (customMods && inLibrary);

/** Adds `mod`, or puts it in place of the one with its id. */
const withLocalMod = (
	entry: Pick<LibraryEntry, "localMods"> | undefined,
	mod: LocalMod,
): Pick<LibraryEntry, "localMods"> => {
	const parsed = localModSchema.parse(mod);
	const mods = localModsOf(entry);
	return {
		localMods: mods.some((m) => m.id === mod.id)
			? mods.map((m) => (m.id === mod.id ? parsed : m))
			: [...mods, parsed],
	};
};

/** Forgets the mod with id `id`. */
const withoutLocalMod = (
	entry: Pick<LibraryEntry, "localMods"> | undefined,
	id: string,
): Pick<LibraryEntry, "localMods"> => ({
	localMods: localModsOf(entry).filter((m) => m.id !== id),
});

/**
 * Keeps a copy of the file, folder or zip archive at `path` for `mod`, in
 * place of what was kept before. Resolves with the files kept. With
 * `stripRoot`, an archive's single top folder is left out.
 */
const keepLocalMod = (
	key: LocalModKey,
	mod: Pick<LocalMod, "id">,
	path: string,
	kind: PickedKind,
	stripRoot = false,
) =>
	invokeCommand<string[]>("keep_local_mod", {
		appId: key.appId,
		instanceId: key.instanceId,
		localId: mod.id,
		source: path,
		kind,
		stripRoot,
	});

/** The folder a downloaded mod is kept in, made when missing. */
const localModDir = (key: LocalModKey, mod: Pick<LocalMod, "id">) =>
	invokeCommand<string>("local_mod_dir", {
		appId: key.appId,
		instanceId: key.instanceId,
		localId: mod.id,
	});

/** The files kept for a mod. */
const listLocalMod = (key: LocalModKey, mod: Pick<LocalMod, "id">) =>
	invokeCommand<string[]>("list_local_mod", {
		appId: key.appId,
		instanceId: key.instanceId,
		localId: mod.id,
	});

/**
 * Copies a mod's kept files into the instance folder `installDir`, under its
 * target, each where the mod's layout says when it has one. Resolves with the
 * files written, from the instance folder.
 */
const installLocalMod = async (
	key: LocalModKey,
	mod: Pick<LocalMod, "id" | "target" | "layout">,
	installDir: string,
) =>
	invokeCommand<string[]>("install_local_mod", {
		dir: installDir,
		appId: key.appId,
		instanceId: key.instanceId,
		localId: mod.id,
		target: mod.target ?? null,
		placed: mod.layout
			? placeFiles(await listLocalMod(key, mod), mod.layout)
			: null,
	});

/** Forgets what was kept for a mod (its files in the game stay). */
const deleteLocalMod = (key: LocalModKey, mod: Pick<LocalMod, "id">) =>
	invokeCommand<void>("delete_local_mod", {
		appId: key.appId,
		instanceId: key.instanceId,
		localId: mod.id,
	});

/**
 * The remove patterns for files a mod wrote: each path whole, written so
 * that none reads as a `regex:` pattern (see mods::remove).
 */
const localModRemovePatterns = (files: string[]) =>
	files.map((file) => `./${file.replace(/^\.\//, "")}`);

/**
 * Copies every mod of the user's that is on into the instance folder again,
 * such as after a Verify replaced the game's files, and records what each
 * wrote. None in a brand without custom mods (see usableLocalModsOf). One that fails does not stop the others, and stays on; the first
 * error is thrown once all were tried.
 */
const reinstallLocalMods = async (
	key: LocalModKey,
	installDir: string,
	getEntry: () => LibraryEntry | undefined,
	update: (change: Pick<LibraryEntry, "localMods">) => Promise<void>,
) => {
	let failure: unknown;
	for (const mod of usableLocalModsOf(getEntry()).filter((m) => m.enabled)) {
		try {
			const files = await installLocalMod(key, mod, installDir);
			await update(withLocalMod(getEntry(), { ...mod, files }));
		} catch (err) {
			failure ??= err;
		}
	}
	if (failure !== undefined) throw failure;
};

/**
 * Queues the download of a mod of the user's from its address, into the
 * launcher's folder for it. Rejects when it failed (the download manager said
 * so), or when nothing arrived.
 */
const fetchLocalMod = async (
	key: LocalModKey,
	mod: LocalMod,
	extract: { stripRoot?: boolean } | undefined,
	enqueue: (steps: JobInput[], options: { record: JobRecord }) => Promise<void>,
): Promise<void> => {
	const { url, file } = mod.source;
	if (!url) return;
	const step: DownloadOptions = {
		instanceId: key.instanceId,
		installDir: await localModDir(key, mod),
		// Named in the queue as the mod
		modId: mod.id,
		download: { type: "download", source: "https", url, path: file, extract },
	};
	await enqueue([step], {
		record: { ...key, kind: "localMod", modId: mod.id, extract },
	});
	// Nothing arrived reads as an error now, not when turned on
	await listLocalMod(key, mod);
};

export type { LocalModKey, PickedKind };
export {
	deleteLocalMod,
	fetchLocalMod,
	hasModsSection,
	installLocalMod,
	keepLocalMod,
	listLocalMod,
	localModDir,
	localModRemovePatterns,
	localModsOf,
	newLocalMod,
	reinstallLocalMods,
	usableLocalModsOf,
	withLocalMod,
	withoutLocalMod,
};
