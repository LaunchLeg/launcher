import { invokeCommand } from "#lib/core/errors.js";

/*
 * Undoing what a mod's patches changed. The backend keeps the original of
 * each file a patch changes (patches::backup), by the patch's id: `mod:<id>`
 * and its parts, `mod:<id>:2` and `mod:<id>:settings`, for a mod's (see
 * modSteps and modSettingsRun in lib/mods/core).
 */

// Runs that already are the undoing of something (see modCleanupRun)
const CLEANUP = /^mod:.*:(off|cleanup)$/;

/** Whether a patch's originals are kept once it ran: only a mod's are. */
const isUndoable = (patchId: string) =>
	patchId.startsWith("mod:") && !CLEANUP.test(patchId);

/** How many files went back, and how many stayed as something changed them since. */
interface Undone {
	restored: number;
	left: number;
}

/**
 * Puts back the files a mod's patch tasks and settings changed, where they
 * are still as the mod left them. Before the mod's own files are removed.
 */
const undoModPatches = (modId: string, installDir: string) =>
	invokeCommand<Undone>("undo_patches", {
		dir: installDir,
		patch: `mod:${modId}`,
	});

export { isUndoable, undoModPatches };
