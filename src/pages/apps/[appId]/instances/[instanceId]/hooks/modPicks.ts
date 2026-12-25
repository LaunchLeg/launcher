import { useLibrary } from "#components/providers/library.js";
import { downloadKey } from "#lib/download/index.js";
import { instanceFiles } from "#lib/instance/choices.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import {
	type AddonPicks,
	addonDownloads,
	addonOn,
	mergeModOptions,
	NO_PICKS,
	offeredAddons,
	toggleAddon,
	toggleAddons,
} from "#lib/mods/addons.js";
import {
	enabledMods,
	groupMods,
	inRequiredGroup,
	modRules,
	neededVersions,
	requiredGroups,
	requirementsOf,
} from "#lib/mods/core.js";
import { modVersion } from "#lib/mods/parts.js";
import type { Picks } from "#lib/tasks/resolve.js";
import type { GroupChoice } from "#pages/apps/[appId]/instances/[instanceId]/components/requiredMods.js";
import type { DownloadEstimate } from "#pages/apps/[appId]/instances/[instanceId]/hooks/estimate.js";
import type { PickState } from "#pages/apps/[appId]/instances/[instanceId]/hooks/pickState.js";
import type { Variants } from "#pages/apps/[appId]/instances/[instanceId]/hooks/variant.js";
import type { ModDetails, Os } from "#schema/registry.js";

interface ModPicksOptions extends LaunchTarget {
	pickState: PickState;
	variants: Variants;
	estimate: DownloadEstimate;
}

/**
 * The mods the install dialog installs along: the one of each required group,
 * and the updates and DLC checked, with what they all download.
 */
const useModPicks = ({
	appId,
	instanceId,
	appData,
	instanceData,
	pickState: {
		groupPicks,
		setGroupPicks,
		addonPicks,
		setAddonPicks,
		modOptions,
	},
	variants: { variant, choicesFor },
	estimate: { probedSizes, loadSizes, loadManifests },
}: ModPicksOptions) => {
	const library = useLibrary();

	// The required groups to pick a mod from, and the pick in each: the
	// user's, else the mod that is on, else the group's default, else its
	// first
	const groupChoices: GroupChoice[] = variant
		? requiredGroups(appData, instanceData, variant).map((group) => ({
				group,
				mods: groupMods(appData, instanceData, variant, group.id),
			}))
		: [];
	const usedMods = variant
		? enabledMods(
				appData,
				instanceData,
				library.getEntry(appId, instanceId),
				variant,
			)
		: [];
	const picks = Object.fromEntries(
		groupChoices.flatMap(({ group, mods }) => {
			const mod =
				mods.find((m) => m.id === groupPicks[group.id]) ??
				mods.find((m) => usedMods.includes(m)) ??
				mods.find((m) => m.default) ??
				mods[0];
			return mod ? [[group.id, mod.id]] : [];
		}),
	);
	// Another mod picked in a required group: in the install dialog, the
	// updates and DLC that needed the one before go off, and so do the
	// checked ones it can't be used with
	const pickGroupMod = (groupId: string, modId: string) => {
		setGroupPicks((prev) => ({ ...prev, [groupId]: modId }));
		const mod = groupChoices
			.find((choice) => choice.group.id === groupId)
			?.mods.find((m) => m.id === modId);
		if (!variant || !mod) return;
		const rules = rulesFor(variant);
		const isOn = dialogOnFor(variant);
		let current = addonPicks;
		for (let round = 0; round <= addons.length; round++) {
			const toggled = toggleAddon(rules, current, mod, true, isOn);
			if (toggled.picks) {
				applyAddonPicks(toggled.picks);
				return;
			}
			const inTheWay = toggled.blockers.filter((m) => addons.includes(m));
			if (!inTheWay.length) return;
			for (const blocker of inTheWay)
				current =
					toggleAddon(rules, current, blocker, false, isOn).picks ?? current;
		}
	};
	// Records the picks: each picked mod on, the others of its group off, and
	// the mods they need at versions they accept; with the updates and DLC
	// checked in the install dialog and the mods' options picked there, when
	// it is that dialog
	const recordPicks = (
		addons: AddonPicks = NO_PICKS,
		options: Record<string, Picks> = {},
	) =>
		library.updateEntry(appId, instanceId, (current) => {
			const picked = groupChoices.flatMap(({ group, mods }) =>
				mods.filter((mod) => picks[group.id] === mod.id),
			);
			const rules =
				variant &&
				modRules(
					appData,
					instanceData,
					variant,
					(mod) =>
						addons.versions[mod.id] ?? modVersion(mod, current, variant)?.id,
				);
			const versions = rules
				? neededVersions(
						rules,
						picked.flatMap((mod) => [mod, ...requirementsOf(mod, rules.mods)]),
					).versions
				: {};
			return {
				mods: {
					...(current.mods ?? {}),
					...addons.changes,
					...Object.fromEntries(
						groupChoices.flatMap(({ group, mods }) =>
							mods.map((mod) => [mod.id, picks[group.id] === mod.id]),
						),
					),
				},
				modVersions: {
					...(current.modVersions ?? {}),
					...addons.versions,
					...versions,
				},
				modChoices: mergeModOptions(current.modChoices, options),
			};
		});

	// The updates and DLC the install dialog offers. What is on in the dialog:
	// the mod picked in each required group, the mods on now for the rest,
	// and over them what was checked or unchecked there.
	const addons = variant ? offeredAddons(appData, instanceData, variant) : [];
	const dialogOnFor = (os: Os, groupPicked: Record<string, string> = picks) => {
		const on =
			os === variant
				? usedMods
				: enabledMods(
						appData,
						instanceData,
						library.getEntry(appId, instanceId),
						os,
					);
		return (mod: ModDetails) =>
			inRequiredGroup(appData, mod)
				? Object.values(groupPicked).includes(mod.id)
				: on.includes(mod);
	};
	const addonIsOn = addonOn(
		addonPicks,
		variant ? dialogOnFor(variant) : () => false,
	);
	const rulesFor = (os: Os) => {
		const entry = library.getEntry(appId, instanceId);
		return modRules(
			appData,
			instanceData,
			os,
			(m) => modVersion(m, entry, os)?.id,
		);
	};
	// The mods' options as the install dialog has them: the ones recorded,
	// with those picked there over them
	const dialogModPicks = (options: Record<string, Picks> = modOptions) => {
		const entry = library.getEntry(appId, instanceId);
		return {
			modVersions: entry?.modVersions,
			modChoices: mergeModOptions(entry?.modChoices, options),
		};
	};
	// The files of the ones checked, as their downloads go into the totals
	const addonDownloadsFor = (
		os: Os,
		addonsPicked: AddonPicks,
		options: Record<string, Picks> = modOptions,
	) =>
		addonDownloads(
			offeredAddons(appData, instanceData, os),
			dialogOnFor(os),
			addonsPicked,
			dialogModPicks(options),
			instanceId,
			os,
		);

	// Steam downloads have a manifest that gives their size; the others are
	// asked for theirs (see probeSize). Only the options picked: another's
	// Steam download must not ask the user to sign in.
	const downloadsFor = (
		os: Os,
		wanted?: Picks,
		addonsPicked = addonPicks,
		options = modOptions,
	) => [
		...instanceFiles(instanceData, os, choicesFor(os, wanted)),
		...addonDownloadsFor(os, addonsPicked, options).map(
			({ download }) => download,
		),
	];
	const steamDownloadsFor = (
		os: Os,
		wanted?: Picks,
		addonsPicked = addonPicks,
		options = modOptions,
	) =>
		downloadsFor(os, wanted, addonsPicked, options).filter(
			(d) => d.source === "steam",
		);
	const otherDownloadsFor = (
		os: Os,
		wanted?: Picks,
		addonsPicked = addonPicks,
		options = modOptions,
	) =>
		downloadsFor(os, wanted, addonsPicked, options).filter(
			(d) => d.source !== "steam",
		);
	// The dialog's picks of updates and DLC from now on, with the sizes of
	// what they download; a mod of a required group they turn on becomes
	// its group's pick
	const applyAddonPicks = (next: AddonPicks) => {
		if (!variant) return;
		setAddonPicks(next);
		for (const { group, mods } of groupChoices) {
			const turned = mods.find(
				(m) => next.changes[m.id] === true && picks[group.id] !== m.id,
			);
			if (turned) setGroupPicks((prev) => ({ ...prev, [group.id]: turned.id }));
		}
		loadSizes(otherDownloadsFor(variant, undefined, next));
		loadManifests(steamDownloadsFor(variant, undefined, next));
	};
	// Checking or unchecking an update or DLC, with what it needs or what
	// needs it; one refused (a conflict) stays as it is
	const pickAddon = (mod: ModDetails, on: boolean) => {
		if (!variant) return;
		const { picks: next } = toggleAddon(
			rulesFor(variant),
			addonPicks,
			mod,
			on,
			dialogOnFor(variant),
		);
		if (next) applyAddonPicks(next);
	};
	// The same for several at once
	const pickAddons = (mods: ModDetails[], on: boolean) => {
		if (!variant) return;
		const next = toggleAddons(
			rulesFor(variant),
			addonPicks,
			mods,
			on,
			dialogOnFor(variant),
		);
		if (next !== addonPicks) applyAddonPicks(next);
	};
	// What stands in the way of checking one
	const addonBlockers = (mod: ModDetails) =>
		!variant || addonIsOn(mod)
			? []
			: toggleAddon(
					rulesFor(variant),
					addonPicks,
					mod,
					true,
					dialogOnFor(variant),
				).blockers;
	// What an update or DLC downloads, once checked and its size is read;
	// undefined while unknown (or from Steam, counted in the total)
	const addonSize = (mod: ModDetails) => {
		if (!variant || !addonIsOn(mod)) return undefined;
		const files = addonDownloadsFor(variant, addonPicks).filter(
			(d) => d.modId === mod.id,
		);
		let bytes = 0;
		for (const { download } of files) {
			const size =
				download.source === "steam"
					? undefined
					: probedSizes[downloadKey(download)];
			if (!size) return undefined;
			bytes += size.download;
		}
		return bytes;
	};

	return {
		groupChoices,
		picks,
		pickGroupMod,
		recordPicks,
		addons,
		addonIsOn,
		applyAddonPicks,
		pickAddon,
		pickAddons,
		addonBlockers,
		addonSize,
		rulesFor,
		dialogModPicks,
		steamDownloadsFor,
		otherDownloadsFor,
	};
};

type ModPicks = ReturnType<typeof useModPicks>;

export type { ModPicks };
export default useModPicks;
