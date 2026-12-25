import { downloadKey } from "#lib/download/items.js";
import { entryVariant } from "#lib/instance/variants.js";
import { enabledMods } from "#lib/mods/core.js";
import { usableLocalModsOf } from "#lib/mods/local.js";
import { modParts, modVersion } from "#lib/mods/parts.js";
import type { LibraryEntry, WorkedMod } from "#schema/library.js";
import type { AppDetails, InstanceDetails } from "#schema/registry.js";

/*
 * Which mods an instance had when it last worked, to say what changed once it
 * doesn't start any more. It worked when it ran for a while: see
 * components/providers/running.
 */

type WorkedMods = Record<string, WorkedMod>;

// Checksums can be a list of every file, which is a lot to keep: this only
// has to differ when they do (FNV-1a)
const mark = (text: string): string => {
	let hash = 0x811c9dc5;
	for (let at = 0; at < text.length; at++)
		hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193);
	return (hash >>> 0).toString(16);
};

/** The mods the instance is used with now, the user's own included. */
const usedMods = (
	app: AppDetails,
	instance: InstanceDetails,
	entry: LibraryEntry,
): WorkedMods => {
	const os = entryVariant(entry) ?? "windows";
	const registry = enabledMods(app, instance, entry, os).map((mod) => {
		const sums = modParts(mod, entry, os).downloads.flatMap((download) => {
			const sum = entry.checksums?.[downloadKey(download)];
			return sum ? [JSON.stringify(sum)] : [];
		});
		return [
			mod.id,
			{
				name: mod.name,
				version: modVersion(mod, entry, os)?.id,
				files: sums.length ? mark(sums.join()) : undefined,
			},
		] as const;
	});
	const local = usableLocalModsOf(entry)
		.filter((mod) => mod.enabled)
		.map(
			(mod) =>
				[mod.id, { name: mod.name, version: mod.origin?.version }] as const,
		);
	return Object.fromEntries([...registry, ...local]);
};

interface ModChanges {
	added: string[];
	updated: string[];
	removed: string[];
}

/** The names of the mods that came, changed or went since; none: undefined. */
const changedMods = (
	before: WorkedMods | undefined,
	now: WorkedMods,
): ModChanges | undefined => {
	if (!before) return undefined;
	const names = (mods: WorkedMods, keep: (id: string) => boolean) =>
		Object.entries(mods)
			.filter(([id]) => keep(id))
			.map(([, { name }]) => name);
	const changes = {
		added: names(now, (id) => !before[id]),
		updated: names(now, (id) => {
			const old = before[id];
			if (!old) return false;
			const { version, files } = now[id];
			return (
				old.version !== version ||
				// Verifying forgets the checksums: that is no change
				(!!old.files && !!files && old.files !== files)
			);
		}),
		removed: names(before, (id) => !now[id]),
	};
	return Object.values(changes).some((list) => list.length)
		? changes
		: undefined;
};

export type { ModChanges, WorkedMods };
export { changedMods, usedMods };
