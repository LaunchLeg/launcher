import { invokeCommand } from "#lib/core/errors.js";
import { isCancelled } from "#lib/download/index.js";
import {
	baseExecutable,
	downloadsFor,
	entryVariant,
	executableFor,
	launchFile,
	remembersExecutable,
} from "#lib/instance/variants.js";
import { pickedPresetIds, selectedPresets } from "#lib/launch/options.js";
import type { ModLaunch } from "#lib/launch/resolve.js";
import { byOrder } from "#lib/mods/order.js";
import {
	hasFilesFor,
	isSupportedMod,
	type ModPicks,
	modLaunch,
	modParts,
	modVersion,
	offeredVersions,
	settingTasks,
} from "#lib/mods/parts.js";
import { type StepTarget, taskSteps } from "#lib/tasks/steps.js";
import type { DownloadOptions, JobInput, PatchJob } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { JobRecord } from "#schema/queue.js";
import {
	type AppDetails,
	forInstance,
	type Group,
	type InstanceDetails,
	type ModDetails,
	type ModRef,
	type Os,
	type PatchDetails,
} from "#schema/registry.js";

type ModStage = ModDetails["when"];

/*
 * Mods can need other mods (requires) and rule others out (conflicts), each
 * at any version or at the versions listed. The registry is not checked for
 * these: unknown ids, a mod naming itself and cycles are all allowed, so
 * every walk below keeps track of where it went.
 */

// What the order goes by; the user's own mods need no others
type Sortable = Pick<ModDetails, "id"> & Partial<Pick<ModDetails, "requires">>;

const requiredIds = (mod: Sortable) =>
	(mod.requires ?? []).map((ref) => ref.mod);

/** What the rules between an instance's mods go by. */
interface ModRules {
	// The mods the instance offers, in registry order
	mods: ModDetails[];
	// The groups only one mod of which can be on
	exclusive: ReadonlySet<string>;
	// The exclusive groups one mod of which has to be on
	required: ReadonlySet<string>;
	// The variant, whose versions of each mod are offered
	os: Os;
	// The version a mod is at (picked, else its default); none for a mod
	// without versions
	versionOf: (mod: ModDetails) => string | undefined;
}

/** Whether a reference names `mod`, at the version it is at. */
const matches = (rules: ModRules, ref: ModRef, mod: ModDetails): boolean =>
	ref.mod === mod.id &&
	(!ref.versions || ref.versions.includes(rules.versionOf(mod) ?? ""));

/** The versions of `mod` offered for the variant that a reference accepts. */
const acceptedVersions = (
	rules: ModRules,
	ref: ModRef,
	mod: ModDetails,
): string[] =>
	offeredVersions(mod, rules.os)
		.map((version) => version.id)
		.filter((id) => !ref.versions || ref.versions.includes(id));

/** Whether two mods are in one exclusive group, so only one of them can be on. */
const sameGroup = (rules: ModRules, a: ModDetails, b: ModDetails): boolean =>
	a.id !== b.id &&
	!!a.group &&
	a.group === b.group &&
	rules.exclusive.has(a.group);

/**
 * Whether two mods can't be on together: either one names the other at the
 * version it is at, or they are in one exclusive group.
 */
const conflictsWith = (
	rules: ModRules,
	a: ModDetails,
	b: ModDetails,
): boolean =>
	a.id !== b.id &&
	(sameGroup(rules, a, b) ||
		(a.conflicts ?? []).some((ref) => matches(rules, ref, b)) ||
		(b.conflicts ?? []).some((ref) => matches(rules, ref, a)));

/**
 * Every mod among `mods` that `mod` needs, directly or through another one,
 * itself left out
 */
const requirementsOf = (mod: ModDetails, mods: ModDetails[]): ModDetails[] => {
	const seen = new Set([mod.id]);
	const found: ModDetails[] = [];
	const visit = (from: ModDetails) => {
		for (const id of requiredIds(from)) {
			if (seen.has(id)) continue;
			seen.add(id);
			const next = mods.find((m) => m.id === id);
			if (!next) continue;
			found.push(next);
			visit(next);
		}
	};
	visit(mod);
	return found;
};

/**
 * Every mod among `mods` that needs `mod`, directly or through another one,
 * itself left out
 */
const dependentsOf = (mod: ModDetails, mods: ModDetails[]): ModDetails[] =>
	mods.filter(
		(other) =>
			other.id !== mod.id &&
			requirementsOf(other, mods).some((m) => m.id === mod.id),
	);

/**
 * The mods in an order where each comes after the ones it needs; otherwise
 * the order they came in. Their files are fetched, and their variables and
 * arguments applied, in this order.
 */
const sortByRequirements = <T extends Sortable>(mods: T[]): T[] => {
	const sorted: T[] = [];
	const seen = new Set<string>();
	const visit = (mod: T) => {
		if (seen.has(mod.id)) return;
		seen.add(mod.id);
		for (const id of requiredIds(mod)) {
			const next = mods.find((m) => m.id === id);
			if (next) visit(next);
		}
		sorted.push(mod);
	};
	for (const mod of mods) visit(mod);
	return sorted;
};

/**
 * The mods in the order their files go in the folder: the one the user
 * picked (`order`, the entry's modOrder), each still after the ones it needs.
 */
const inLoadOrder = <T extends Sortable>(
	mods: T[],
	order: readonly string[] | undefined,
): T[] => sortByRequirements(byOrder(mods, order));

/** The ids of mods and the user's own ones in that order; those come last. */
const loadOrder = (
	mods: ModDetails[],
	localMods: readonly { id: string }[],
	order: readonly string[] | undefined,
): string[] =>
	inLoadOrder<Sortable>([...sortByRequirements(mods), ...localMods], order).map(
		(mod) => mod.id,
	);

/**
 * Mods the registry allows on an instance: those for every instance and
 * those for this one. A mod that has files, but none for the instance's
 * variant (or no version for it), is left out, and so is one that needs a
 * mod the instance does not get, or a version of it not offered for the
 * variant, since it could never be used. A mod this launcher can't use (see
 * isSupportedMod) is kept, to be shown; enabledMods leaves it out.
 */
const availableMods = (
	app: AppDetails,
	instance: InstanceDetails,
	os: Os,
): ModDetails[] => {
	let mods = (app.mods ?? []).filter(
		(mod) => forInstance(instance)(mod) && hasFilesFor(mod, os),
	);
	// Leaving one out may leave out the ones that need it
	for (;;) {
		const kept = mods.filter((mod) =>
			(mod.requires ?? []).every((ref) => {
				const required = mods.find((m) => m.id === ref.mod);
				return (
					!!required &&
					(!ref.versions ||
						offeredVersions(required, os).some((v) =>
							ref.versions?.includes(v.id),
						))
				);
			}),
		);
		if (kept.length === mods.length) return mods;
		mods = kept;
	}
};

/**
 * Whether a mod is on for an instance: the user's stored choice if there is
 * one, otherwise the mod's registry default. Works without a library entry,
 * so default mods apply to an instance that was never configured. This is
 * only the choice; whether the mod is used also depends on the other mods
 * (see resolveMods).
 */
const isModEnabled = (
	mod: ModDetails,
	entry: LibraryEntry | undefined,
): boolean => entry?.mods?.[mod.id] ?? mod.default ?? false;

/**
 * The mods that are used, out of those that are switched on: a mod is only
 * used while every mod it needs is used, at a version it accepts, and none
 * it conflicts with is. The switches can't get there, but defaults, older
 * choices and registry updates can. When two conflict, a mod the user turned
 * on wins over one that is on by default, then the one listed first in the
 * registry. Returned in the order sortByRequirements gives.
 */
const resolveMods = (
	rules: ModRules,
	isOn: (mod: ModDetails) => boolean,
	chosen: (mod: ModDetails) => boolean = () => false,
): ModDetails[] => {
	const { mods } = rules;
	const rank = (mod: ModDetails) =>
		(chosen(mod) ? 0 : mods.length) + mods.indexOf(mod);
	let on = mods.filter(isOn);
	for (;;) {
		const met = on.filter((mod) =>
			(mod.requires ?? []).every((ref) =>
				on.some((other) => matches(rules, ref, other)),
			),
		);
		if (met.length !== on.length) {
			on = met;
			continue;
		}
		// One conflict at a time, the first loser first: a mod that is dropped
		// no longer wins over the ones after it, and neither do those that
		// needed it
		const loser = on
			.flatMap((a) =>
				on.filter((b) => conflictsWith(rules, a, b) && rank(b) > rank(a)),
			)
			.sort((a, b) => rank(a) - rank(b))[0];
		if (!loser) return sortByRequirements(on);
		on = on.filter((mod) => mod !== loser);
	}
};

/**
 * Mods that are used on an instance. Allowed is not enabled: a mod has to be
 * switched on by the user or by its default, stored IDs the registry no
 * longer offers for this instance are ignored, and the mods' requirements and
 * conflicts are applied (see resolveMods).
 */
const enabledMods = (
	app: AppDetails,
	instance: InstanceDetails,
	entry: LibraryEntry | undefined,
	os: Os,
	stage?: ModStage,
): ModDetails[] =>
	resolveMods(
		modRules(
			app,
			instance,
			os,
			(mod) => modVersion(mod, entry, os)?.id,
			availableMods(app, instance, os).filter(isSupportedMod),
		),
		(mod) => isModEnabled(mod, entry),
		(mod) => entry?.mods?.[mod.id] !== undefined,
	).filter(
		(mod) =>
			!stage ||
			mod.when === stage ||
			// A required group's mod is part of the install, whatever its when
			(stage === "install" && inRequiredGroup(app, mod)),
	);

/**
 * The versions `group`'s mods need of the mods they require, where those are
 * at another one: the default when it is accepted, else the first one
 * offered that is. `clashes` names the mods of the group whose requirements
 * no version meets together.
 */
const neededVersions = (
	rules: ModRules,
	group: ModDetails[],
): { versions: Record<string, string>; clashes: ModDetails[] } => {
	const versions: Record<string, string> = {};
	const clashes = new Set<ModDetails>();
	for (const required of rules.mods) {
		const naming = group.flatMap((mod) =>
			(mod.requires ?? [])
				.filter((ref) => ref.mod === required.id && ref.versions)
				.map((ref) => ({ mod, ref })),
		);
		if (!naming.length) continue;
		const accepted = naming.reduce(
			(left, { ref }) =>
				left.filter((id) =>
					acceptedVersions(rules, ref, required).includes(id),
				),
			offeredVersions(required, rules.os).map((v) => v.id),
		);
		if (!accepted.length) {
			for (const { mod } of naming) clashes.add(mod);
			continue;
		}
		const now = rules.versionOf(required);
		if (now !== undefined && accepted.includes(now)) continue;
		const fallback = required.versions?.find((v) => v.default)?.id;
		versions[required.id] =
			fallback && accepted.includes(fallback) ? fallback : accepted[0];
	}
	return { versions, clashes: [...clashes] };
};

/**
 * The mods `mod` needs, directly or through another one, that aren't among
 * `used` at a version it accepts
 */
const unmetRequirements = (
	rules: ModRules,
	mod: ModDetails,
	used: ModDetails[],
): ModDetails[] =>
	[mod, ...requirementsOf(mod, rules.mods)]
		.flatMap((needing) =>
			(needing.requires ?? []).flatMap((ref) => {
				const required = rules.mods.find((m) => m.id === ref.mod);
				return required &&
					!(used.includes(required) && matches(rules, ref, required))
					? [required]
					: [];
			}),
		)
		.filter((m, index, all) => all.indexOf(m) === index);

/** The rules with some mods at other versions. */
const withVersions = (
	rules: ModRules,
	versions: Record<string, string>,
): ModRules => ({
	...rules,
	versionOf: (mod) => versions[mod.id] ?? rules.versionOf(mod),
});

/**
 * The wanted mods, other than `except`, that need a mod at a version the
 * rules no longer have it at
 */
const unmetBy = (
	rules: ModRules,
	changed: ReadonlySet<string>,
	wanted: (mod: ModDetails) => boolean,
	except: ReadonlySet<ModDetails> = new Set(),
): ModDetails[] =>
	rules.mods.filter(
		(other) =>
			wanted(other) &&
			!except.has(other) &&
			(other.requires ?? []).some((ref) => {
				const required = rules.mods.find((m) => m.id === ref.mod);
				return (
					!!required &&
					changed.has(required.id) &&
					!matches(rules, ref, required)
				);
			}),
	);

/** What switching a mod, or picking one of its versions, changes. */
interface ModToggle {
	// Mods turned on or off
	changes: Record<string, boolean>;
	// Versions picked, for the mods turned on to meet what needs them
	versions: Record<string, string>;
	// What stands in the way; nothing changes while there is any
	blockers: ModDetails[];
	// The required group it can't leave empty
	required?: string;
}

/**
 * What switching one mod changes, given which mods are wanted on now.
 * Turning a mod on turns on the mods it needs, at versions it accepts, and
 * turns off the other mods of its exclusive group (and the wanted mods that
 * need them): picking another one. It is refused, with no changes, while
 * any of them conflicts otherwise with a mod that is wanted, or with another
 * of them, while no version meets all that needs one, or while another
 * version would leave out a wanted mod that needs the one there is. Turning
 * a mod off turns off the mods that need it; it is refused for the last
 * wanted mod of a required group, which can only be switched to another one.
 */
const toggleMod = (
	rules: ModRules,
	mod: ModDetails,
	on: boolean,
	wanted: (mod: ModDetails) => boolean,
): ModToggle => {
	const { mods, required } = rules;
	const off = (mod: ModDetails) => [
		mod,
		...dependentsOf(mod, mods).filter(wanted),
	];
	if (!on) {
		if (
			mod.group &&
			required.has(mod.group) &&
			wanted(mod) &&
			!mods.some((other) => sameGroup(rules, mod, other) && wanted(other))
		)
			return { changes: {}, versions: {}, blockers: [], required: mod.group };
		return {
			changes: Object.fromEntries(off(mod).map((m) => [m.id, false])),
			versions: {},
			blockers: [],
		};
	}
	const group = [mod, ...requirementsOf(mod, mods)];
	const needed = neededVersions(rules, group);
	if (needed.clashes.length)
		return { changes: {}, versions: {}, blockers: needed.clashes };
	const next = withVersions(rules, needed.versions);
	// The others of the group step aside, with what needs them
	const replaced = mods.filter(
		(other) =>
			group.some((m) => sameGroup(rules, m, other)) &&
			wanted(other) &&
			!group.includes(other),
	);
	const leaving = new Set(replaced.flatMap(off));
	const blockers = [
		...mods.filter(
			(other) =>
				other !== mod &&
				!leaving.has(other) &&
				(group.includes(other) || wanted(other)) &&
				group.some((m) => conflictsWith(next, m, other)),
		),
		// Wanted mods that need a version another one replaces
		...unmetBy(
			next,
			new Set(Object.keys(needed.versions)),
			wanted,
			new Set([...leaving, ...group]),
		),
	];
	if (blockers.length)
		return { changes: {}, versions: {}, blockers: [...new Set(blockers)] };
	return {
		changes: Object.fromEntries([
			...[...leaving].map((m) => [m.id, false] as const),
			...group
				.filter((m) => m === mod || !wanted(m))
				.map((m) => [m.id, true] as const),
		]),
		versions: needed.versions,
		blockers: [],
	};
};

/**
 * What picking another version of a mod changes, given which mods are
 * wanted on now. While the mod is wanted, the wanted mods that need another
 * version of it turn off, with the mods that need them; it is refused while
 * a wanted mod rules out the new version.
 */
const pickModVersion = (
	rules: ModRules,
	mod: ModDetails,
	version: string,
	wanted: (mod: ModDetails) => boolean,
): ModToggle => {
	const picked = { versions: { [mod.id]: version } };
	if (!wanted(mod)) return { changes: {}, blockers: [], ...picked };
	const next = withVersions(rules, picked.versions);
	const blockers = rules.mods.filter(
		(other) =>
			other !== mod &&
			wanted(other) &&
			(other.conflicts ?? []).some((ref) => matches(next, ref, mod)),
	);
	if (blockers.length) return { changes: {}, versions: {}, blockers };
	const leaving = unmetBy(next, new Set([mod.id]), wanted).flatMap((m) => [
		m,
		...dependentsOf(m, rules.mods).filter(wanted),
	]);
	return {
		changes: Object.fromEntries(leaving.map((m) => [m.id, false])),
		blockers: [],
		...picked,
	};
};

/* Mod groups */

/** The group a mod is in, when the app defines it. */
const modGroupOf = (
	app: Pick<AppDetails, "modGroups">,
	mod: ModDetails,
): Group | undefined =>
	mod.group ? (app.modGroups ?? []).find((g) => g.id === mod.group) : undefined;

/** Whether a group is one only one of whose mods can be on. */
const isExclusiveGroup = (group: Group | undefined): boolean =>
	group?.exclusive === true;

/** Whether one of a group's mods has to be on (only an exclusive one can). */
const isRequiredGroup = (group: Group | undefined): boolean =>
	isExclusiveGroup(group) && group?.required === true;

/** Whether a mod is in one of the app's required groups. */
const inRequiredGroup = (
	app: Pick<AppDetails, "modGroups">,
	mod: ModDetails,
): boolean => isRequiredGroup(modGroupOf(app, mod));

/**
 * The required groups an instance has to pick a mod from: those with a mod
 * it offers for the variant.
 */
const requiredGroups = (
	app: AppDetails,
	instance: InstanceDetails,
	os: Os,
): Group[] => {
	const mods = availableMods(app, instance, os).filter(isSupportedMod);
	return (app.modGroups ?? []).filter(
		(group) =>
			isRequiredGroup(group) && mods.some((mod) => mod.group === group.id),
	);
};

/** The ids of the required groups. */
const requiredGroupIds = (
	app: AppDetails,
	instance: InstanceDetails,
	os: Os,
): Set<string> =>
	new Set(requiredGroups(app, instance, os).map((group) => group.id));

/**
 * The rules between the mods an instance offers for a variant (`mods`, all
 * of them by default), with each mod at the version `versionOf` gives.
 */
const modRules = (
	app: AppDetails,
	instance: InstanceDetails,
	os: Os,
	versionOf: ModRules["versionOf"],
	mods: ModDetails[] = availableMods(app, instance, os),
): ModRules => ({
	mods,
	os,
	versionOf,
	exclusive: new Set(
		(app.modGroups ?? []).filter(isExclusiveGroup).map((group) => group.id),
	),
	required: requiredGroupIds(app, instance, os),
});

/** The required groups none of whose mods is used. */
const unmetGroups = (
	app: AppDetails,
	instance: InstanceDetails,
	entry: LibraryEntry | undefined,
	os: Os,
): Group[] => {
	const used = enabledMods(app, instance, entry, os);
	return requiredGroups(app, instance, os).filter(
		(group) => !used.some((mod) => mod.group === group.id),
	);
};

/** The mods of a group the instance offers, in registry order. */
const groupMods = (
	app: AppDetails,
	instance: InstanceDetails,
	os: Os,
	groupId: string,
): ModDetails[] =>
	availableMods(app, instance, os)
		.filter(isSupportedMod)
		.filter((mod) => mod.group === groupId);

/**
 * The executable of the first picked preset that names one. None for a game
 * a tool opens: it starts no program of its own.
 */
const presetExecutable = (
	app: AppDetails,
	instance: InstanceDetails,
	entry: LibraryEntry | undefined,
	os: Os,
): string | undefined => {
	if (launchFile(app, instance)) return undefined;
	for (const preset of selectedPresets(
		app,
		undefined,
		os,
		pickedPresetIds(entry),
	)) {
		const file =
			preset.kind === "registry" && executableFor({ launch: preset }, os);
		if (file) return file;
	}
	return undefined;
};

/**
 * The file the registry says an instance starts: the executable of the first
 * used mod that brings one (its picked version's, else its own), else a picked
 * preset's, else the instance's, else the app's. `undefined` when none names one, and the file
 * is looked for (see lib/instance/executable).
 */
const declaredExecutable = (
	app: AppDetails,
	instance: InstanceDetails,
	entry: LibraryEntry | undefined,
	os: Os,
): string | undefined => {
	for (const mod of enabledMods(app, instance, entry, os)) {
		const own =
			executableFor(modVersion(mod, entry, os), os) ?? executableFor(mod, os);
		if (own) return own;
	}
	return (
		presetExecutable(app, instance, entry, os) ??
		baseExecutable(app, instance, os)
	);
};

/** Every executable a mod can bring for a variant: its own and its versions'. */
const modExecutables = (mod: ModDetails, os: Os): string[] =>
	[mod, ...(mod.versions ?? [])].flatMap((owner) => {
		const file = executableFor(owner, os);
		return file ? [file] : [];
	});

/**
 * The file an instance starts: the registry's (see declaredExecutable), else,
 * for an app that names none, the one found in its files or picked by the
 * user, as the library entry keeps it for its variant. Install checks look for it too.
 */
const instanceExecutable = (
	app: AppDetails,
	instance: InstanceDetails,
	entry: LibraryEntry | undefined,
	os: Os,
): string | undefined =>
	declaredExecutable(app, instance, entry, os) ??
	(remembersExecutable(app, instance) && entryVariant(entry) === os
		? entry?.executable
		: undefined);

/**
 * Every executable an instance could start for a variant: the app's and the
 * ones its required groups' mods bring. Finding any of them in a folder means
 * the instance is there.
 */
const candidateExecutables = (
	app: AppDetails,
	instance: InstanceDetails,
	os: Os,
): string[] => {
	const own = baseExecutable(app, instance, os);
	const fromMods = requiredGroups(app, instance, os).flatMap((group) =>
		groupMods(app, instance, os, group.id).flatMap((mod) =>
			modExecutables(mod, os),
		),
	);
	return [...new Set([...(own ? [own] : []), ...fromMods])];
};

/**
 * The mod choices a folder's files point to: per required group, the first
 * mod whose executable `has` finds is on and the others of the group off.
 * A group none of whose executables is there is left to its default. For a
 * folder added without a library entry, so the instance starts what is
 * there rather than the group's default.
 */
const foundGroupPicks = async (
	app: AppDetails,
	instance: InstanceDetails,
	os: Os,
	has: (file: string) => Promise<boolean>,
): Promise<Record<string, boolean>> => {
	const picks: Record<string, boolean> = {};
	for (const group of requiredGroups(app, instance, os)) {
		const mods = groupMods(app, instance, os, group.id);
		let found: ModDetails | undefined;
		search: for (const mod of mods)
			for (const file of modExecutables(mod, os))
				if (await has(file)) {
					found = mod;
					break search;
				}
		if (found) for (const mod of mods) picks[mod.id] = mod === found;
	}
	return picks;
};

/**
 * Queue entries for the given mods' downloads that belong to a variant: the
 * mod's own and its picked version's, from its picked alternative.
 */
const modDownloads = (
	mods: ModDetails[],
	entry: ModPicks | undefined,
	instanceId: string,
	installDir: string,
	os: Os,
): DownloadOptions[] =>
	mods.flatMap((mod) =>
		downloadsFor(modParts(mod, entry, os).downloads, os).map((download) => ({
			instanceId,
			installDir,
			download,
			modId: mod.id,
			os,
		})),
	);

/**
 * Library update that records the user's choice for one mod, keeping every
 * other stored choice (including ones for mods the registry no longer offers).
 * Turning a default mod off is stored as `false`.
 */
const modChoice =
	(modId: string, on: boolean) =>
	(entry: LibraryEntry): Pick<LibraryEntry, "mods"> => ({
		mods: { ...(entry.mods ?? {}), [modId]: on },
	});

/* Mod runs: a mod's tasks and settings, as a patch of the queue */

const MOD_RUN_PREFIX = "mod:";

/**
 * The steps of the given mods' files for a variant (see taskSteps): each
 * mod's version's downloads and patch tasks, then the mod's, with those of
 * the options picked. Each run of adjacent patch tasks is one patch in its
 * place, `mod:<id>`, then `mod:<id>:2` and on; they never mark the
 * instance's patches pending.
 */
const modSteps = (
	mods: ModDetails[],
	entry: ModPicks | undefined,
	target: StepTarget,
): JobInput[] =>
	mods.flatMap((mod) =>
		taskSteps(modParts(mod, entry, target.os).resolved, target, {
			id: (k) => `${MOD_RUN_PREFIX}${mod.id}${k > 1 ? `:${k}` : ""}`,
			name: mod.name,
			when: "launch",
			modId: mod.id,
		}),
	);

/**
 * The config files a mod's settings write (only values the user set: see
 * settingTasks), as a patch of its own, `mod:<id>:settings`: a settings run
 * never takes the place of a tasks run waiting in the queue, nor the other
 * way round. `undefined` when there is nothing to write.
 */
const modSettingsRun = (
	mod: ModDetails,
	entry: Pick<LibraryEntry, "modVersions" | "modSettings"> | undefined,
	os: Os,
): PatchDetails | undefined => {
	const tasks = settingTasks(mod, entry, os);
	return tasks.length
		? {
				id: `${MOD_RUN_PREFIX}${mod.id}:settings`,
				name: mod.name,
				when: "launch",
				tasks,
			}
		: undefined;
};

/**
 * What runs once a mod's files are removed, as a patch of the queue: its
 * version's cleanup and its own when it is turned off (`off`), only the
 * version's when another version replaces it (`version`). Goes by the
 * version in `entry`, the one whose files were there.
 */
const modCleanupRun = (
	mod: ModDetails,
	entry: ModPicks | undefined,
	os: Os,
	which: "off" | "version",
): PatchDetails | undefined => {
	const tasks = modParts(mod, entry, os).cleanup[which];
	return tasks.length
		? {
				id: `${MOD_RUN_PREFIX}${mod.id}:${which === "off" ? "off" : "cleanup"}`,
				name: mod.name,
				when: "launch",
				tasks,
			}
		: undefined;
};

interface ModInstallDeps {
	appId: string;
	// The download manager's enqueue: settles when the steps and the patches
	// queued with them finished
	enqueue: (
		steps: JobInput[],
		options?: { patches?: PatchJob; record?: JobRecord },
	) => Promise<void>;
	// The instance's library entry as it is now
	getEntry: () => LibraryEntry | undefined;
	// Records the user's choice for one mod
	setModChoice: (modId: string, on: boolean) => Promise<void>;
	// What the player keeps in the folder (folderKeep)
	keep?: string[];
}

/**
 * Downloads mods' files and runs their tasks (see modSteps), then writes
 * their settings (see modSettingsRun), and records the result per mod: a mod reads as on only once
 * all of its files arrived and its tasks ran, and one that failed reads as off,
 * so it never looks installed without its files. A mod that already reads
 * right keeps following its registry default. Each mod is queued on its own,
 * the mods it needs first, so one failing does not decide the others, except
 * that a mod also reads as off when a mod it needs in the same batch did not
 * arrive. The failure itself is reported by the download manager. A cancelled
 * download decides nothing: the choice stays as it was, so a default mod is
 * not switched off by a cancel, and neither are the mods that needed it.
 */
const installMods = (
	mods: ModDetails[],
	instanceId: string,
	installDir: string,
	os: Os,
	{ appId, enqueue, getEntry, setModChoice, keep }: ModInstallDeps,
): Promise<void> => {
	// Whether each mod's own files arrived and its tasks ran; undefined when
	// cancelled (a script the user declined counts as that)
	const sorted = inLoadOrder(mods, getEntry()?.modOrder);
	const arrived = new Map(
		sorted.map((mod) => {
			const entry = getEntry();
			const job = (patches: PatchDetails[]) =>
				patches.length
					? { patches: { appId, instanceId, installDir, patches } }
					: undefined;
			const settings = modSettingsRun(mod, entry, os);
			return [
				mod.id,
				enqueue(
					modSteps([mod], entry, { appId, instanceId, installDir, os, keep }),
					{ record: { kind: "mod", appId, instanceId, modId: mod.id } },
				).then(
					() => {
						// The settings go over its files once they are in place.
						// A file that can't take them is reported, but the mod's
						// files are there, so it stays on.
						if (settings) enqueue([], job([settings])).catch(() => {});
						return true;
					},
					(err) => (isCancelled(err) ? undefined : false),
				),
			];
		}),
	);
	// Whether each mod and everything it needs in the batch arrived. Built in
	// requirement order, so a mod finds the results of the ones it needs; in a
	// cycle, a mod not built yet is left out.
	const usable = new Map<string, Promise<boolean | undefined>>();
	for (const mod of sorted) {
		const needed = requiredIds(mod).flatMap((id) => {
			const result = usable.get(id);
			return result ? [result] : [];
		});
		usable.set(
			mod.id,
			Promise.all([arrived.get(mod.id), ...needed]).then(([own, ...rest]) =>
				own === false || rest.includes(false)
					? false
					: own === undefined || rest.includes(undefined)
						? undefined
						: true,
			),
		);
	}
	return Promise.all(
		sorted.map(async (mod) => {
			const installed = await usable.get(mod.id);
			if (installed === undefined) return;
			if (isModEnabled(mod, getEntry()) !== installed)
				await setModChoice(mod.id, installed);
		}),
	).then(() => undefined);
};

/**
 * Removes the files a mod lists for when it is turned off (its `remove`, or
 * its version's: see modParts), from the instance folder only (see
 * mods::remove), but none the player keeps (folderKeep). Resolves with how
 * many went; a folder that is not there has nothing to remove.
 */
const removeModFiles = (
	remove: string[] | undefined,
	installDir: string,
	keep: string[] = [],
) =>
	remove?.length
		? invokeCommand<number>("remove_files", {
				dir: installDir,
				patterns: remove,
				...(keep.length && { keep }),
			})
		: Promise.resolve(0);

/** What the used mods add to a launch, for resolveLaunchOptions. */
const modLaunches = (
	mods: ModDetails[],
	entry: Pick<LibraryEntry, "modVersions" | "modSettings"> | undefined,
	os: Os,
	installDir: string,
): ModLaunch[] => mods.map((mod) => modLaunch(mod, entry, os, installDir));

const matchesSearch = (mod: ModDetails, query: string): boolean => {
	const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
	const haystack = `${mod.name} ${mod.description ?? ""}`.toLowerCase();
	return terms.every((term) => haystack.includes(term));
};

export type { ModInstallDeps, ModRules, ModStage, ModToggle };
export {
	availableMods,
	candidateExecutables,
	conflictsWith,
	declaredExecutable,
	dependentsOf,
	enabledMods,
	foundGroupPicks,
	groupMods,
	inLoadOrder,
	inRequiredGroup,
	installMods,
	instanceExecutable,
	isExclusiveGroup,
	isModEnabled,
	loadOrder,
	MOD_RUN_PREFIX,
	matchesSearch,
	modChoice,
	modCleanupRun,
	modDownloads,
	modGroupOf,
	modLaunches,
	modRules,
	modSettingsRun,
	modSteps,
	neededVersions,
	pickModVersion,
	removeModFiles,
	requiredGroupIds,
	requiredGroups,
	requirementsOf,
	resolveMods,
	sameGroup,
	sortByRequirements,
	toggleMod,
	unmetGroups,
	unmetRequirements,
};
