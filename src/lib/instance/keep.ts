import { invokeCommand } from "#lib/core/errors.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails, PatchDetails } from "#schema/registry.js";

/*
 * Files the player keeps (`keep` on the app and its mods): the backend puts
 * them aside before a download and brings them back after it (files::keep),
 * and patch tasks change one only when it just came. The lists are matched
 * by the backend alone (files::rules), so a pattern means the same wherever
 * it is used.
 */

/**
 * What the player keeps in an instance folder: the app's keep and every
 * mod's, whether the mod is on or not, as a download of any of them could
 * bring any of these files.
 */
const folderKeep = (
	app: Partial<Pick<AppDetails, "keep" | "mods">>,
): string[] => [
	...(app.keep ?? []),
	...(app.mods ?? []).flatMap((mod) => mod.keep ?? []),
];

/** A path from the instance folder with "/" slashes, as the rules read it. */
const slashed = (path: string) =>
	path
		.trim()
		.replace(/\\/g, "/")
		.replace(/^(\.\/)+/, "");

/** A path from the instance folder, the same however a registry spells it. */
const keptPath = (path: string) => slashed(path).toLowerCase();

/** The backend's side of it, replaceable in tests. */
interface KeepRunner {
	/** Puts the listed files aside; resolves with those it moved. */
	stash: (dir: string, patterns: string[]) => Promise<string[]>;
	/** Brings back what is aside; resolves with how many came. */
	restore: (dir: string) => Promise<number>;
	/** The listed files that are in the folder. */
	find: (dir: string, patterns: string[]) => Promise<string[]>;
	/** Which of the paths the list names, looking at nothing on disk. */
	match: (paths: string[], patterns: string[]) => Promise<string[]>;
}

const keepRunner: KeepRunner = {
	stash: (dir, patterns) =>
		invokeCommand<string[]>("stash_files", { dir, patterns }),
	restore: (dir) => invokeCommand<number>("restore_files", { dir }),
	find: (dir, patterns) =>
		invokeCommand<string[]>("find_files", { dir, patterns }),
	match: (paths, patterns) =>
		invokeCommand<string[]>("match_files", { paths, patterns }),
};

const taskFile = (task: PatchDetails["tasks"][number]): string | undefined => {
	const file: unknown = (task as { file?: unknown }).file;
	return typeof file === "string" ? file : undefined;
};

/*
 * keptPatched in the library: which patch runs (by patch id: `task:<k>`,
 * `mod:<id>`, `mod:<id>:<k>`) changed which kept files, as "<id>|<path>".
 * A run's tasks on a kept file stay off once it changed it, while the file
 * is there; another run on the same file is not held back. "*|<path>" holds
 * back every run: a file the player brought from another version.
 */

const patchedKey = (patchId: string, path: string) => `${patchId}|${path}`;

/** keptPatched entries for files carried from another version: theirs. */
const carriedMarks = (paths: readonly string[]) =>
	paths.map((path) => patchedKey("*", keptPath(path)));

/** keptPatched without the entries of files that just came: theirs run again. */
const withoutCame = (patched: readonly string[], came: readonly string[]) =>
	patched.filter((key) => !came.some((path) => key.endsWith(`|${path}`)));

/**
 * Library update that forgets which kept files a mod's patch runs changed:
 * once it is turned off or changes version, they change them again.
 */
const forgetKeptPatched =
	(modId: string) =>
	(
		entry: Pick<LibraryEntry, "keptPatched">,
	): Pick<LibraryEntry, "keptPatched"> => {
		const left = (entry.keptPatched ?? []).filter(
			(key) =>
				!key.startsWith(`mod:${modId}|`) && !key.startsWith(`mod:${modId}:`),
		);
		return { keptPatched: left.length ? left : undefined };
	};

/**
 * A patch of a mod's or the instance's tasks as it runs now: without its
 * tasks on kept files this patch changed before (see keptPatched) that are
 * still there. `kept` is the keptPatched entries of the files the rest
 * change, to add once the patch ran.
 */
const keptPatch = async (
	dir: string,
	patch: PatchDetails,
	keep: string[],
	patched: readonly string[],
	run: KeepRunner = keepRunner,
): Promise<{ patch: PatchDetails; kept: string[] }> => {
	const named = [
		...new Set(
			patch.tasks.map(taskFile).filter((file): file is string => !!file),
		),
	].map(slashed);
	if (!keep.length || !named.length) return { patch, kept: [] };
	const kept = new Set((await run.match(named, keep)).map(keptPath));
	if (!kept.size) return { patch, kept: [] };
	const before = new Set(patched);
	const changed = (file: string) =>
		before.has(patchedKey(patch.id, file)) || before.has(patchedKey("*", file));
	const there = [...kept].some(changed)
		? new Set((await run.find(dir, keep)).map(keptPath))
		: new Set<string>();
	const skipped = (file: string) => there.has(file) && changed(file);
	const tasks = patch.tasks.filter((task) => {
		const file = taskFile(task);
		return !file || !skipped(keptPath(file));
	});
	return {
		patch: tasks.length === patch.tasks.length ? patch : { ...patch, tasks },
		kept: [...kept]
			.filter((file) => !skipped(file))
			.map((file) => patchedKey(patch.id, file)),
	};
};

// What the launcher opens for the player to edit: text only, so a file a
// registry names never starts a program
const TEXT_FILE = /[.](cfg|ini|json|ya?ml|vdf|toml|xml|txt)$/i;

/** A file of a mod the player may edit, see editableFiles. */
interface EditableFile {
	// From the instance folder, with "/" slashes
	path: string;
	// In the mod's keep: updates leave the player's changes alone
	kept: boolean;
}

/**
 * The text files of a mod that are in the instance folder for the player
 * to edit: the files it keeps, and the config files its settings write
 * (`configFiles`, from the instance folder), in alphabetical order.
 */
const editableFiles = async (
	dir: string,
	keep: string[],
	configFiles: string[],
	run: KeepRunner = keepRunner,
): Promise<{ editable: EditableFile[]; anyKept: boolean }> => {
	const [kept, configs] = await Promise.all([
		keep.length ? run.find(dir, keep) : [],
		// As paths, never patterns
		configFiles.length
			? run.find(
					dir,
					configFiles.map((file) => `./${slashed(file)}`),
				)
			: [],
	]);
	const files = new Map<string, EditableFile>();
	for (const path of configs) files.set(keptPath(path), { path, kept: false });
	for (const path of kept) files.set(keptPath(path), { path, kept: true });
	return {
		editable: [...files.values()]
			.filter((file) => TEXT_FILE.test(file.path))
			.sort((a, b) => a.path.localeCompare(b.path)),
		// Saves and other files that can't be opened count for a restore
		anyKept: kept.length > 0,
	};
};

export type { EditableFile, KeepRunner };
export {
	carriedMarks,
	editableFiles,
	folderKeep,
	forgetKeptPatched,
	keepRunner,
	keptPatch,
	keptPath,
	withoutCame,
};
