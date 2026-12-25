import { foldName } from "#lib/library/search.js";
import {
	availableMods,
	inRequiredGroup,
	type ModRules,
	modDownloads,
	toggleMod,
} from "#lib/mods/core.js";
import { isSupportedMod, type ModPicks } from "#lib/mods/parts.js";
import type { Picks } from "#lib/tasks/resolve.js";
import {
	type AppDetails,
	type InstanceDetails,
	type ModDetails,
	modKind,
	type Os,
} from "#schema/registry.js";

/*
 * The updates and DLC the install dialog offers to install along with the
 * game. What the user picks there is recorded like a switch in the mods
 * settings (see toggleMod), so the mods they need come along at versions
 * they accept, and the ones that need a mod turned off go with it.
 */

/** The picks made in the dialog, over the mods' stored choices. */
interface AddonPicks {
	changes: Record<string, boolean>;
	versions: Record<string, string>;
}

const NO_PICKS: AddonPicks = { changes: {}, versions: {} };

const WORDS = /[\p{L}\p{M}\p{N}]+/gu;
// What splits a game's name from the rest: " - " or ": "
const AFTER_GAME = /^[™®©]*(?:\s+[-–—|:]|:)\s+(\S.*)$/u;

/**
 * The updates and DLC of an instance that can be picked to install with it:
 * offered for the variant, installed with the game rather than before each
 * launch, and not in a required group (picked on their own).
 */
const offeredAddons = (
	app: AppDetails,
	instance: InstanceDetails,
	os: Os,
): ModDetails[] =>
	availableMods(app, instance, os).filter(
		(mod) =>
			modKind(mod) !== "mod" &&
			mod.when !== "launch" &&
			isSupportedMod(mod) &&
			!inRequiredGroup(app, mod),
	);

/** The rules with each mod at the version picked in the dialog, if any. */
const pickedRules = (rules: ModRules, picks: AddonPicks): ModRules => ({
	...rules,
	versionOf: (mod) => picks.versions[mod.id] ?? rules.versionOf(mod),
});

/** Whether a mod is to be on: picked in the dialog, else as it is now. */
const addonOn =
	(picks: AddonPicks, isOn: (mod: ModDetails) => boolean) =>
	(mod: ModDetails) =>
		picks.changes[mod.id] ?? isOn(mod);

/** What checking or unchecking one changes. */
interface AddonToggle {
	// The picks after it; none while it is refused
	picks?: AddonPicks;
	// What stands in the way of checking it
	blockers: ModDetails[];
}

/**
 * The picks once `mod` is checked or unchecked, with `isOn` saying what is
 * on in the dialog before it (the mod picked in each required group, the
 * mods on now for the rest). Refused while a mod conflicts with it, or no
 * version suits all that need one.
 */
const toggleAddon = (
	rules: ModRules,
	picks: AddonPicks,
	mod: ModDetails,
	on: boolean,
	isOn: (mod: ModDetails) => boolean,
): AddonToggle => {
	const toggled = toggleMod(
		pickedRules(rules, picks),
		mod,
		on,
		addonOn(picks, isOn),
	);
	if (toggled.blockers.length || toggled.required)
		return { blockers: toggled.blockers };
	return {
		picks: {
			changes: { ...picks.changes, ...toggled.changes },
			versions: { ...picks.versions, ...toggled.versions },
		},
		blockers: [],
	};
};

/**
 * The picks once all of `mods` are checked or unchecked, one after another
 * as toggleAddon does. One that is refused stays as it is, and so does one
 * that would turn off another that is on (they exclude each other).
 */
const toggleAddons = (
	rules: ModRules,
	picks: AddonPicks,
	mods: ModDetails[],
	on: boolean,
	isOn: (mod: ModDetails) => boolean,
): AddonPicks =>
	mods.reduce((current, mod) => {
		const wanted = addonOn(current, isOn);
		if (wanted(mod) === on) return current;
		const next = toggleAddon(rules, current, mod, on, isOn).picks;
		if (!next) return current;
		const nextWanted = addonOn(next, isOn);
		return on && rules.mods.some((m) => wanted(m) && !nextWanted(m))
			? current
			: next;
	}, picks);

/**
 * An update's or DLC's name without the game's at its start, as a list of
 * them all repeats it: "Game: The Map Pack" and "Game - The Map Pack" are
 * "The Map Pack" of "Game". Case and punctuation in the game's name may
 * differ; a name that only starts with the same words is kept whole.
 */
const addonName = (name: string, game: string): string => {
	const gameWords = foldName(game).match(WORDS) ?? [];
	let end = 0;
	let count = 0;
	for (const word of name.matchAll(WORDS)) {
		if (count === gameWords.length) break;
		if (foldName(word[0]) !== gameWords[count]) return name;
		end = word.index + word[0].length;
		count++;
	}
	if (!count || count < gameWords.length) return name;
	return name.slice(end).match(AFTER_GAME)?.[1] ?? name;
};

/**
 * The downloads of the updates and DLC to be installed, at the versions
 * picked, for the size the dialog shows and checks the disk for.
 */
const addonDownloads = (
	addons: ModDetails[],
	isOn: (mod: ModDetails) => boolean,
	picks: AddonPicks,
	entry: ModPicks | undefined,
	instanceId: string,
	os: Os,
) =>
	modDownloads(
		addons.filter(addonOn(picks, isOn)),
		{
			modChoices: entry?.modChoices,
			modVersions: { ...(entry?.modVersions ?? {}), ...picks.versions },
		},
		instanceId,
		"",
		os,
	);

/**
 * The options recorded for the mods' choices with the ones picked in the
 * dialog over them, mod by mod: a mod's other choices keep their picks.
 */
const mergeModOptions = (
	recorded: Readonly<Record<string, Picks>> | undefined,
	picked: Readonly<Record<string, Picks>>,
): Record<string, Picks> | undefined => {
	if (!Object.keys(picked).length) return recorded;
	const merged: Record<string, Picks> = { ...(recorded ?? {}) };
	for (const [modId, picks] of Object.entries(picked))
		merged[modId] = { ...merged[modId], ...picks };
	return merged;
};

export type { AddonPicks, AddonToggle };
export {
	addonDownloads,
	addonName,
	addonOn,
	mergeModOptions,
	NO_PICKS,
	offeredAddons,
	pickedRules,
	toggleAddon,
	toggleAddons,
};
