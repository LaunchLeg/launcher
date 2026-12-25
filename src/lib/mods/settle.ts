import type { LaunchLibrary, LaunchTarget } from "#lib/launch/instance.js";
import {
	enabledMods,
	installMods,
	loadOrder,
	type ModInstallDeps,
	modChoice,
} from "#lib/mods/core.js";
import { modFilesRunner, sharedModFiles } from "#lib/mods/files.js";
import {
	installLocalMod,
	usableLocalModsOf,
	withLocalMod,
} from "#lib/mods/local.js";
import { reinstallPlan } from "#lib/mods/order.js";
import type { LibraryEntry } from "#schema/library.js";
import type { Os } from "#schema/registry.js";

interface SettleDeps extends Pick<LaunchLibrary, "getEntry" | "updateEntry"> {
	enqueue: ModInstallDeps["enqueue"];
	keep?: string[];
}

/** The ids of the mods that are on, in the order they go in the folder. */
const enabledOrder = (
	{ appData, instanceData }: Pick<LaunchTarget, "appData" | "instanceData">,
	entry: LibraryEntry | undefined,
	os: Os,
): string[] =>
	loadOrder(
		enabledMods(appData, instanceData, entry, os),
		usableLocalModsOf(entry).filter((mod) => mod.enabled),
		entry?.modOrder,
	);

/**
 * Makes every file several mods have the one of the mod that wins in the
 * order picked, by putting the mods it takes in again (see reinstallPlan).
 * Called once the files in the folder changed: mods turned on or off, another
 * order, the game verified. Nothing happens when they are right already.
 * Failures of the registry's mods are reported by the download manager.
 */
const settleModOrder = async (
	target: LaunchTarget,
	os: Os,
	{ getEntry, updateEntry, enqueue, keep }: SettleDeps,
): Promise<void> => {
	const { appId, instanceId, appData } = target;
	const entry = getEntry(appId, instanceId);
	if (!entry) return;
	const dir = entry.installPath;
	const folder = { appId, instanceId, dir };
	const files = await sharedModFiles(folder);
	if (!files.length) return;
	const plan = reinstallPlan(files, enabledOrder(target, entry, os));
	const came: string[] = [];
	let failure: unknown;
	for (const id of plan) {
		const current = getEntry(appId, instanceId);
		const local = usableLocalModsOf(current).find((mod) => mod.id === id);
		if (local) {
			try {
				const files = await installLocalMod({ appId, instanceId }, local, dir);
				await updateEntry(appId, instanceId, (entry) =>
					withLocalMod(entry, { ...local, files }),
				);
				came.push(id);
			} catch (err) {
				failure ??= err;
			}
			continue;
		}
		const mod = appData.mods?.find((m) => m.id === id);
		if (!mod) continue;
		let failed = false;
		await installMods([mod], instanceId, dir, os, {
			appId,
			enqueue: (steps, options) => {
				const done = enqueue(steps, options);
				if (steps.length)
					done.catch(() => {
						failed = true;
					});
				return done;
			},
			keep,
			getEntry: () => getEntry(appId, instanceId),
			setModChoice: (modId, on) =>
				updateEntry(appId, instanceId, modChoice(modId, on)),
		});
		if (!failed) came.push(id);
	}
	if (came.length)
		await modFilesRunner.update(folder, { type: "settled", mods: came });
	if (failure !== undefined) throw failure;
};

export type { SettleDeps };
export { enabledOrder, settleModOrder };
