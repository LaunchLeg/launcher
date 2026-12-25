import { isModEnabled, loadOrder } from "#lib/mods/core.js";
import {
	modVersion,
	offeredVersions,
	type SettingValue,
	settingDefault,
	settingsFor,
	storedSetting,
} from "#lib/mods/parts.js";
import { isChoice } from "#lib/tasks/resolve.js";
import type { LibraryEntry, LocalMod } from "#schema/library.js";
import type { KnownSetting, ModDetails, Os } from "#schema/registry.js";

/**
 * The Mods screen's draft: one flat record, so the settings page's draft
 * badge and PendingBar count every kind of change alike. Keys say what they
 * hold:
 *
 * - `on:<mod>`: whether a registry mod is wanted
 * - `version:<mod>`: the version picked
 * - `choice:<mod>/<choice>`: the option picked in one of its choices;
 *   `""` for none, so the default one offered with the version picked
 * - `set:<mod>/<setting>`: a setting's value; `""` forgets it (Reset)
 * - `local:<mod>`: whether one of the user's own mods is on
 * - `order:`: the mods' order (see lib/mods/order), as orderValue writes it
 */

type DraftValue = boolean | string | number;
type ModsDraft = Record<string, DraftValue>;

const onKey = (modId: string) => `on:${modId}`;
const versionKey = (modId: string) => `version:${modId}`;
const choiceKey = (modId: string, choiceId: string) =>
	`choice:${modId}/${choiceId}`;

/**
 * The choices a mod and its versions define, by id: each with the ids of the
 * options any of them has.
 */
const definedChoices = (mod: ModDetails): Map<string, Set<string>> => {
	const choices = new Map<string, Set<string>>();
	for (const task of [
		...mod.tasks,
		...(mod.versions ?? []).flatMap((version) => version.tasks ?? []),
	]) {
		if (!isChoice(task)) continue;
		const options = choices.get(task.id) ?? new Set();
		for (const option of task.options) options.add(option.id);
		choices.set(task.id, options);
	}
	return choices;
};
const settingKey = (modId: string, settingId: string) =>
	`set:${modId}/${settingId}`;
const localKey = (modId: string) => `local:${modId}`;
const ORDER_KEY = "order:";

/** An order of mod ids as one value of the draft, and back. */
const orderValue = (ids: readonly string[]) => ids.join("\n");
const orderIds = (value: DraftValue | undefined): string[] =>
	typeof value === "string" && value ? value.split("\n") : [];

/** What is stored now, as the draft is compared with it. */
const savedDraft = (
	mods: ModDetails[],
	localMods: LocalMod[],
	entry: LibraryEntry | undefined,
	os: Os | undefined,
): ModsDraft => {
	const saved: ModsDraft = {};
	for (const mod of mods) {
		saved[onKey(mod.id)] = isModEnabled(mod, entry);
		if (!os) continue;
		if (offeredVersions(mod, os).length)
			saved[versionKey(mod.id)] = modVersion(mod, entry, os)?.id ?? "";
		// The pick itself, blank when there is none (or the mod dropped it):
		// the version the draft picks may offer it, or start from another
		// first one, as it will once applied
		for (const [choiceId, options] of definedChoices(mod)) {
			const picked = entry?.modChoices?.[mod.id]?.[choiceId];
			saved[choiceKey(mod.id, choiceId)] =
				picked && options.has(picked) ? picked : "";
		}
		for (const setting of settingsFor(mod, os))
			saved[settingKey(mod.id, setting.id)] =
				storedSetting(mod, setting, entry) ?? "";
	}
	for (const mod of localMods) saved[localKey(mod.id)] = mod.enabled;
	saved[ORDER_KEY] = orderValue(loadOrder(mods, localMods, entry?.modOrder));
	return saved;
};

/** The value a setting shows: the draft's or stored one, else its default. */
const shownSetting = (
	setting: KnownSetting,
	value: DraftValue | undefined,
): SettingValue =>
	value === undefined || value === "" ? settingDefault(setting) : value;

/** The draft's changes, by what they change. */
interface ModsChanges {
	on: { mod: ModDetails; on: boolean }[];
	versions: { mod: ModDetails; version: string }[];
	// The options picked, by choice id
	choices: { mod: ModDetails; choices: Record<string, string> }[];
	// `undefined` forgets the value
	settings: {
		mod: ModDetails;
		values: Record<string, SettingValue | undefined>;
	}[];
	local: { mod: LocalMod; on: boolean }[];
	order?: string[];
}

/**
 * Sorts a draft's changes by kind. Keys of mods that are no longer offered
 * are left out.
 */
const sortChanges = (
	changes: Partial<ModsDraft>,
	mods: ModDetails[],
	localMods: LocalMod[],
): ModsChanges => {
	const sorted: ModsChanges = {
		on: [],
		versions: [],
		choices: [],
		settings: [],
		local: [],
	};
	const settings = new Map<ModDetails, ModsChanges["settings"][number]>();
	const choices = new Map<ModDetails, ModsChanges["choices"][number]>();
	for (const [key, value] of Object.entries(changes)) {
		if (value === undefined) continue;
		const at = key.indexOf(":");
		const kind = key.slice(0, at);
		const rest = key.slice(at + 1);
		if (key === ORDER_KEY) {
			sorted.order = orderIds(value);
			continue;
		}
		if (kind === "local") {
			const mod = localMods.find((m) => m.id === rest);
			if (mod) sorted.local.push({ mod, on: value === true });
			continue;
		}
		const nested = kind === "set" || kind === "choice";
		const modId = nested ? rest.slice(0, rest.indexOf("/")) : rest;
		const mod = mods.find((m) => m.id === modId);
		if (!mod) continue;
		if (kind === "on") sorted.on.push({ mod, on: value === true });
		else if (kind === "version" && typeof value === "string" && value)
			sorted.versions.push({ mod, version: value });
		else if (kind === "choice" && typeof value === "string" && value) {
			const change = choices.get(mod) ?? { mod, choices: {} };
			change.choices[rest.slice(rest.indexOf("/") + 1)] = value;
			if (!choices.has(mod)) {
				choices.set(mod, change);
				sorted.choices.push(change);
			}
		} else if (kind === "set") {
			const settingId = rest.slice(rest.indexOf("/") + 1);
			const change = settings.get(mod) ?? { mod, values: {} };
			change.values[settingId] = value === "" ? undefined : value;
			if (!settings.has(mod)) {
				settings.set(mod, change);
				sorted.settings.push(change);
			}
		}
	}
	return sorted;
};

export type { DraftValue, ModsChanges, ModsDraft };
export {
	choiceKey,
	definedChoices,
	localKey,
	ORDER_KEY,
	onKey,
	orderIds,
	orderValue,
	savedDraft,
	settingKey,
	shownSetting,
	sortChanges,
	versionKey,
};
