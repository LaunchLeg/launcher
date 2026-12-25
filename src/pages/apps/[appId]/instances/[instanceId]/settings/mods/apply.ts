import { join } from "@tauri-apps/api/path";
import { exists } from "@tauri-apps/plugin-fs";
import { forgetChecksums } from "#lib/download/checksums.js";
import { downloadKey } from "#lib/download/items.js";
import { forgetKeptPatched } from "#lib/instance/keep.js";
import type { LaunchLibrary, LaunchTarget } from "#lib/launch/instance.js";
import {
	conflictsWith,
	dependentsOf,
	isModEnabled,
	loadOrder,
	type ModInstallDeps,
	type ModRules,
	modCleanupRun,
	modSettingsRun,
	requirementsOf,
	sortByRequirements,
} from "#lib/mods/core.js";
import {
	choiceKey,
	type DraftValue,
	localKey,
	type ModsChanges,
	type ModsDraft,
	onKey,
	orderValue,
	savedDraft,
	sortChanges,
	versionKey,
} from "#lib/mods/draft.js";
import { modFilesRunner } from "#lib/mods/files.js";
import {
	installLocalMod,
	localModRemovePatterns,
	withLocalMod,
} from "#lib/mods/local.js";
import {
	modChoicesChoice,
	modParts,
	modSettingsChoice,
	modVersionChoice,
} from "#lib/mods/parts.js";
import {
	allOffDraft,
	currentSelection,
	profileDraft,
} from "#lib/mods/profiles.js";
import { type LeftFiles, modRemover } from "#lib/mods/takeOut.js";
import { undoModPatches } from "#lib/patches/undo.js";
import type { LibraryEntry, LocalMod } from "#schema/library.js";
import type { ModDetails, Os, PatchDetails } from "#schema/registry.js";

/*
 * Applying the mods screen's draft: what goes leaves the game folder first,
 * then the new choices are recorded, and what comes in is left for the caller
 * to download. A change that could not be made stays in the draft.
 */

interface ModsJob extends Pick<LaunchLibrary, "getEntry" | "updateEntry"> {
	target: LaunchTarget;
	// The instance as it was when the user applied
	entry: LibraryEntry;
	os: Os;
	mods: ModDetails[];
	localMods: LocalMod[];
	rules: ModRules;
	draft: {
		changes: Partial<ModsDraft>;
		value: (key: string) => DraftValue | undefined;
	};
	// The file that shows the game is there, and whether it was found already
	executable: string | undefined;
	installed: boolean;
	// Whether the game itself still downloads
	installing: boolean;
	enqueue: ModInstallDeps["enqueue"];
}

/** A job while it runs. */
interface Run extends ModsJob {
	changes: ModsChanges;
	onDisk: boolean;
	remover: ReturnType<typeof modRemover>;
	// What stays in the draft: changes that could not be made
	remaining: Partial<ModsDraft>;
	// The first one, for the user
	failure: unknown;
}

interface ModsApplied {
	// What is left to apply
	draft: Partial<ModsDraft>;
	// What the mods that went left in the folder
	left: LeftFiles | undefined;
	failure: unknown;
	// The mods whose files have to be downloaded now
	fetchNow: ModDetails[];
	// Whether the game's folder is there, or on its way
	inFolder: boolean;
}

/** How the mods to turn on or off came out. */
interface Outcome {
	// Turned on or off, or about to be
	settled: ModsChanges["on"];
	// Could not be taken out, so they stay on
	kept: ModDetails[];
	// Wait for one of those to go
	held: ModDetails[];
	// Whether a mod ends up on, after this apply
	endsOn: (mod: ModDetails) => boolean;
}

const update = (
	{ target: { appId, instanceId }, updateEntry }: Run,
	patch: Parameters<LaunchLibrary["updateEntry"]>[2],
) => updateEntry(appId, instanceId, patch);

// Queues a patch. Failures are reported by the download manager.
const queuePatch = ({ target, entry, enqueue }: Run, patch: PatchDetails) => {
	enqueue([], {
		patches: {
			appId: target.appId,
			instanceId: target.instanceId,
			installDir: entry.installPath,
			patches: [patch],
		},
	}).catch(() => {});
};

// Checked again when applying: the section may have been open while the
// instance finished installing
const isOnDisk = async ({ installed, executable, entry }: ModsJob) =>
	installed ||
	(!!executable &&
		(await exists(await join(entry.installPath, executable)).catch(
			() => false,
		)));

/**
 * Turning a mod off takes away the files it put there and those its registry
 * lists (its version's), then runs its cleanup, before the choice is
 * recorded, mods that need others first. One whose files could not all go
 * stays on and in the draft, so applying again retries it, and so do the mods
 * it needs. Returns the ones that stay.
 */
const takeOutMods = async (run: Run): Promise<ModDetails[]> => {
	const { changes, mods, entry, os, remover } = run;
	const kept: ModDetails[] = [];
	const turningOff = sortByRequirements(
		changes.on.filter(({ on }) => !on).map(({ mod }) => mod),
	).reverse();
	for (const mod of turningOff) {
		if (kept.some((k) => requirementsOf(k, mods).includes(mod))) {
			kept.push(mod);
			continue;
		}
		try {
			// Before its own files are removed, see undoModPatches
			await undoModPatches(mod.id, entry.installPath);
			await remover.remove(mod.id, modParts(mod, entry, os).remove);
		} catch (err) {
			kept.push(mod);
			run.failure ??= err;
			continue;
		}
		// Turned on again, its patch tasks change its kept files again
		await update(run, forgetKeptPatched(mod.id));
		const off = modCleanupRun(mod, entry, os, "off");
		if (off && run.onDisk) queuePatch(run, off);
	}
	return kept;
};

/**
 * What becomes of the mods to turn on or off, once `kept` could not go: a mod
 * turned on that conflicts with one that stays on waits in the draft, with
 * the mods turned on that need it.
 */
const settleChanges = (
	{ changes: { on: pending }, mods, rules, entry }: Run,
	kept: ModDetails[],
): Outcome => {
	const conflicting = pending
		.filter(
			({ mod, on }) => on && kept.some((k) => conflictsWith(rules, k, mod)),
		)
		.map(({ mod }) => mod);
	const held = pending
		.filter(
			({ mod, on }) =>
				on &&
				(conflicting.includes(mod) ||
					conflicting.some((c) => dependentsOf(c, mods).includes(mod))),
		)
		.map(({ mod }) => mod);
	const settled = pending.filter(
		({ mod }) => !kept.includes(mod) && !held.includes(mod),
	);
	return {
		settled,
		kept,
		held,
		endsOn: (mod) =>
			settled.find((p) => p.mod === mod)?.on ??
			(kept.includes(mod) || isModEnabled(mod, entry)),
	};
};

interface ModPick {
	version?: string;
	choices?: Record<string, string>;
}

// All picks of a mod are made together
const picksByMod = ({ versions, choices }: ModsChanges) => {
	const picks = new Map<ModDetails, ModPick>();
	for (const { mod, version } of versions)
		picks.set(mod, { ...picks.get(mod), version });
	for (const { mod, choices: picked } of choices)
		picks.set(mod, { ...picks.get(mod), choices: picked });
	return picks;
};

// Takes out the files of the version or option there was that the new pick
// doesn't have
const makeRoom = async (
	run: Run,
	mod: ModDetails,
	{ version, choices }: ModPick,
) => {
	const { entry, os, remover } = run;
	const picked = {
		...entry,
		...(version !== undefined && modVersionChoice(mod.id, version)(entry)),
		...(choices && modChoicesChoice(mod.id, choices)(entry)),
	};
	await undoModPatches(mod.id, entry.installPath);
	await remover.switch(
		mod.id,
		modParts(mod, picked, os).downloads.map(downloadKey),
		version !== undefined ? modParts(mod, entry, os).remove : undefined,
	);
};

/**
 * Records the versions and options picked. One of a mod that is on and in
 * place brings its files, fetched later: another version's replace the old
 * one's, which are removed now, as are another option's that the new one
 * doesn't have. Returns the mods those are fetched for.
 */
const switchPicks = async (
	run: Run,
	{ kept, endsOn }: Outcome,
): Promise<ModDetails[]> => {
	const { entry, os, remaining } = run;
	const switched: ModDetails[] = [];
	for (const [mod, pick] of picksByMod(run.changes)) {
		const { version, choices } = pick;
		const replace =
			run.onDisk &&
			isModEnabled(mod, entry) &&
			endsOn(mod) &&
			!kept.includes(mod);
		if (replace) {
			try {
				await makeRoom(run, mod, pick);
			} catch (err) {
				if (version !== undefined) remaining[versionKey(mod.id)] = version;
				for (const [id, option] of Object.entries(choices ?? {}))
					remaining[choiceKey(mod.id, id)] = option;
				run.failure ??= err;
				continue;
			}
			// The old version's cleanup, before the new one's files come
			const cleanup =
				version !== undefined && modCleanupRun(mod, entry, os, "version");
			if (cleanup) queuePatch(run, cleanup);
		}
		const old = modParts(mod, entry, os);
		await update(run, (current) => ({
			...(version !== undefined
				? modVersionChoice(mod.id, version)(current)
				: {}),
			...(choices ? modChoicesChoice(mod.id, choices)(current) : {}),
			...(replace ? forgetChecksums(old.downloads)(current) : {}),
			// The new version's patch tasks change its kept files
			...(replace ? forgetKeptPatched(mod.id)(current) : {}),
		}));
		if (replace) switched.push(mod);
	}
	return switched;
};

// Settings are recorded; their files are written after, and at every launch
const recordSettings = async (run: Run) => {
	for (const { mod, values } of run.changes.settings)
		await update(run, modSettingsChoice(mod.id, values));
};

// What the mods coming in find in the folder isn't theirs, which has to be
// known before their first file comes
const startRecords = async (run: Run, { settled }: Outcome) => {
	const { target, entry, changes, onDisk, installing } = run;
	const coming = [
		...settled.filter(({ on }) => on).map(({ mod }) => mod.id),
		...changes.local.filter(({ on }) => on).map(({ mod }) => mod.id),
	];
	if (!coming.length || !(onDisk || installing)) return;
	await modFilesRunner
		.update(
			{
				appId: target.appId,
				instanceId: target.instanceId,
				dir: entry.installPath,
			},
			{ type: "start", mods: coming },
		)
		.catch((err) => console.warn("Recording the mods' files failed:", err));
};

// The registry's own order is recorded as none
const recordOrder = async (run: Run) => {
	const { order } = run.changes;
	if (!order) return;
	const own = loadOrder(run.mods, run.localMods, undefined);
	await update(run, {
		modOrder: orderValue(order) === orderValue(own) ? undefined : order,
	});
};

/**
 * A mod with files to fetch now is only recorded as on once they all arrived;
 * until then the queue shows where it stands. The rest is only a choice:
 * launch mods download at every launch, and install mods with the instance.
 */
const modsToFetch = (
	{ onDisk, installing }: Run,
	{ settled }: Outcome,
	switched: ModDetails[],
): ModDetails[] =>
	sortByRequirements([
		...settled
			.filter(
				({ mod, on }) => on && mod.when === "install" && (onDisk || installing),
			)
			.map(({ mod }) => mod),
		...switched.filter((mod) => mod.when === "install"),
	]);

const recordChoices = async (
	run: Run,
	{ settled }: Outcome,
	fetchNow: ModDetails[],
) => {
	const choices = Object.fromEntries(
		settled
			.filter(({ mod }) => !fetchNow.includes(mod))
			.map(({ mod, on }) => [mod.id, on]),
	);
	if (!Object.keys(choices).length) return;
	// A mod turned off no longer has its version installed: turned on again,
	// its files are checked anew
	const turnedOff = settled
		.filter(({ on }) => !on)
		.flatMap(({ mod }) => modParts(mod, run.entry, run.os).downloads);
	await update(run, (current) => ({
		mods: { ...(current.mods ?? {}), ...choices },
		...forgetChecksums(turnedOff)(current),
	}));
};

// Settings of mods that are on and not fetched now go to their files
const writeSettings = (
	run: Run,
	{ endsOn }: Outcome,
	fetchNow: ModDetails[],
) => {
	if (!run.onDisk) return;
	const { appId, instanceId } = run.target;
	for (const { mod } of run.changes.settings) {
		if (fetchNow.includes(mod) || !endsOn(mod)) continue;
		const patch = modSettingsRun(mod, run.getEntry(appId, instanceId), run.os);
		if (patch) queuePatch(run, patch);
	}
};

// The user's own mods: copied in or taken out right away
const applyLocalMods = async (run: Run) => {
	const { target, entry, changes, onDisk, remover, remaining } = run;
	const { appId, instanceId } = target;
	for (const { mod, on } of changes.local) {
		try {
			if (on) {
				const files = onDisk
					? await installLocalMod({ appId, instanceId }, mod, entry.installPath)
					: [];
				await update(run, (current) =>
					withLocalMod(current, { ...mod, enabled: true, files }),
				);
			} else {
				await remover.remove(mod.id, localModRemovePatterns(mod.files));
				await update(run, (current) =>
					withLocalMod(current, { ...mod, enabled: false, files: [] }),
				);
			}
		} catch (err) {
			remaining[localKey(mod.id)] = on;
			run.failure ??= err;
		}
	}
};

/**
 * Several turned off at once, and none left on: what was on can come back with
 * one button, until it did or the user drops it.
 */
const rememberBefore = async (run: Run, { settled }: Outcome) => {
	const { mods, localMods, entry, rules, os, draft, changes, remaining } = run;
	const { modsBefore } = entry;
	const went = new Set([
		...settled.filter(({ on }) => !on).map(({ mod }) => onKey(mod.id)),
		...changes.local
			.filter(({ mod, on }) => !on && !(localKey(mod.id) in remaining))
			.map(({ mod }) => localKey(mod.id)),
	]);
	const saved = savedDraft(mods, localMods, entry, os);
	const wereOn = Object.keys(allOffDraft(mods, localMods, entry, rules)).filter(
		(key) => saved[key] === true,
	);
	if (!modsBefore && wereOn.length > 1 && wereOn.every((key) => went.has(key)))
		await update(run, {
			modsBefore: currentSelection(mods, localMods, entry, os),
		});
	else if (modsBefore && !run.failure) {
		const back = profileDraft(modsBefore, {
			mods,
			localMods,
			entry,
			os,
			rules,
		}).draft;
		const isBack = Object.entries(back).every(
			([key, value]) => !/^(on|local):/.test(key) || value === draft.value(key),
		);
		if (isBack) await update(run, { modsBefore: undefined });
	}
};

/** Applies the draft, up to the downloads it needs (`fetchNow`). */
const applyMods = async (job: ModsJob): Promise<ModsApplied> => {
	const { target, entry, os, mods, localMods, installing } = job;
	const run: Run = {
		...job,
		changes: sortChanges(job.draft.changes, mods, localMods),
		onDisk: await isOnDisk(job),
		remover: modRemover(target, entry, os),
		remaining: {},
		failure: undefined,
	};
	const outcome = settleChanges(run, await takeOutMods(run));
	const switched = await switchPicks(run, outcome);
	await recordSettings(run);
	await startRecords(run, outcome);
	await recordOrder(run);
	const fetchNow = modsToFetch(run, outcome, switched);
	await recordChoices(run, outcome, fetchNow);
	writeSettings(run, outcome, fetchNow);
	await applyLocalMods(run);
	await rememberBefore(run, outcome);
	return {
		draft: {
			...Object.fromEntries([
				...outcome.kept.map((mod) => [onKey(mod.id), false]),
				...outcome.held.map((mod) => [onKey(mod.id), true]),
			]),
			...run.remaining,
		},
		left: run.remover.left(),
		failure: run.failure,
		fetchNow,
		inFolder: run.onDisk || installing,
	};
};

export type { ModsApplied, ModsJob };
export default applyMods;
