import { findApp, findVersion } from "#lib/library/renamed.js";
import { availableMods } from "#lib/mods/core.js";
import { usableLocalModsOf } from "#lib/mods/local.js";
import { currentSelection } from "#lib/mods/profiles.js";
import { sameValue } from "#lib/settings/draft.js";
import type { AppSettings, LibraryEntry } from "#schema/library.js";
import {
	type ModProfile,
	modProfileSchema,
	PROFILE_PREFIX,
} from "#schema/modProfile.js";
import type { AppDetails } from "#schema/registry.js";

/** The same for the same mods, so importing them twice adds them once. */
const profileId = async (data: ModProfile["data"]): Promise<string> => {
	const hash = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(JSON.stringify(data)),
	);
	const hex = [...new Uint8Array(hash)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
	return `${PROFILE_PREFIX}${hex}`;
};

/** Whether the player set anything of its mods themselves. */
const hasPicks = (entry: LibraryEntry): boolean =>
	[
		entry.mods,
		entry.modVersions,
		entry.modChoices,
		entry.modSettings,
		usableLocalModsOf(entry),
	].some((picks) => Object.keys(picks ?? {}).length > 0);

/**
 * The games' settings with the mods of every version in the library as a
 * profile, so that the player's data has them too. Mods that are in a saved
 * profile already, or that the player never touched, add none.
 */
const withUsedMods = async (
	games: Record<string, AppSettings>,
	entries: LibraryEntry[],
	apps: AppDetails[],
	nameOf: (entry: LibraryEntry) => string,
): Promise<Record<string, AppSettings>> => {
	const all = { ...games };
	for (const entry of entries) {
		const app = findApp(apps, entry.appId);
		const instance = app && findVersion(app, entry.instanceId);
		if (!instance || !hasPicks(entry)) continue;
		const os = entry.os ?? "windows";
		const data = currentSelection(
			availableMods(app, instance, os),
			usableLocalModsOf(entry),
			entry,
			os,
		);
		if (!Object.keys(data.mods).length && !data.custom) continue;
		const saved = all[entry.appId]?.modProfiles ?? [];
		if (saved.some((profile) => sameValue(profile.data, data))) continue;
		// One that doesn't fit would make the whole file unreadable
		const profile = modProfileSchema.safeParse({
			id: await profileId(data),
			name: nameOf(entry).slice(0, 100),
			data,
		});
		if (!profile.success) {
			console.warn(`The mods of ${entry.appId} were left out:`, profile.error);
			continue;
		}
		all[entry.appId] = {
			...all[entry.appId],
			modProfiles: [...saved, profile.data],
		};
	}
	return all;
};

export { withUsedMods };
