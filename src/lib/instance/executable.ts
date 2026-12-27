import { join } from "@tauri-apps/api/path";
import { exists } from "@tauri-apps/plugin-fs";
import { invokeCommand } from "#lib/core/errors.js";
import {
	entryVariant,
	isFilePattern,
	launchFile,
	remembersExecutable,
} from "#lib/instance/variants.js";
import { listedName } from "#lib/library/look.js";
import { declaredExecutable } from "#lib/mods/core.js";
import type { LibraryEntry } from "#schema/library.js";
import {
	type AppDetails,
	type InstanceDetails,
	isSafeRelativePath,
	type Os,
} from "#schema/registry.js";

/*
 * The file an instance starts, for an app whose registry names none. The
 * backend looks through the instance folder (launch::find) and ranks what may
 * be the game; the best one is kept in the library entry, so it is looked for
 * only once, and again when that file is gone (an update or a verify took it).
 * The user can pick another in the instance settings.
 */

/** A file that may be the game */
interface ExecutableCandidate {
	// From the instance folder, with "/" between folders
	path: string;
	size: number;
}

/** The names a file that is the game may have: the app's and the instance's */
const gameNames = (
	app: Pick<AppDetails, "name">,
	instance: Pick<InstanceDetails, "name" | "version">,
): string[] => [listedName(app), ...(instance.name ? [instance.name] : [])];

/** Files in `dir` that may be the game for a variant, best first */
const findExecutables = (
	dir: string,
	os: Os,
	names: string[],
): Promise<ExecutableCandidate[]> =>
	invokeCommand<ExecutableCandidate[]>("find_executables", {
		dir,
		os,
		names,
	});

/** How a lookup reaches the disk; tests pass their own */
interface ExecutableLookup {
	search: (dir: string, os: Os) => Promise<ExecutableCandidate[]>;
	has: (dir: string, file: string) => Promise<boolean>;
	// The files matching a launch file's pattern, from the folder
	match: (dir: string, pattern: string) => Promise<string[]>;
}

/**
 * The disk, for one check: a folder is searched once per variant however
 * often it is asked about (finding the variant, then the file)
 */
const diskLookup = (
	app: Pick<AppDetails, "name">,
	instance: Pick<InstanceDetails, "name" | "version">,
): ExecutableLookup => {
	const searches = new Map<string, Promise<ExecutableCandidate[]>>();
	return {
		search: (dir, os) => {
			const key = `${os}\n${dir}`;
			let found = searches.get(key);
			if (!found) {
				found = findExecutables(dir, os, gameNames(app, instance));
				searches.set(key, found);
			}
			return found;
		},
		has: async (dir, file) => exists(await join(dir, file)),
		match: (dir, pattern) =>
			invokeCommand<string[]>("find_files", { dir, patterns: [pattern] }),
	};
};

/** The file a pattern picks of those found: the first in order of path. */
const firstMatch = (paths: string[]): string | undefined =>
	[...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))[0];

/** What resolveExecutable found */
interface ResolvedExecutable {
	// The file to start; `undefined` when there is none
	file: string | undefined;
	// Whether it was looked for, so the entry should keep `file` in place of
	// what it has
	searched: boolean;
}

/**
 * The file an instance in `dir` starts for a variant: the registry's when it
 * names one (it is not looked for, so a missing one reads as not installed),
 * else the one the entry remembers while it is there, else the best file the
 * folder has. Whoever stores the entry keeps a `searched` result.
 */
const resolveExecutable = async (
	dir: string,
	app: AppDetails,
	instance: InstanceDetails,
	entry: LibraryEntry | undefined,
	os: Os,
	lookup: ExecutableLookup = diskLookup(app, instance),
): Promise<ResolvedExecutable> => {
	const declared = declaredExecutable(app, instance, entry, os);
	if (declared || !remembersExecutable(app, instance))
		return { file: declared, searched: false };
	const remembered = entryVariant(entry) === os ? entry?.executable : undefined;
	if (remembered && (await lookup.has(dir, remembered).catch(() => false)))
		return { file: remembered, searched: false };
	// A tool's file, by its pattern
	const pattern = launchFile(app, instance);
	if (isFilePattern(pattern)) {
		const matched = await lookup.match(dir, pattern).catch((err) => {
			console.warn("Looking for the game's file failed:", err);
			return [];
		});
		return { file: firstMatch(matched), searched: true };
	}
	const found = await lookup.search(dir, os).catch((err) => {
		console.warn("Looking for the game's executable failed:", err);
		return [];
	});
	return { file: found[0]?.path, searched: true };
};

/**
 * A file the user picked for the instance to start, as a path from its
 * folder: `undefined` when it is outside it. Compared without case on
 * Windows, where paths ignore it.
 */
const relativeExecutable = (
	dir: string,
	file: string,
	windows: boolean,
): string | undefined => {
	const clean = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");
	const base = `${clean(dir)}/`;
	const picked = clean(file);
	const inside = windows
		? picked.toLowerCase().startsWith(base.toLowerCase())
		: picked.startsWith(base);
	const relative = inside ? picked.slice(base.length) : undefined;
	return relative && isSafeRelativePath(relative) ? relative : undefined;
};

export type { ExecutableCandidate, ExecutableLookup, ResolvedExecutable };
export {
	diskLookup,
	findExecutables,
	firstMatch,
	gameNames,
	relativeExecutable,
	resolveExecutable,
};
