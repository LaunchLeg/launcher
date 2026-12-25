import { invokeCommand } from "#lib/core/errors.js";
import type { GameProcess } from "#lib/launch/running.js";
import { getGameStartAction } from "#lib/settings/preferences.js";

/**
 * The "when a game starts" setting: the launcher's window minimizes or hides
 * to the tray once a game started from it (lib/launch/instance). The backend moves
 * the window and watches the game in `dir`, bringing the window back once it
 * ended (src-tauri/src/system/background.rs): a hidden window's page barely runs
 * its timers, so it can't watch for itself.
 */
// Whether the window was moved for a game, and not brought back since
let hidden = false;

const hideWhilePlaying = async ({ dir, executable, file }: GameProcess) => {
	const action = await getGameStartAction();
	if (action === "none") return;
	await invokeCommand<void>("hide_main", {
		toTray: action === "tray",
		dir,
		executable,
		file: file ?? null,
	});
	hidden = true;
};

/**
 * Brings the window back at once, when the game failed or ended before the
 * backend's watcher would notice. Does nothing when it wasn't moved.
 */
const restoreAfterGame = async () => {
	if (!hidden) return;
	hidden = false;
	await invokeCommand<void>("restore_main");
};

export { hideWhilePlaying, restoreAfterGame };
