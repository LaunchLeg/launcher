import { readTextFile, stat } from "@tauri-apps/plugin-fs";
import { LauncherError } from "#lib/core/errors.js";
import {
	isModEnabled,
	loadOrder,
	type ModRules,
	resolveMods,
} from "#lib/mods/core.js";
import {
	choiceKey,
	definedChoices,
	localKey,
	type ModsDraft,
	ORDER_KEY,
	onKey,
	orderValue,
	settingKey,
	versionKey,
} from "#lib/mods/draft.js";
import {
	fitsSetting,
	isSupportedMod,
	modVersion,
	offeredVersions,
	pickModChoices,
	settingsFor,
	storedSetting,
} from "#lib/mods/parts.js";
import type { LibraryEntry, LocalMod } from "#schema/library.js";
import {
	isPlainAddress,
	type ModProfile,
	type ModProfileData,
	PROFILE_FORMAT,
	PROFILE_PREFIX,
	PROFILE_VERSION,
	type SharedProfile,
	sharedProfileSchema,
} from "#schema/modProfile.js";
import { type ModDetails, modKind, type Os } from "#schema/registry.js";

/*
 * Mod profiles (see schema/modProfile): an instance's selection of mods,
 * saved under a name for the game, used on any of its versions and shared as
 * a file or a code. Using one only fills the mods screen's draft: nothing
 * changes before the user applies it.
 */

const INVALID = "errors.mod_profile.invalid";
const OTHER_GAME = "errors.mod_profile.other_game";

// More than any real profile takes, packed or not
const MAX_TEXT = 1024 * 1024;

/**
 * The text of a file with a profile, of any game; undefined when it holds
 * something else. Its content is only checked by readProfile.
 */
const readProfileFile = async (path: string): Promise<string | undefined> => {
	if ((await stat(path)).size > MAX_TEXT) return undefined;
	const text = await readTextFile(path);
	try {
		return JSON.parse(text)?.format === PROFILE_FORMAT ? text : undefined;
	} catch {
		return undefined;
	}
};

/**
 * An instance's selection as it is stored: every mod it offers, on or off,
 * with the version, options and settings picked for it, and their order.
 * Changes not applied yet are left out.
 */
const currentSelection = (
	mods: ModDetails[],
	localMods: LocalMod[],
	entry: LibraryEntry | undefined,
	os: Os,
): ModProfileData => ({
	mods: Object.fromEntries(
		mods.filter(isSupportedMod).map((mod) => {
			const version = modVersion(mod, entry, os)?.id;
			const choices = Object.fromEntries(
				Object.entries(entry?.modChoices?.[mod.id] ?? {}).filter(
					([id, option]) => definedChoices(mod).get(id)?.has(option),
				),
			);
			const settings = Object.fromEntries(
				settingsFor(mod, os).flatMap((setting) => {
					const value = storedSetting(mod, setting, entry);
					return value === undefined ? [] : [[setting.id, value]];
				}),
			);
			return [
				mod.id,
				{
					on: isModEnabled(mod, entry),
					...(version !== undefined && { version }),
					...(Object.keys(choices).length && { choices }),
					...(Object.keys(settings).length && { settings }),
				},
			];
		}),
	),
	...(entry?.modOrder && {
		order: loadOrder(mods, localMods, entry.modOrder).filter((id) =>
			mods.some((mod) => mod.id === id),
		),
	}),
	...(localMods.length && {
		custom: localMods.map((mod) => ({
			name: mod.name.slice(0, 100),
			on: mod.enabled,
			...(mod.source.kind === "url" &&
				mod.source.url &&
				isPlainAddress(mod.source.url) && { url: mod.source.url }),
		})),
	}),
});

const newProfile = (name: string, data: ModProfileData): ModProfile => ({
	id: `${PROFILE_PREFIX}${crypto.randomUUID()}`,
	name: name.trim(),
	data,
});

/** Something in a profile that this instance can't take. */
type ProfileIssue =
	// A mod it has on that isn't offered here
	| { kind: "missing"; name: string }
	// A mod that can't be on with the rest of it here
	| { kind: "unusable"; name: string }
	| { kind: "version"; name: string; version: string }
	| { kind: "choice"; name: string }
	| { kind: "setting"; name: string; setting: string }
	// One of the user's own mods that isn't added here
	| { kind: "custom"; name: string; url?: string };

interface ProfileUse {
	// What to put in the draft, for every mod the profile names
	draft: ModsDraft;
	issues: ProfileIssue[];
}

/**
 * A profile as changes to an instance's mods. Mods it doesn't name stay as
 * they are. What isn't offered here is left out and listed; a value that
 * doesn't fit its setting is never used. The result keeps to the mods'
 * rules: one that can't be on with the others stays off, and a required
 * group keeps the mod it has when the profile leaves it empty.
 */
const profileDraft = (
	data: ModProfileData,
	{
		mods,
		localMods,
		entry,
		os,
		rules,
	}: {
		mods: ModDetails[];
		localMods: LocalMod[];
		entry: LibraryEntry | undefined;
		os: Os;
		rules: ModRules;
	},
): ProfileUse => {
	const draft: ModsDraft = {};
	const issues: ProfileIssue[] = [];
	const versions = new Map<string, string>();
	const wanted = new Map<string, boolean>();
	const offered = mods.filter(isSupportedMod);
	for (const [id, picked] of Object.entries(data.mods)) {
		const mod = offered.find((m) => m.id === id);
		if (!mod) {
			if (picked.on)
				issues.push({
					kind: "missing",
					name: mods.find((m) => m.id === id)?.name ?? id,
				});
			continue;
		}
		wanted.set(id, picked.on);
		const known = offeredVersions(mod, os);
		if (picked.version !== undefined) {
			if (known.some((v) => v.id === picked.version)) {
				versions.set(id, picked.version);
				draft[versionKey(id)] = picked.version;
			} else if (picked.on)
				issues.push({
					kind: "version",
					name: mod.name,
					version: picked.version,
				});
		}
		const version =
			known.find((v) => v.id === picked.version) ?? modVersion(mod, entry, os);
		const picks = pickModChoices(mod, version, os, picked.choices);
		for (const [choice, options] of definedChoices(mod)) {
			const option = picked.choices?.[choice];
			const fits = option !== undefined && options.has(option);
			// Without a pick it is the default one, over one made here before
			const now = entry?.modChoices?.[id]?.[choice];
			const next = fits ? option : now !== undefined && picks[choice];
			if (next) draft[choiceKey(id, choice)] = next;
			if (picked.on && option !== undefined && picks[choice] !== option)
				issues.push({ kind: "choice", name: mod.name });
		}
		const settings = settingsFor(mod, os);
		for (const setting of settings) {
			const value = picked.settings?.[setting.id];
			const fits = fitsSetting(setting, value);
			draft[settingKey(id, setting.id)] =
				fits && value !== undefined ? value : "";
			if (value !== undefined && !fits)
				issues.push({ kind: "setting", name: mod.name, setting: setting.name });
		}
	}

	const isOn = (mod: ModDetails) =>
		wanted.get(mod.id) ?? isModEnabled(mod, entry);
	// A required group the profile leaves empty keeps its mod
	for (const group of rules.required) {
		const members = offered.filter((mod) => mod.group === group);
		if (members.some(isOn)) continue;
		const now = members.find((mod) => isModEnabled(mod, entry));
		if (now) wanted.set(now.id, true);
	}
	const used = resolveMods(
		{
			...rules,
			mods: offered,
			versionOf: (mod) =>
				versions.get(mod.id) ?? modVersion(mod, entry, os)?.id,
		},
		isOn,
		(mod) => wanted.get(mod.id) === true,
	);
	for (const mod of offered) {
		if (!wanted.has(mod.id)) {
			// One the profile doesn't name gives way to the ones it does
			if (isOn(mod) && !used.includes(mod)) draft[onKey(mod.id)] = false;
			continue;
		}
		draft[onKey(mod.id)] = used.includes(mod);
		if (isOn(mod) && !used.includes(mod))
			issues.push({ kind: "unusable", name: mod.name });
	}

	const left = [...localMods];
	for (const custom of data.custom ?? []) {
		const at = left.findIndex((mod) =>
			custom.url ? mod.source.url === custom.url : mod.name === custom.name,
		);
		if (at === -1) {
			if (custom.on)
				issues.push({ kind: "custom", name: custom.name, url: custom.url });
			continue;
		}
		draft[localKey(left[at].id)] = custom.on;
		left.splice(at, 1);
	}

	draft[ORDER_KEY] = orderValue(loadOrder(mods, localMods, data.order));
	return { draft, issues };
};

/**
 * The draft that turns every mod off to look for a problem: the mods and
 * the user's own ones, but not the game's updates and DLC, which can be large
 * and are no mods. The mod a required group needs, and what that needs, stay.
 */
const allOffDraft = (
	mods: ModDetails[],
	localMods: LocalMod[],
	entry: LibraryEntry | undefined,
	rules: ModRules,
): ModsDraft => {
	const stays = new Set<string>();
	const keep = (mod: ModDetails) => {
		if (stays.has(mod.id)) return;
		stays.add(mod.id);
		for (const { mod: id } of mod.requires ?? []) {
			const needed = mods.find((m) => m.id === id);
			if (needed) keep(needed);
		}
	};
	for (const mod of mods)
		if (mod.group && rules.required.has(mod.group) && isModEnabled(mod, entry))
			keep(mod);
	const off = new Set(
		mods
			.filter((mod) => modKind(mod) === "mod" && !stays.has(mod.id))
			.map((mod) => mod.id),
	);
	// An update or DLC that needs one of them can't stay on without it
	for (;;) {
		const more = mods.filter(
			(mod) =>
				!off.has(mod.id) &&
				!stays.has(mod.id) &&
				(mod.requires ?? []).some((ref) => off.has(ref.mod)),
		);
		if (!more.length) break;
		for (const mod of more) off.add(mod.id);
	}
	return Object.fromEntries([
		...[...off].map((id) => [onKey(id), false] as const),
		...localMods.map((mod) => [localKey(mod.id), false] as const),
	]);
};

/* Sharing */

const shared = (appId: string, profile: ModProfile): SharedProfile => ({
	format: PROFILE_FORMAT,
	version: PROFILE_VERSION,
	app: appId,
	name: profile.name,
	...profile.data,
});

/** A profile as a file's text. */
const profileFile = (appId: string, profile: ModProfile): string =>
	`${JSON.stringify(shared(appId, profile), null, "\t")}\n`;

const CODE_PREFIX = "MODS1-";

const pipe = async (
	bytes: Uint8Array<ArrayBuffer>,
	through: CompressionStream | DecompressionStream,
	limit: number,
): Promise<Uint8Array<ArrayBuffer>> => {
	const reader = new Blob([bytes]).stream().pipeThrough(through).getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.length;
		if (size > limit) {
			await reader.cancel().catch(() => {});
			throw new Error("Too long");
		}
		chunks.push(value);
	}
	const all = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		all.set(chunk, at);
		at += chunk.length;
	}
	return all;
};

/** A profile as a short text to paste: its JSON, packed. */
const profileCode = async (
	appId: string,
	profile: ModProfile,
): Promise<string> => {
	const packed = await pipe(
		new TextEncoder().encode(JSON.stringify(shared(appId, profile))),
		new CompressionStream("deflate-raw"),
		MAX_TEXT,
	);
	let text = "";
	for (const byte of packed) text += String.fromCharCode(byte);
	return (
		CODE_PREFIX +
		btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
	);
};

const unpackCode = async (code: string): Promise<string> => {
	const text = atob(
		code
			.slice(CODE_PREFIX.length)
			.replace(/\s+/g, "")
			.replace(/-/g, "+")
			.replace(/_/g, "/"),
	);
	const bytes = Uint8Array.from(text, (char) => char.charCodeAt(0));
	return new TextDecoder("utf-8", { fatal: true }).decode(
		await pipe(bytes, new DecompressionStream("deflate-raw"), MAX_TEXT),
	);
};

/**
 * The profile in a file's text or a code, for the game `appId`. Rejects for
 * anything that isn't one, or is another game's. Nothing in it is used yet.
 */
const readProfile = async (
	appId: string,
	text: string,
): Promise<ModProfile> => {
	const given = text.trim();
	let parsed: SharedProfile;
	try {
		if (given.length > MAX_TEXT) throw new Error("Too long");
		const json = given.startsWith(CODE_PREFIX)
			? await unpackCode(given)
			: // A file saved by an editor may start with a byte order mark
				given.replace(/^\uFEFF/, "");
		parsed = sharedProfileSchema.parse(JSON.parse(json));
	} catch (err) {
		throw new LauncherError(INVALID, `Not a mod profile: ${err}`);
	}
	const { app, name, mods, order, custom } = parsed;
	if (app !== appId)
		throw new LauncherError(OTHER_GAME, `The profile is for ${app}`, {
			game: app,
		});
	return newProfile(name, { mods, order, custom });
};

export type { ProfileIssue, ProfileUse };
export {
	allOffDraft,
	currentSelection,
	newProfile,
	profileCode,
	profileDraft,
	profileFile,
	readProfile,
	readProfileFile,
};
