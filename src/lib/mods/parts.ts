import { INSTALL_DIR } from "#lib/launch/env.js";
import { tokenizeArgs } from "#lib/launch/options.js";
import type { ModLaunch, ModLaunchPart } from "#lib/launch/resolve.js";
import {
	allTasks,
	type OfferedChoice,
	offeredChoices,
	type Picks,
	pickAll,
	resolveTasks,
	tasksForAny,
} from "#lib/tasks/resolve.js";
import { isPatchTask } from "#lib/tasks/steps.js";
import type { LibraryEntry } from "#schema/library.js";
import {
	type DownloadConfig,
	type EnvVar,
	isDownloadTask,
	isKnownSetting,
	isKnownTarget,
	isKnownTask,
	type JsonValue,
	type KnownSetting,
	type KnownTarget,
	type KnownTask,
	type ModDetails,
	type ModVersion,
	type OptionTask,
	type Os,
	type PatchTask,
	type Task,
	tasksFor,
} from "#schema/registry.js";

/*
 * What a mod is made of for one instance: its picked version's tasks, then
 * its own, with the options picked in their choices, its variables and
 * arguments, and the values of its settings. Mod objects are never copied:
 * the lists in core.ts compare them by identity, so everything here is read
 * through these accessors.
 */

type SettingValue = string | number | boolean;

// The user's picks for a mod that decide its files
type ModPicks = Pick<LibraryEntry, "modVersions" | "modChoices">;

const forOs =
	(os: Os) =>
	(item: { os?: string[] }): boolean =>
		!item.os?.length || item.os.includes(os);

/**
 * A version's tasks and the mod's, as the lists of tasks they are: the
 * version's come first, so the mod's tasks find its files in place. Their
 * choices with one id are one.
 */
const modTaskLists = (
	mod: ModDetails,
	version: ModVersion | undefined,
): Task[][] => [version?.tasks ?? [], mod.tasks];

/* Versions */

/**
 * The versions offered for a variant, in registry order: one with files has
 * to have some for it.
 */
const offeredVersions = (mod: ModDetails, os: Os): ModVersion[] =>
	(mod.versions ?? [])
		.filter(forOs(os))
		.filter(
			(version) =>
				!allTasks([version.tasks ?? []]).some(isDownloadTask) ||
				tasksForAny([version.tasks ?? []], os).some(isDownloadTask),
		);

/**
 * The version an instance uses: the one the user picked while it is offered,
 * else the default, else the first. `undefined` for a mod without versions.
 */
const modVersion = (
	mod: ModDetails,
	entry: ModPicks | undefined,
	os: Os,
): ModVersion | undefined => {
	const offered = offeredVersions(mod, os);
	const picked = entry?.modVersions?.[mod.id];
	return (
		offered.find((v) => v.id === picked) ??
		offered.find((v) => v.default) ??
		offered[0]
	);
};

/* Choices */

/**
 * The choices a mod offers for a variant with a version, with the options
 * that are: the mod's and the version's, one per id.
 */
const modChoices = (
	mod: ModDetails,
	version: ModVersion | undefined,
	os: Os,
): OfferedChoice[] => offeredChoices(modTaskLists(mod, version), os);

/**
 * The options a mod uses with a version: `wanted` while offered, else each
 * choice's default, else its first option offered.
 */
const pickModChoices = (
	mod: ModDetails,
	version: ModVersion | undefined,
	os: Os,
	wanted: Picks | undefined,
): Picks => pickAll(modChoices(mod, version, os), wanted);

/** The options an instance's mod uses, with its picked version. */
const modPicks = (
	mod: ModDetails,
	entry: ModPicks | undefined,
	os: Os,
): Picks =>
	pickModChoices(
		mod,
		modVersion(mod, entry, os),
		os,
		entry?.modChoices?.[mod.id],
	);

/** A mod's parts with one version (or none) on top. */
interface ModParts {
	version?: ModVersion;
	// Every task for the variant, in order: see modSteps
	resolved: OptionTask[];
	downloads: DownloadConfig[];
	// The version's patch tasks and the mod's, for the variant
	tasks: PatchTask[];
	// What runs once its files are removed: the version's cleanup when it
	// changes, both when the mod is turned off
	cleanup: { version: PatchTask[]; off: PatchTask[] };
	remove?: string[];
}

// The tasks for the variant: the version's, then the mod's, with those of
// the options picked
const partsWith = (
	mod: ModDetails,
	version: ModVersion | undefined,
	picks: Picks,
	os: Os,
): ModParts => {
	const tasks = resolveTasks(modTaskLists(mod, version), os, picks);
	return {
		version,
		resolved: tasks,
		downloads: tasks.filter(isDownloadTask),
		tasks: tasks.filter(isPatchTask),
		cleanup: {
			version: tasksFor(version?.cleanup ?? [], os),
			off: tasksFor([...(version?.cleanup ?? []), ...(mod.cleanup ?? [])], os),
		},
		remove: version?.remove ?? mod.remove,
	};
};

/** What a mod brings to an instance, with its picked version and options. */
const modParts = (
	mod: ModDetails,
	entry: ModPicks | undefined,
	os: Os,
): ModParts => {
	const version = modVersion(mod, entry, os);
	return partsWith(
		mod,
		version,
		pickModChoices(mod, version, os, entry?.modChoices?.[mod.id]),
		os,
	);
};

/**
 * What a mod brings with a given version and options, such as the ones
 * picked but not applied yet. An option that is not offered with the
 * version gives way to its choice's default.
 */
const modPartsWith = (
	mod: ModDetails,
	os: Os,
	picks: { version?: string; choices?: Picks },
): ModParts => {
	const version = (mod.versions ?? []).find((v) => v.id === picks.version);
	return partsWith(
		mod,
		version,
		pickModChoices(mod, version, os, picks.choices),
		os,
	);
};

/**
 * Whether a mod can be offered for a variant by its files: one with versions
 * needs one offered, and one with files needs some for it.
 */
const hasFilesFor = (mod: ModDetails, os: Os): boolean => {
	const offered = offeredVersions(mod, os);
	if (mod.versions?.length && !offered.length) return false;
	const lists = [mod.tasks, ...offered.map((version) => version.tasks ?? [])];
	return (
		!allTasks(lists).some(isDownloadTask) ||
		tasksForAny(lists, os).some(isDownloadTask)
	);
};

/* Settings */

/** The settings offered for a variant, the ones this launcher knows. */
const settingsFor = (mod: ModDetails, os: Os): KnownSetting[] =>
	(mod.settings ?? []).filter(isKnownSetting).filter(forOs(os));

/** The value a setting starts with. */
const settingDefault = (setting: KnownSetting): SettingValue => {
	switch (setting.type) {
		case "toggle":
			return setting.default;
		case "select":
			return setting.options.some((o) => o.value === setting.default)
				? (setting.default as string)
				: setting.options[0].value;
		case "text":
			return setting.default;
		case "number":
			return setting.default;
	}
};

/** Whether a value fits a setting as the registry has it now. */
const fitsSetting = (setting: KnownSetting, value: unknown): boolean => {
	switch (setting.type) {
		case "toggle":
			return typeof value === "boolean";
		case "select":
			return (
				typeof value === "string" &&
				setting.options.some((o) => o.value === value)
			);
		case "text": {
			if (typeof value !== "string") return false;
			if (!setting.pattern) return true;
			try {
				return new RegExp(setting.pattern).test(value);
			} catch {
				// A pattern this engine can't read rules nothing out
				return true;
			}
		}
		case "number":
			return (
				typeof value === "number" &&
				Number.isFinite(value) &&
				(setting.min === undefined || value >= setting.min) &&
				(setting.max === undefined || value <= setting.max) &&
				(!setting.integer || Number.isInteger(value))
			);
	}
};

/**
 * The value the user stored for a setting, while it still fits. One that no
 * longer does (an option that went, a range that changed) counts as unset.
 */
const storedSetting = (
	mod: ModDetails,
	setting: KnownSetting,
	entry: Pick<LibraryEntry, "modSettings"> | undefined,
): SettingValue | undefined => {
	const value = entry?.modSettings?.[mod.id]?.[setting.id];
	return fitsSetting(setting, value) ? value : undefined;
};

/** The value a setting has: the one stored, else its default. */
const settingValue = (
	mod: ModDetails,
	setting: KnownSetting,
	entry: Pick<LibraryEntry, "modSettings"> | undefined,
): SettingValue =>
	storedSetting(mod, setting, entry) ?? settingDefault(setting);

/**
 * What a target makes of a value: `undefined` when it isn't used for it
 * (`if`, or `map` to null), else the mapped value or the value itself.
 */
const targetValue = (
	target: KnownTarget,
	value: SettingValue,
): JsonValue | undefined => {
	const key = String(value);
	if (target.if && !target.if.some((wanted) => String(wanted) === key))
		return undefined;
	const mapped =
		target.map && Object.hasOwn(target.map, key) ? target.map[key] : value;
	return mapped === null ? undefined : mapped;
};

// {value} put in, and `{installDir}` too where a path may be
const fillIn = (template: string, value: JsonValue, installDir?: string) => {
	const text = template
		.split("{value}")
		.join(typeof value === "string" ? value : JSON.stringify(value));
	return installDir === undefined
		? text
		: text.split(INSTALL_DIR).join(installDir);
};

/**
 * The variables and arguments a mod's settings add, one part per setting
 * that adds something. Defaults count: these only last for the launch.
 */
const settingLaunchParts = (
	mod: ModDetails,
	entry: Pick<LibraryEntry, "modSettings"> | undefined,
	os: Os,
	installDir: string,
): ModLaunchPart[] =>
	settingsFor(mod, os).flatMap((setting) => {
		const value = settingValue(mod, setting, entry);
		const env: EnvVar[] = [];
		const argv: string[] = [];
		for (const target of setting.targets.filter(isKnownTarget)) {
			const used = targetValue(target, value);
			if (used === undefined) continue;
			if (target.type === "env")
				env.push({
					name: target.name,
					value: fillIn(target.value ?? "{value}", used, installDir),
					append: target.append,
				});
			else if (target.type === "args")
				// Split first, so a value with spaces stays one argument
				argv.push(
					...tokenizeArgs(target.value).map((token) =>
						fillIn(token, used, installDir),
					),
				);
		}
		return env.length || argv.length ? [{ part: setting.name, env, argv }] : [];
	});

/**
 * Config-file tasks that write the settings the user set. A setting left at
 * its default writes nothing, so the file keeps its own value until the user
 * takes it over. The files are created when they aren't there.
 */
const settingTasks = (
	mod: ModDetails,
	entry: Pick<LibraryEntry, "modSettings"> | undefined,
	os: Os,
): KnownTask[] =>
	settingsFor(mod, os).flatMap((setting) => {
		const value = storedSetting(mod, setting, entry);
		if (value === undefined) return [];
		return setting.targets
			.filter(isKnownTarget)
			.flatMap((target): KnownTask[] => {
				if (target.type !== "config") return [];
				const used = targetValue(target, value);
				if (used === undefined) return [];
				const written =
					target.value === undefined
						? used
						: typeof target.value === "string"
							? fillIn(target.value, used)
							: target.value;
				return [
					{
						type: "patch",
						kind: target.format,
						file: target.file,
						set: [{ path: target.path, value: written }],
						create: true,
					},
				];
			});
	});

/* Together */

/**
 * Whether this launcher can use the mod: it knows every task, setting and
 * target type in it. One it can't is shown, asking for an update, and never
 * used.
 */
const isSupportedMod = (mod: ModDetails): boolean =>
	allTasks([
		mod.tasks,
		...(mod.versions ?? []).map((v) => v.tasks ?? []),
	]).every((task) => isDownloadTask(task) || isKnownTask(task as PatchTask)) &&
	[
		...(mod.cleanup ?? []),
		...(mod.versions ?? []).flatMap((version) => version.cleanup ?? []),
	].every(isKnownTask) &&
	(mod.settings ?? []).every(
		(setting) =>
			isKnownSetting(setting) && setting.targets.every(isKnownTarget),
	);

/**
 * What a used mod adds to a launch: its own variables and arguments, its
 * version's, then its settings'.
 */
const modLaunch = (
	mod: ModDetails,
	entry: Pick<LibraryEntry, "modVersions" | "modSettings"> | undefined,
	os: Os,
	installDir: string,
): ModLaunch => {
	const version = modVersion(mod, entry, os);
	return {
		id: mod.id,
		name: mod.name,
		parts: [
			{ env: mod.launch?.env, args: mod.launch?.args },
			...(version
				? [
						{
							part: version.name,
							env: version.launch?.env,
							args: version.launch?.args,
						},
					]
				: []),
			...settingLaunchParts(mod, entry, os, installDir),
		],
	};
};

/** Library update that records the version picked for one mod. */
const modVersionChoice =
	(modId: string, versionId: string) =>
	(entry: LibraryEntry): Pick<LibraryEntry, "modVersions"> => ({
		modVersions: { ...(entry.modVersions ?? {}), [modId]: versionId },
	});

/**
 * Library update that records the options picked in one mod's choices,
 * keeping its other picks.
 */
const modChoicesChoice =
	(modId: string, picks: Picks) =>
	(entry: LibraryEntry): Pick<LibraryEntry, "modChoices"> => ({
		modChoices: {
			...(entry.modChoices ?? {}),
			[modId]: { ...(entry.modChoices?.[modId] ?? {}), ...picks },
		},
	});

/**
 * Library update that records setting values for one mod. `undefined`
 * forgets a value, so the setting follows its default again and its files
 * are left alone. Values of other settings and mods are kept.
 */
const modSettingsChoice =
	(modId: string, values: Record<string, SettingValue | undefined>) =>
	(entry: LibraryEntry): Pick<LibraryEntry, "modSettings"> => {
		const own = { ...(entry.modSettings?.[modId] ?? {}) };
		for (const [id, value] of Object.entries(values)) {
			if (value === undefined) delete own[id];
			else own[id] = value;
		}
		const all = { ...(entry.modSettings ?? {}) };
		if (Object.keys(own).length) all[modId] = own;
		else delete all[modId];
		return { modSettings: Object.keys(all).length ? all : undefined };
	};

export type { ModParts, ModPicks, SettingValue };
export {
	fitsSetting,
	hasFilesFor,
	isPatchTask,
	isSupportedMod,
	modChoices,
	modChoicesChoice,
	modLaunch,
	modParts,
	modPartsWith,
	modPicks,
	modSettingsChoice,
	modTaskLists,
	modVersion,
	modVersionChoice,
	offeredVersions,
	pickModChoices,
	settingDefault,
	settingLaunchParts,
	settingsFor,
	settingTasks,
	settingValue,
	storedSetting,
	targetValue,
};
