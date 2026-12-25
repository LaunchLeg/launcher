import { verifyInstance } from "#lib/instance/actions.js";
import { folderKeep } from "#lib/instance/keep.js";
import {
	installMods,
	isModEnabled,
	modChoice,
	removeModFiles,
} from "#lib/mods/core.js";
import { localModRemovePatterns } from "#lib/mods/local.js";
import { settleModOrder } from "#lib/mods/settle.js";
import { type LeftFiles, modRemover } from "#lib/mods/takeOut.js";
import applyMods, {
	type ModsApplied,
	type ModsJob,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/apply.js";
import type { LocalMod } from "#schema/library.js";
import type { ModDetails, Os } from "#schema/registry.js";

interface ActionsContext extends Omit<ModsJob, "os" | "draft"> {
	variant: Os | undefined;
	draft: ModsJob["draft"] & {
		count: number;
		replace: (values: ModsApplied["draft"]) => void;
	};
	// Tells the user when the game runs, which has its files locked
	blockedByRunningGame: (
		appId: string,
		instanceId: string,
		dir: string,
		executable: string,
	) => Promise<boolean>;
	showError: (err: unknown) => Promise<unknown>;
	setApplying: (applying: boolean) => void;
	setLeft: (left: LeftFiles | undefined) => void;
	clearIssues: () => void;
	// The mods' files the player may edit changed
	onFilesChanged: () => void;
}

/** What the mods screen does to the game's folder. */
const modActions = ({
	variant,
	draft,
	blockedByRunningGame,
	showError,
	setApplying,
	setLeft,
	clearIssues,
	onFilesChanged,
	...job
}: ActionsContext) => {
	const { target, entry, executable, enqueue, getEntry, updateEntry } = job;
	const { appId, instanceId, appData } = target;
	const keep = folderKeep(appData);

	const blocked = async () =>
		!!executable &&
		(await blockedByRunningGame(
			appId,
			instanceId,
			entry.installPath,
			executable,
		));

	// Every shared file as the mod that wins has it
	const settle = async () => {
		if (variant)
			await settleModOrder(target, variant, {
				getEntry,
				updateEntry,
				enqueue,
				keep,
			});
	};

	const download = (mods: ModDetails[], os: Os) =>
		installMods(mods, instanceId, entry.installPath, os, {
			appId,
			enqueue,
			keep,
			getEntry: () => getEntry(appId, instanceId),
			setModChoice: (modId, on) =>
				updateEntry(appId, instanceId, modChoice(modId, on)),
		});

	const takeOutLocal = async (mod: LocalMod) => {
		if (!variant) return;
		const remover = modRemover(target, entry, variant);
		await remover.remove(mod.id, localModRemovePatterns(mod.files));
		setLeft(remover.left());
	};

	const verify = async () => {
		if (!variant || (await blocked())) return;
		setLeft(undefined);
		verifyInstance(target, getEntry(appId, instanceId) ?? entry, variant, {
			getEntry,
			updateEntry,
			enqueue,
		});
	};

	// Puts a mod's kept files back as the mod brings them: deletes them, and
	// a mod that is on downloads its own again
	const restoreDefaults = async (mod: ModDetails) => {
		if (!variant || !mod.keep?.length) return;
		setApplying(true);
		try {
			if (await blocked()) return;
			await removeModFiles(mod.keep, entry.installPath);
			onFilesChanged();
			if (job.installed && isModEnabled(mod, entry))
				// Failures are reported by the download manager
				download([mod], variant)
					.then(settle)
					.then(onFilesChanged)
					.catch(() => {});
		} catch (err) {
			await showError(err);
		} finally {
			setApplying(false);
		}
	};

	const apply = async () => {
		if (!variant || !draft.count) return;
		setApplying(true);
		try {
			// The draft stays, so it can be applied once the game is closed
			if (await blocked()) return;
			setLeft(undefined);
			clearIssues();
			const done = await applyMods({ ...job, os: variant, draft });
			setLeft(done.left);
			draft.replace(done.draft);
			if (done.failure) await showError(done.failure);
			// Failures are reported by the download manager
			const fetched = done.fetchNow.length
				? download(done.fetchNow, variant).catch(() => {})
				: Promise.resolve();
			if (done.inFolder) fetched.then(settle).catch((err) => showError(err));
		} catch (err) {
			await showError(err);
		} finally {
			setApplying(false);
		}
	};

	return { apply, blocked, settle, takeOutLocal, verify, restoreDefaults };
};

export default modActions;
