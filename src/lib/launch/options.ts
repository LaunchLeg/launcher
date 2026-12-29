import { INSTALL_DIR } from "#lib/launch/env.js";
import type { ArgsMode, LibraryEntry, UserPreset } from "#schema/library.js";
import type {
	AppDetails,
	ArgValue,
	Group,
	Os,
	PresetDetails,
} from "#schema/registry.js";

// Split a launch-argument string into individual argv tokens, keeping
// double-quoted segments together and dropping the surrounding quotes. A single
// combined string would otherwise be passed as one argument to the game.
const tokenizeArgs = (args: string): string[] =>
	args
		.match(/(?:[^\s"]+|"[^"]*")+/g)
		?.map((token) => token.replace(/"/g, "")) ?? [];

/**
 * A token as it is typed back into an argument string: in quotes when it has
 * spaces or is empty. Quotes inside one can't be kept (tokenizeArgs drops
 * them), so they are left out.
 */
const quoteArg = (token: string): string => {
	const plain = token.replace(/"/g, "");
	return !plain || /\s/.test(plain) ? `"${plain}"` : plain;
};

/** Tokens as one argument string; tokenizeArgs reads it back the same. */
const joinArgs = (tokens: string[]): string => tokens.map(quoteArg).join(" ");

// A registry's argument string as argv tokens. `{installDir}` becomes the
// instance's directory; it is put in after splitting, so a path with spaces
// stays one argument.
const expandArgs = (value: string, installDir: string): string[] =>
	tokenizeArgs(value).map((token) => token.split(INSTALL_DIR).join(installDir));

const forVariant = (os: Os) => (item: { os?: string[] }) =>
	!item.os?.length || item.os.includes(os);

/**
 * A registry's startup arguments for a variant, as argv tokens: the entries
 * for every system and for this one, in order.
 */
const registryArgs = (
	args: ArgValue[] | undefined,
	os: Os,
	installDir: string,
): string[] =>
	(args ?? [])
		.filter(forVariant(os))
		.flatMap((arg) => expandArgs(arg.value, installDir));

/**
 * The app's startup presets offered for a variant, in registry order. An id
 * counts once: the first preset with it for the variant.
 */
const presetsFor = (
	app: Pick<AppDetails, "presets">,
	os: Os | undefined,
): PresetDetails[] => {
	if (!os) return [];
	const seen = new Set<string>();
	return (app.presets ?? []).filter(forVariant(os)).filter((preset) => {
		if (seen.has(preset.id)) return false;
		seen.add(preset.id);
		return true;
	});
};

/** The app's preset groups, each id once (the first). */
const presetGroupsFor = (app: Pick<AppDetails, "presetGroups">): Group[] => {
	const seen = new Set<string>();
	return (app.presetGroups ?? []).filter((group) => {
		if (seen.has(group.id)) return false;
		seen.add(group.id);
		return true;
	});
};

/**
 * The presets offered for a variant as they are listed: under each group's
 * heading, then the ones without a group the app defines. No empty ones.
 */
const presetSections = (
	app: Pick<AppDetails, "presets" | "presetGroups">,
	os: Os | undefined,
): { group?: Group; presets: PresetDetails[] }[] => {
	const offered = presetsFor(app, os);
	const groups = presetGroupsFor(app);
	const known = new Set(groups.map((group) => group.id));
	return [
		...groups.map((group) => ({
			group,
			presets: offered.filter((preset) => preset.group === group.id),
		})),
		{
			group: undefined,
			presets: offered.filter(
				(preset) => !preset.group || !known.has(preset.group),
			),
		},
	].filter(({ presets }) => presets.length);
};

/** The group a preset is listed under, when the app defines it. */
const presetGroup = (
	app: Pick<AppDetails, "presetGroups">,
	preset: { group?: string },
): Group | undefined =>
	preset.group
		? presetGroupsFor(app).find((group) => group.id === preset.group)
		: undefined;

// Groups pick one preset at a time unless they say otherwise
const isExclusive = (group: Group | undefined) =>
	!!group && group.exclusive === true;

/**
 * The ids picked for an instance as stored: the list, else the one id the
 * first releases kept. `undefined`: nothing chosen, so the defaults.
 */
const pickedPresetIds = (
	entry: Pick<LibraryEntry, "launchPreset" | "launchPresets"> | undefined,
): string[] | undefined =>
	entry?.launchPresets ??
	(entry?.launchPreset ? [entry.launchPreset] : undefined);

/** A preset of either kind, as an instance uses it. */
type AnyPreset =
	| ({ kind: "registry" } & PresetDetails)
	| ({ kind: "user" } & UserPreset);

/**
 * The presets an instance uses: the registry's for the variant in registry
 * order, then the user's own in the order they were saved. `ids` not set
 * means the registry's default ones. Ids no longer offered are skipped, and
 * in an exclusive group only the first one picked counts.
 */
const selectedPresets = (
	app: Pick<AppDetails, "presets" | "presetGroups">,
	userPresets: UserPreset[] | undefined,
	os: Os | undefined,
	ids: string[] | undefined,
): AnyPreset[] => {
	const offered = presetsFor(app, os);
	const picked = ids
		? new Set(ids)
		: new Set(offered.filter((p) => p.default).map((p) => p.id));
	const taken = new Set<string>();
	const registry = offered.filter((preset) => {
		if (!picked.has(preset.id)) return false;
		const group = presetGroup(app, preset);
		if (!isExclusive(group) || !group) return true;
		if (taken.has(group.id)) return false;
		taken.add(group.id);
		return true;
	});
	return [
		...registry.map((preset) => ({ kind: "registry" as const, ...preset })),
		...(ids ? (userPresets ?? []) : [])
			.filter((preset) => picked.has(preset.id))
			.map((preset) => ({ kind: "user" as const, ...preset })),
	];
};

/**
 * The picked ids after picking or unpicking one. Picking one in an exclusive
 * group unpicks the others in it. Ids the registry no longer offers stay.
 */
const togglePreset = (
	app: Pick<AppDetails, "presets" | "presetGroups">,
	os: Os | undefined,
	picked: string[],
	id: string,
	on: boolean,
): string[] => {
	if (!on) return picked.filter((other) => other !== id);
	const offered = presetsFor(app, os);
	const preset = offered.find((p) => p.id === id);
	const group = preset && presetGroup(app, preset);
	const rivals = isExclusive(group)
		? new Set(
				offered
					.filter((p) => p.id !== id && p.group === group?.id)
					.map((p) => p.id),
			)
		: new Set<string>();
	return [...picked.filter((other) => !rivals.has(other) && other !== id), id];
};

/**
 * Whether the user's arguments add to the ones before them or replace them.
 * Not stored: replace when there are some, as before there was a choice, so
 * stored arguments keep starting the game the same way; else append.
 */
const effectiveArgsMode = (
	args: string | undefined,
	mode: ArgsMode | undefined,
): ArgsMode => mode ?? (args?.trim() ? "replace" : "append");

export type { AnyPreset };
export {
	effectiveArgsMode,
	expandArgs,
	forVariant,
	joinArgs,
	pickedPresetIds,
	presetGroup,
	presetGroupsFor,
	presetSections,
	presetsFor,
	quoteArg,
	registryArgs,
	selectedPresets,
	togglePreset,
	tokenizeArgs,
};
