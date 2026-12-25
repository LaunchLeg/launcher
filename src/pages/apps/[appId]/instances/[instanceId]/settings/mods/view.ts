import type { useDraft } from "#components/settings/draft.js";
import type { Translate } from "#lib/core/i18n.js";
import { activeWork, workPercent } from "#lib/download/work.js";
import {
	conflictsWith,
	isModEnabled,
	loadOrder,
	type ModToggle,
	modRules,
	pickModVersion,
	resolveMods,
	toggleMod,
	unmetRequirements,
} from "#lib/mods/core.js";
import {
	choiceKey,
	definedChoices,
	localKey,
	type ModsDraft,
	ORDER_KEY,
	onKey,
	orderIds,
	orderValue,
	settingKey,
	versionKey,
} from "#lib/mods/draft.js";
import { overlapOf, type SharedFile } from "#lib/mods/order.js";
import {
	isSupportedMod,
	modChoices,
	offeredVersions,
	pickModChoices,
	settingsFor,
} from "#lib/mods/parts.js";
import {
	allOffDraft,
	currentSelection,
	profileDraft,
} from "#lib/mods/profiles.js";
import type { OfferedChoice, Picks } from "#lib/tasks/resolve.js";
import {
	type DownloadItem,
	DownloadStatus,
	isPending,
	type WorkPhase,
} from "#schema/download.js";
import type { LibraryEntry, LocalMod } from "#schema/library.js";
import type {
	AppDetails,
	InstanceDetails,
	ModDetails,
	Os,
} from "#schema/registry.js";

type ModStatus =
	| { state: "queued" }
	// `phase` is what its files go through, when nothing of it downloads
	| { state: "downloading"; percent?: number; phase?: WorkPhase }
	| undefined;

/** Mods named in a sentence. */
const modNames = (mods: ModDetails[]) => mods.map((mod) => mod.name).join(", ");

interface ViewContext {
	appData: AppDetails;
	instanceData: InstanceDetails;
	entry: LibraryEntry;
	variant: Os | undefined;
	mods: ModDetails[];
	localMods: LocalMod[];
	draft: ReturnType<typeof useDraft<ModsDraft>>;
	downloadState: DownloadItem[];
	sharedFiles: SharedFile[];
	// Nothing can change (the game runs, changes are being applied)
	frozen: boolean;
	t: Translate;
}

/**
 * The mods as the screen shows them, draft included: which are on, why one
 * can't be, and what changing one puts in the draft.
 */
const modsView = ({
	appData,
	instanceData,
	entry,
	variant,
	mods,
	localMods,
	draft,
	downloadState,
	sharedFiles,
	frozen,
	t,
}: ViewContext) => {
	// No mods are offered without a variant
	const os = variant ?? "windows";
	// The version shown: the draft's pick, else the stored one
	const shownVersion = (mod: ModDetails) => {
		const id = draft.value(versionKey(mod.id));
		return typeof id === "string" && id ? id : undefined;
	};
	// The groups and requirements the switches follow, with each mod at the
	// version shown
	const rules = modRules(appData, instanceData, os, shownVersion, mods);

	// Where a mod's unfinished downloads stand: waiting in the queue, or
	// running, with how far they got when their size is known
	const statusOf = (mod: ModDetails): ModStatus => {
		const items = downloadState.filter(
			(item) =>
				item.modId === mod.id &&
				item.installDir === entry.installPath &&
				isPending(item),
		);
		if (!items.length) return undefined;
		if (items.every((item) => item.status === DownloadStatus.Queued))
			return { state: "queued" };
		const work = items.map(activeWork).find((work) => !!work);
		if (work) {
			const percent = workPercent(work);
			return {
				state: "downloading",
				phase: work.phase,
				percent: percent === undefined ? undefined : Math.floor(percent),
			};
		}
		const total = items.reduce((sum, item) => sum + item.total.size, 0);
		const done = items.reduce((sum, item) => sum + item.progress.size, 0);
		return {
			state: "downloading",
			percent:
				total > 0 ? Math.min(100, Math.floor((done / total) * 100)) : undefined,
		};
	};

	/* Switches and versions */

	// What the switch shows: the draft, else what is recorded
	const wanted = (mod: ModDetails) => draft.value(onKey(mod.id)) === true;
	const wantedLocal = (mod: LocalMod) => draft.value(localKey(mod.id)) === true;
	const switchPending = (mod: ModDetails) => draft.isPending(onKey(mod.id));

	// Turning a mod on brings the mods it needs along (and takes the others of
	// its group out), and turning one off takes the mods that need it along,
	// all as changes to apply
	const fillToggle = ({ changes, versions }: ModToggle) => {
		for (const [id, value] of Object.entries(changes))
			draft.set(onKey(id), value);
		for (const [id, version] of Object.entries(versions))
			draft.set(versionKey(id), version);
	};
	const setWanted = (mod: ModDetails, on: boolean) =>
		fillToggle(toggleMod(rules, mod, on, wanted));
	// Another version can turn off the mods that need the one there is; a
	// mod that rules it out keeps it from being picked
	const setVersion = (mod: ModDetails, version: string) => {
		const picked = pickModVersion(rules, mod, version, wanted);
		if (!picked.blockers.length) fillToggle(picked);
	};
	const versionBlockers = (mod: ModDetails, version: string) =>
		pickModVersion(rules, mod, version, wanted).blockers;
	// The wanted mods that conflict with this one or with a mod it needs, so it
	// can't be turned on while they are
	const blockersOf = (mod: ModDetails) =>
		wanted(mod) ? [] : toggleMod(rules, mod, true, wanted).blockers;
	// The last mod of a required group can't be turned off, only replaced
	const lastOfGroup = (mod: ModDetails) =>
		wanted(mod) && !!toggleMod(rules, mod, false, wanted).required;
	// A switch can't move while it is blocked, or while it would switch a mod
	// whose files are still on the way, itself or one it takes along
	const switchLocked = (mod: ModDetails) =>
		!isSupportedMod(mod) ||
		blockersOf(mod).length > 0 ||
		lastOfGroup(mod) ||
		Object.keys(toggleMod(rules, mod, !wanted(mod), wanted).changes).some(
			(id) => {
				const other = mods.find((m) => m.id === id);
				return !!other && !!statusOf(other);
			},
		);
	// Wanted mods that would not be used: something they need is off, or they
	// conflict with another one. Only older choices and defaults get there.
	const used = resolveMods(
		rules,
		wanted,
		(mod) => switchPending(mod) || entry.mods?.[mod.id] !== undefined,
	);
	const unusedReason = (mod: ModDetails) => {
		if (!wanted(mod) || used.includes(mod)) return undefined;
		const missing = unmetRequirements(rules, mod, used);
		if (missing.length)
			return t("settings.mods.unused.needs", { names: modNames(missing) });
		return t("settings.mods.unused.conflicts", {
			names: modNames(used.filter((m) => conflictsWith(rules, m, mod))),
		});
	};
	// The versions a mod is offered in here, when there is a choice
	const versionChoices = (mod: ModDetails) => {
		const versions = variant ? offeredVersions(mod, variant) : [];
		return versions.length > 1 && isSupportedMod(mod) ? versions : [];
	};

	/* Choices and settings */

	// The choices offered with the version shown, and the options shown: the
	// draft's picks while offered, else each choice's default
	const shownChoices = (
		mod: ModDetails,
	): { offered: OfferedChoice[]; picks: Picks } => {
		if (!variant) return { offered: [], picks: {} };
		const version = (mod.versions ?? []).find(
			(v) => v.id === shownVersion(mod),
		);
		const picked: Record<string, string> = {};
		for (const id of definedChoices(mod).keys()) {
			const value = draft.value(choiceKey(mod.id, id));
			if (typeof value === "string" && value) picked[id] = value;
		}
		return {
			offered: modChoices(mod, version, variant),
			picks: pickModChoices(mod, version, variant, picked),
		};
	};
	// Whether the draft changes one of a mod's settings
	const settingsPending = (mod: ModDetails) =>
		!!variant &&
		settingsFor(mod, variant).some((s) =>
			draft.isPending(settingKey(mod.id, s.id)),
		);
	// Whether it changes anything about a mod
	const changed = (mod: ModDetails) =>
		switchPending(mod) ||
		draft.isPending(versionKey(mod.id)) ||
		[...definedChoices(mod).keys()].some((id) =>
			draft.isPending(choiceKey(mod.id, id)),
		) ||
		settingsPending(mod);

	/* The load order */

	// The order, draft included, of all the mods and of those wanted
	const order = loadOrder(mods, localMods, orderIds(draft.value(ORDER_KEY)));
	const defaultOrder = loadOrder(mods, localMods, undefined);
	const nameById = (id: string) =>
		[...mods, ...localMods].find((mod) => mod.id === id)?.name ?? id;
	const wantedOrder = order.filter((id) => {
		const local = localMods.find((mod) => mod.id === id);
		return local ? wantedLocal(local) : used.some((mod) => mod.id === id);
	});
	const setOrder = (ids: string[]) => draft.set(ORDER_KEY, orderValue(ids));
	// `id` in the place of the wanted mod before or after it. A mod can't go
	// before one it needs: then nothing changes.
	const movedInOrder = (id: string, by: -1 | 1) => {
		const other = wantedOrder[wantedOrder.indexOf(id) + by];
		if (!other) return undefined;
		const next = loadOrder(
			mods,
			localMods,
			order.map((at) => (at === id ? other : at === other ? id : at)),
		);
		const place = (list: string[]) => list.indexOf(id) - list.indexOf(other);
		return Math.sign(place(next)) === Math.sign(place(order))
			? undefined
			: next;
	};
	const overlapText = (id: string) => {
		const overlap = overlapOf(sharedFiles, wantedOrder, id);
		return (
			overlap &&
			t("settings.mods.order.overlap", {
				names: overlap.others.map(nameById).join(", "),
				files: overlap.files,
				won: overlap.won,
			})
		);
	};

	/* All of them at once */

	// Puts changes to many mods in the draft
	const fillDraft = (values: ModsDraft) => {
		for (const [key, value] of Object.entries(values)) draft.set(key, value);
	};
	const allOff = Object.fromEntries(
		Object.entries(allOffDraft(mods, localMods, entry, rules)).filter(
			([key]) => draft.value(key) === true,
		),
	);

	return {
		entry,
		variant,
		mods,
		draft,
		frozen,
		rules,
		shownVersion,
		statusOf,
		wanted,
		wantedLocal,
		switchPending,
		setWanted,
		setVersion,
		versionBlockers,
		blockersOf,
		lastOfGroup,
		switchLocked,
		unusedReason,
		versionChoices,
		shownChoices,
		settingsPending,
		changed,
		wantedOrder,
		nameById,
		setOrder,
		movedInOrder,
		overlapText,
		// Back to the registry's order; not set when it is that already
		resetOrder:
			orderValue(order) === orderValue(defaultOrder)
				? undefined
				: () => setOrder(defaultOrder),
		// Turns every mod off; not set when none is on
		turnAllOff: Object.keys(allOff).length
			? () => fillDraft(allOff)
			: undefined,
		// The mods as they are stored, for a profile
		selection: () => currentSelection(mods, localMods, entry, os),
		// Puts a profile in the draft, and returns what of it can't be used
		takeSelection: (data: Parameters<typeof profileDraft>[0]) => {
			const { draft: values, issues } = profileDraft(data, {
				mods,
				localMods,
				entry,
				os,
				rules,
			});
			fillDraft(values);
			return issues;
		},
		enabledCount: resolveMods(
			rules,
			(mod) => isModEnabled(mod, entry),
			(mod) => entry.mods?.[mod.id] !== undefined,
		).length,
	};
};

type ModsView = ReturnType<typeof modsView>;

export type { ModStatus, ModsView };
export { modNames, modsView };
