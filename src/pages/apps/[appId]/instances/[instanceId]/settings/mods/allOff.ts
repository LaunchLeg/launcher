import { folderKeep } from "#lib/instance/keep.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import { availableMods, modRules } from "#lib/mods/core.js";
import { type ModsDraft, savedDraft } from "#lib/mods/draft.js";
import { usableLocalModsOf } from "#lib/mods/local.js";
import { modVersion } from "#lib/mods/parts.js";
import { allOffDraft } from "#lib/mods/profiles.js";
import { settleModOrder } from "#lib/mods/settle.js";
import applyMods, {
	type ModsJob,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/apply.js";
import type { LibraryEntry } from "#schema/library.js";
import type { Os } from "#schema/registry.js";

/** What turning every mod off changes: those that are on, and go. */
const allOffChanges = (
	{ appData, instanceData }: LaunchTarget,
	entry: LibraryEntry,
	os: Os,
) => {
	const mods = availableMods(appData, instanceData, os);
	const localMods = usableLocalModsOf(entry);
	const rules = modRules(
		appData,
		instanceData,
		os,
		(mod) => modVersion(mod, entry, os)?.id,
		mods,
	);
	const saved = savedDraft(mods, localMods, entry, os);
	const changes: Partial<ModsDraft> = Object.fromEntries(
		Object.entries(allOffDraft(mods, localMods, entry, rules)).filter(
			([key]) => saved[key] === true,
		),
	);
	return { mods, localMods, rules, saved, changes };
};

/** Whether the instance has mods that would be turned off. */
const hasModsOn = (target: LaunchTarget, entry: LibraryEntry, os: Os) =>
	Object.keys(allOffChanges(target, entry, os).changes).length > 0;

type AllOffDeps = Pick<ModsJob, "getEntry" | "updateEntry" | "enqueue">;

/**
 * Turns every mod off, as the mods screen's button does once applied, and
 * waits until their files and changes are gone, so the game can start. Throws
 * when one could not go. The mods page can bring them back together.
 */
const turnAllModsOff = async (
	target: LaunchTarget,
	entry: LibraryEntry,
	os: Os,
	{ getEntry, updateEntry, enqueue }: AllOffDeps,
) => {
	const { mods, localMods, rules, saved, changes } = allOffChanges(
		target,
		entry,
		os,
	);
	const running: Promise<unknown>[] = [];
	const done = await applyMods({
		target,
		entry,
		os,
		mods,
		localMods,
		rules,
		draft: {
			changes,
			value: (key) => (key in changes ? changes[key] : saved[key]),
		},
		executable: undefined,
		installed: true,
		installing: false,
		getEntry,
		updateEntry,
		enqueue: (steps, options) => {
			const job = enqueue(steps, options);
			running.push(job);
			return job;
		},
	});
	// Their failures are reported by the download manager
	await Promise.allSettled(running);
	if (done.failure) throw done.failure;
	await settleModOrder(target, os, {
		getEntry,
		updateEntry,
		enqueue,
		keep: folderKeep(target.appData),
	});
};

export { hasModsOn, turnAllModsOff };
