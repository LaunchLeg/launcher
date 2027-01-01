import { join } from "@tauri-apps/api/path";
import { invokeCommand, LauncherError } from "#lib/core/errors.js";
import { getStorage } from "#lib/settings/preferences.js";
import type { AppSettings, LibraryEntry } from "#schema/library.js";

// Install directory resolution. Precedence, most specific first:
//   1. Library entry   library/<appId>/<instanceId>.json  installPath
//   2. App settings    library/<appId>/settings.json      defaultInstallPath/<instanceId>
//   3. Its tool's games  a game a tool opens               <games.dir>/<appId>/<instanceId>
//   4. Preferences     preferences.json storage           <storage>/<appId>/<instanceId>
// A tool that finds its games' updates and DLC in its games folder only
// requires it (the registry's gamesFolder): 2 is ignored then. An entry can
// still name another folder, from before that was so.

/** The folder of the tool a game opens in, for its games. */
interface GamesFolder {
	// See toolGamesDir
	dir: string;
	// The game has to be in it: the user picks no other
	required: boolean;
}

/**
 * Directory new instances of an app install into by default. `games` is the
 * folder of the tool the game opens in.
 */
const appInstallDir = async (
	appId: string,
	settings?: AppSettings,
	storage?: string | null,
	games?: GamesFolder,
): Promise<string> =>
	(games?.required ? undefined : settings?.defaultInstallPath) ??
	join(games?.dir ?? storage ?? (await getStorage()), appId);

/**
 * The folder a tool's games go into: the user's choice, or Games next to
 * the tool's own folder (<storage>/<tool id>/Games), so uninstalling the
 * tool leaves them.
 */
const toolGamesDir = async (
	toolId: string,
	settings?: AppSettings,
	storage?: string | null,
): Promise<string> =>
	settings?.gamesPath ??
	join(await appInstallDir(toolId, settings, storage), "Games");

/** Directory an instance is installed in, or would be installed into. */
const instanceInstallDir = async (
	appId: string,
	instanceId: string,
	settings?: AppSettings,
	entry?: LibraryEntry,
	storage?: string | null,
	games?: GamesFolder,
): Promise<string> =>
	entry?.installPath ??
	join(await appInstallDir(appId, settings, storage, games), instanceId);

/** Throws when `dir` cannot be used as an instance installation directory. */
const assertInstallDir = (dir: string) => {
	const isRoot = /^(\w:[\\/]?|\/)$/.test(dir.trim());
	if (isRoot)
		throw new LauncherError(
			"errors.config.disk_root",
			"You cannot install games on your disk root. Please create a sub-folder and use it for downloading the game.",
		);
};

/**
 * Deletes an instance's folder. The backend refuses the home folder, the
 * launcher's folders, the root and any folder holding one of them or one of
 * `keep` (the other instances' folders). Without `force` it also refuses a
 * folder without the game's executable (`errors.launcher.uninstall_not_game`),
 * which may have been picked by mistake. With `appId`, the app's own folder
 * (<storage>/<appId>) goes too when that leaves it empty. Resolves false when
 * there was none.
 */
const uninstallInstance = (
	installDir: string,
	executable: string,
	{
		force = false,
		keep = [],
		appId,
	}: { force?: boolean; keep?: string[]; appId?: string } = {},
) =>
	invokeCommand<boolean>("uninstall_instance", {
		installDir,
		executable,
		force,
		keep,
		appId,
	});

export type { GamesFolder };
export {
	appInstallDir,
	assertInstallDir,
	instanceInstallDir,
	toolGamesDir,
	uninstallInstance,
};
