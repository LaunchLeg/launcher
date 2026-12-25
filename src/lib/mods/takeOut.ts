import { instanceDownloads } from "#lib/instance/choices.js";
import { folderKeep } from "#lib/instance/keep.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import { checksumFiles, type Removal, takeOutMod } from "#lib/mods/files.js";
import { enabledOrder } from "#lib/mods/settle.js";
import type { LibraryEntry } from "#schema/library.js";
import type { Os } from "#schema/registry.js";

/** What several removals left in the folder, together. */
type LeftFiles = Pick<Removal, "replaced" | "changed">;

/**
 * Takes mods out of an instance's folder one after another: what a mod that
 * is on, and not taken out yet, has too stays. Counts what stayed in `left`.
 */
const modRemover = (target: LaunchTarget, entry: LibraryEntry, os: Os) => {
	const { appId, instanceId, appData, instanceData } = target;
	const dir = entry.installPath;
	const gameFiles = checksumFiles(
		instanceDownloads(instanceData, instanceId, dir, os, entry.choices).map(
			(options) => options.download,
		),
	);
	const out = new Set<string>();
	const replaced = new Set<string>();
	const changed = new Set<string>();
	const call = (modId: string, patterns: string[], still?: string[]) =>
		takeOutMod({ appId, instanceId, dir }, modId, {
			enabled: enabledOrder(target, entry, os).filter(
				(id) => id !== modId && !out.has(id),
			),
			still,
			patterns,
			keep: folderKeep(appData),
			gameFiles,
		});
	return {
		/** Turns a mod off: `patterns` is what its registry lists as well. */
		remove: async (modId: string, patterns: string[] = []) => {
			const removal = await call(modId, patterns);
			out.add(modId);
			for (const path of removal.replaced) replaced.add(path);
			for (const path of removal.changed) changed.add(path);
		},
		/**
		 * Makes room for another version or option of a mod, whose downloads
		 * are `still` (their downloadKey): their files stay.
		 */
		switch: async (modId: string, still: string[], patterns?: string[]) => {
			await call(modId, patterns ?? [], still);
		},
		left: (): LeftFiles | undefined =>
			replaced.size || changed.size
				? { replaced: [...replaced], changed: [...changed] }
				: undefined,
	};
};

export type { LeftFiles };
export { modRemover };
