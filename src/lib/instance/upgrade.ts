import { invokeCommand, LauncherError } from "#lib/core/errors.js";
import { isSupportedInstance } from "#lib/instance/choices.js";
import { carriedMarks, keepRunner } from "#lib/instance/keep.js";
import { isInside, movedEntry } from "#lib/instance/move.js";
import { entryVariant, instanceVariants } from "#lib/instance/variants.js";
import { forVariant } from "#lib/launch/options.js";
import { removeShortcuts } from "#lib/system/shortcuts.js";
import { type LibraryEntry, libraryEntrySchema } from "#schema/library.js";
import type { AppDetails, InstanceDetails } from "#schema/registry.js";

/*
 * An installed version its registry no longer lists (lib/library/unlisted)
 * can't be updated in place: nothing says what its files are any more. It is
 * replaced by a listed version of the same game instead, in the same folder,
 * so files that are the same already aren't downloaded again.
 *
 * The listed version takes the old one's place in the library first, with the
 * old one's entry in `replaces`. When its files can't be had and nothing in
 * the folder changed yet, the old version is put back (restoreReplaced);
 * once something did, it stays an install to go on with.
 */

type IsUnlisted = (appId: string, instanceId: string) => boolean;

/** What changes the library here. */
interface UpgradeLibrary {
	getEntry: (appId: string, instanceId: string) => LibraryEntry | undefined;
	addEntry: (entry: LibraryEntry) => Promise<void>;
	removeEntry: (appId: string, instanceId: string) => Promise<void>;
}

// What the player makes, in games that keep it beside their files
const USER_FOLDER = "user/";

/** The versions a game still lists and shows, in its registry's order. */
const listedVersions = (
	app: AppDetails,
	isUnlisted: IsUnlisted,
): InstanceDetails[] =>
	app.instances.filter(
		({ version, hidden }) => !hidden && !isUnlisted(app.id, version),
	);

/**
 * The versions that can replace a delisted one: for the same system, and not
 * in the library with files of their own. Never another app's.
 */
const upgradeOptions = (
	app: AppDetails,
	entry: LibraryEntry,
	entries: readonly LibraryEntry[],
	isUnlisted: IsUnlisted,
): InstanceDetails[] => {
	if (entry.own || !isUnlisted(app.id, entry.instanceId)) return [];
	const os = entryVariant(entry);
	return listedVersions(app, isUnlisted).filter(
		(instance) =>
			!!os &&
			instanceVariants(app, instance).includes(os) &&
			isSupportedInstance(app, instance) &&
			!entries.some(
				({ appId, instanceId }) =>
					appId === app.id && instanceId === instance.version,
			),
	);
};

/**
 * The game's current version, its registry's first, when it is installed only
 * in others. Goes by the order alone: versions are names, not numbers.
 */
const newerVersion = (
	app: AppDetails,
	entries: readonly LibraryEntry[],
	isUnlisted: IsUnlisted,
): InstanceDetails | undefined => {
	const installed = entries.filter(
		(entry) =>
			entry.appId === app.id && !entry.own && entry.status !== "incomplete",
	);
	const [current] = listedVersions(app, isUnlisted);
	return installed.length &&
		current &&
		!installed.some(({ instanceId }) => instanceId === current.version)
		? current
		: undefined;
};

const escaped = (text: string) => text.replace(/[\\^$.|?*+()[\]{}]/g, "\\$&");

/** A `keep` pattern for a saves path: it, or all in it when it is a folder. */
const savePattern = (path: string): string => {
	const names = path
		.split(/[\\/]/)
		.map((name) => name.trim())
		.filter((name) => name && name !== ".")
		.map((name) =>
			name
				.split(/([*?])/)
				.map((part) =>
					part === "*" ? "[^/]*" : part === "?" ? "[^/]" : escaped(part),
				)
				.join(""),
		);
	return `regex:(?i)^${names.join("/")}(/.*)?$`;
};

/**
 * What stays as it is in the folder, besides the registry's `keep`: the
 * user folder, and the saves in it by either version's definition or where
 * the player said they are.
 */
const upgradeKeep = (
	app: AppDetails,
	entry: LibraryEntry,
	next: InstanceDetails,
	savesFolder?: string,
): string[] => {
	const os = entryVariant(entry) ?? "windows";
	const old = app.instances.find(({ version }) => version === entry.instanceId);
	const paths = [old, next]
		.flatMap((instance) => instance?.saves ?? app.saves ?? [])
		.filter(forVariant(os))
		.flatMap(({ base = "install", path }) => (base === "install" ? path : []));
	if (savesFolder && isInside(savesFolder, entry.installPath))
		paths.push(
			savesFolder.slice(entry.installPath.replace(/[\\/]+$/, "").length),
		);
	return [...new Set([USER_FOLDER, ...paths.map(savePattern)])];
};

/** An app that also keeps `keep` in its folder. */
const alsoKeeping = (app: AppDetails, keep: readonly string[]): AppDetails =>
	keep.length ? { ...app, keep: [...(app.keep ?? []), ...keep] } : app;

const moveData = (appId: string, from: string, to: string) =>
	invokeCommand<void>("rename_instance_data", { appId, from, to });

interface UpgradeDeps extends UpgradeLibrary {
	savesFolder?: string;
	// Whether anything still goes into the folder or moves it
	busy: (installDir: string) => boolean;
	// Shows why and returns true when the game is running
	blockedByRunningGame: () => Promise<boolean>;
	// Its failure stops all
	backupSaves: () => Promise<void>;
	// Ends what failed in the folder and waits for a retry
	cancel: (installDir: string) => void;
	// The new version is in the library, and the old one about to go
	onAdded?: () => void;
	find?: (dir: string, patterns: string[]) => Promise<string[]>;
}

/**
 * Puts `next` in the place of a delisted version, in its folder and with its
 * settings and mods, once the user agreed to it. No file changes: its
 * download is the caller's (installUpgrade). Resolves with its entry, or
 * undefined when a running game stops it, which was shown already; when it
 * rejects, the library is as it was.
 */
const beginUpgrade = async (
	app: AppDetails,
	entry: LibraryEntry,
	next: InstanceDetails,
	deps: UpgradeDeps,
): Promise<LibraryEntry | undefined> => {
	const { appId, instanceId, installPath } = entry;
	if (deps.busy(installPath))
		throw new LauncherError(
			"errors.launcher.switch_busy",
			"The installed version is still downloading",
		);
	if (await deps.blockedByRunningGame()) return undefined;
	const keep = upgradeKeep(app, entry, next, deps.savesFolder);
	const there = await (deps.find ?? keepRunner.find)(installPath, [
		...(app.keep ?? []),
		...keep,
	]);
	await deps.backupSaves();
	deps.cancel(installPath);
	const added: LibraryEntry = {
		...entry,
		instanceId: next.version,
		instanceName: next.name,
		status: "incomplete",
		// All of it was about the old version's files
		checksums: undefined,
		executable: undefined,
		startFile: undefined,
		snapshot: undefined,
		patchesPending: undefined,
		createdFolder: undefined,
		// The player's files: the new version's patches leave them be
		keptPatched: [
			...(entry.keptPatched ?? []).filter((key) => key.startsWith("mod:")),
			...carriedMarks(there),
		],
		// As its file has it, without what is not set
		replaces: { entry: JSON.parse(JSON.stringify(entry)), keep },
	};
	await deps.addEntry(added);
	try {
		await moveData(appId, instanceId, next.version);
		deps.onAdded?.();
		await deps.removeEntry(appId, instanceId);
	} catch (err) {
		await moveData(appId, next.version, instanceId).catch((undo) =>
			console.error("Moving the mods' data back failed:", undo),
		);
		await deps
			.removeEntry(appId, next.version)
			.catch((undo) => console.error("Undoing the update failed:", undo));
		throw err;
	}
	return added;
};

/** The entry `added` replaced, in the folder it is in now. */
const replacedEntry = (added: LibraryEntry): LibraryEntry | undefined => {
	const { data } = libraryEntrySchema.safeParse(added.replaces?.entry);
	return (
		data && {
			...data,
			...movedEntry(data, data.installPath, added.installPath),
		}
	);
};

/**
 * Puts the version `added` replaced back in the library: nothing in its
 * folder changed.
 */
const restoreReplaced = async (
	added: LibraryEntry,
	{ getEntry, addEntry, removeEntry }: UpgradeLibrary,
): Promise<void> => {
	const old = replacedEntry(added);
	if (!old) return;
	const { appId, instanceId } = old;
	// Still there when the launcher closed in the middle of it
	if (!getEntry(appId, instanceId)) await addEntry(old);
	await moveData(appId, added.instanceId, instanceId);
	await removeEntry(appId, added.instanceId);
};

/** Forgets the version `added` replaced, now that its files are there. */
const forgetReplaced = async (
	app: AppDetails,
	added: LibraryEntry,
	{ getEntry, removeEntry }: UpgradeLibrary,
): Promise<void> => {
	const old = replacedEntry(added);
	if (!old) return;
	const { appId, instanceId, instanceName, installPath } = old;
	if (getEntry(appId, instanceId)?.installPath === installPath)
		await removeEntry(appId, instanceId);
	// They would start a version that is gone
	await removeShortcuts(app, {
		version: instanceId,
		name: instanceName,
		tasks: [],
	});
};

export type { IsUnlisted, UpgradeDeps, UpgradeLibrary };
export {
	alsoKeeping,
	beginUpgrade,
	forgetReplaced,
	newerVersion,
	restoreReplaced,
	upgradeKeep,
	upgradeOptions,
};
