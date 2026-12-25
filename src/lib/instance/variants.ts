import { join } from "@tauri-apps/api/path";
import { exists } from "@tauri-apps/plugin-fs";
import { platform } from "@tauri-apps/plugin-os";
import { taggedSystems } from "#lib/tasks/resolve.js";
import type { LibraryEntry } from "#schema/library.js";
import {
	type AppDetails,
	type DownloadConfig,
	type InstanceDetails,
	isDownloadTask,
	OS_VALUES,
	type Os,
} from "#schema/registry.js";

/*
 * A variant is the system an instance's files are for. It is not always the
 * machine's own system: Linux runs the Windows variant through Proton.
 *
 * Everything from before variants existed is Windows: untagged downloads with
 * a plain-string executable, and library entries without a stored variant.
 *
 * The file to start comes from the launch blocks: an instance's for the
 * systems it names, else the app's. When neither names one at all, the
 * launcher looks for it in the installed files (see lib/instance/executable).
 * Its variants are then the systems its downloads are tagged for, and Windows
 * when none are, as for a plain string.
 *
 * A game a tool opens names a file instead (launch.file, a ROM say): it is
 * for any system, those its downloads are tagged for when some are. Whether
 * one of its tools runs here is the tool's own variants (lib/tools/core).
 */

/** What names a file to start: an app, an instance, a mod or a version. */
type Launchable = { launch?: { executable?: Record<string, string> } };
type AppLaunch = Pick<AppDetails, "launch">;
type InstanceLaunch = Pick<InstanceDetails, "tasks" | "launch">;

const OS_NAMES: Record<Os, string> = {
	windows: "Windows",
	linux: "Linux",
};

const isOs = (value: unknown): value is Os => OS_VALUES.includes(value as Os);

/** The system the launcher is running on, if it is one a registry can target. */
const hostOs = (): Os | undefined => {
	const current = platform();
	return isOs(current) ? current : undefined;
};

/** Display name of the system the launcher is running on. */
const hostOsName = (): string => {
	const current = platform();
	return isOs(current) ? OS_NAMES[current] : current;
};

/**
 * The file a launch block names for a variant (a plain string in the
 * registry is the Windows one). `undefined` when it names none for it.
 */
const executableFor = (
	owner: Launchable | undefined,
	os: Os,
): string | undefined => owner?.launch?.executable?.[os] || undefined;

/**
 * The file a tool opens for the game (launch.file): the instance's, else the
 * app's. `undefined` for a game that starts on its own.
 */
const launchFile = (
	app: AppLaunch,
	instance: Pick<InstanceDetails, "launch"> | undefined,
): string | undefined => instance?.launch?.file ?? app.launch?.file;

/** A launch file given as `regex:` and a pattern: looked for in the files */
const isFilePattern = (file: string | undefined): file is string =>
	!!file?.startsWith("regex:");

/**
 * The file the instance starts for a variant: its own, else the app's. For
 * a game a tool opens, its file when that is a plain path, for any variant.
 */
const baseExecutable = (
	app: AppLaunch,
	instance: Pick<InstanceDetails, "launch"> | undefined,
	os: Os,
): string | undefined => {
	const file = launchFile(app, instance);
	if (file) return isFilePattern(file) ? undefined : file;
	return executableFor(instance, os) ?? executableFor(app, os);
};

/**
 * Whether neither the app nor the instance names a file: an executable is
 * looked for. Never for a game a tool opens.
 */
const searchesExecutable = (
	app: AppLaunch,
	instance: Pick<InstanceDetails, "launch"> | undefined,
): boolean =>
	!launchFile(app, instance) &&
	!app.launch?.executable &&
	!instance?.launch?.executable;

/**
 * Whether the file it starts is the one its library entry keeps: found by
 * the executable search, or matched by its launch file's pattern.
 */
const remembersExecutable = (
	app: AppLaunch,
	instance: Pick<InstanceDetails, "launch"> | undefined,
): boolean =>
	searchesExecutable(app, instance) || isFilePattern(launchFile(app, instance));

/** Downloads that are part of a variant: untagged ones and those tagged for it. */
const downloadsFor = <T extends DownloadConfig>(downloads: T[], os: Os): T[] =>
	downloads.filter(
		(download) => !download.os?.length || download.os.includes(os),
	);

/**
 * Variants the registry offers for an instance: the systems its downloads are
 * tagged for, by their own os and that of the choice and option they are in
 * (every system when nothing is tagged), limited to those the app
 * has an executable for. An app that names none has the tagged systems, and
 * Windows when nothing is tagged.
 */
const instanceVariants = (app: AppLaunch, instance: InstanceLaunch): Os[] => {
	const tagged = taggedSystems([instance.tasks], isDownloadTask);
	// A tool opens it: any system, or those its files are for
	if (launchFile(app, instance))
		return OS_VALUES.filter((os) => tagged.size === 0 || tagged.has(os));
	if (searchesExecutable(app, instance))
		return OS_VALUES.filter((os) =>
			tagged.size === 0 ? os === "windows" : tagged.has(os),
		);
	return OS_VALUES.filter(
		(os) =>
			baseExecutable(app, instance, os) !== undefined &&
			(tagged.size === 0 || tagged.has(os)),
	);
};

/**
 * Variants this machine can use, preferred first. Linux prefers its native
 * variant and falls back to the Windows one through Proton.
 */
const hostVariants = (
	app: AppLaunch,
	instance: InstanceLaunch,
	host: Os | undefined = hostOs(),
): Os[] => {
	const offered = instanceVariants(app, instance);
	const usable: Os[] =
		host === "linux" ? ["linux", "windows"] : host ? [host] : [];
	return usable.filter((os) => offered.includes(os));
};

/**
 * The instance an app opens on: the first this machine can run, else the
 * first. `undefined` when the registry hides them all.
 */
const openingInstance = (
	app: AppLaunch & Pick<AppDetails, "instances">,
): InstanceDetails | undefined => {
	const visible = app.instances.filter((instance) => !instance.hidden);
	return (
		visible.find((instance) => hostVariants(app, instance).length > 0) ??
		visible[0]
	);
};

/** The variant an installed instance uses; `undefined` without an entry. */
const entryVariant = (entry: LibraryEntry | undefined): Os | undefined =>
	entry ? (entry.os ?? "windows") : undefined;

/**
 * The variant to show settings and mods for: the installed one, else the one
 * this machine would install. `undefined` when the machine can use none.
 */
const currentVariant = (
	app: AppLaunch,
	instance: InstanceLaunch,
	entry: LibraryEntry | undefined,
): Os | undefined => entryVariant(entry) ?? hostVariants(app, instance)[0];

/**
 * The variant found in a folder that has no library entry: the first one this
 * machine can use whose executable is there. `executables` gives the files
 * that count for a variant, when mods can bring one (see
 * mods.candidateExecutables); the app's own otherwise. For a variant with
 * none to look for, `search` says whether the folder has a file that may be
 * the game (see lib/instance/executable).
 */
const detectVariant = async (
	dir: string,
	app: AppLaunch,
	instance: InstanceLaunch,
	executables: (os: Os) => string[] = (os) => {
		const own = baseExecutable(app, instance, os);
		return own ? [own] : [];
	},
	search: (os: Os) => Promise<boolean> = async () => false,
): Promise<Os | undefined> => {
	for (const os of hostVariants(app, instance)) {
		const files = executables(os);
		if (!files.length && (await search(os))) return os;
		for (const executable of files)
			if (await exists(await join(dir, executable))) return os;
	}
	return undefined;
};

export type { Launchable };
export {
	baseExecutable,
	currentVariant,
	detectVariant,
	downloadsFor,
	entryVariant,
	executableFor,
	hostOs,
	hostOsName,
	hostVariants,
	instanceVariants,
	isFilePattern,
	launchFile,
	OS_NAMES,
	openingInstance,
	remembersExecutable,
	searchesExecutable,
};
