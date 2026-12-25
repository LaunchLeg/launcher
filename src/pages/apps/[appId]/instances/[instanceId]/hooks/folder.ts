import { useState } from "react";
import { useLibrary } from "#components/providers/library.js";
import {
	useFolderTool,
	useGamesFolderOf,
	useGameTool,
} from "#components/shell/tools.js";
import { instanceInstallDir } from "#lib/instance/dirs.js";
import { isFreshFolder } from "#lib/instance/unfinished.js";

/** Where an instance is, or would be installed with the tool picked for it. */
const useInstallFolder = (
	appId: string,
	instanceId: string,
	pickedTool: string | undefined,
) => {
	const library = useLibrary();
	const gamesFolderOf = useGamesFolderOf();
	const toolOfGame = useGameTool();
	const folderToolOf = useFolderTool();
	// The tool whose games folder it has to be in: the user picks no folder
	const folderTool = folderToolOf(appId, instanceId, pickedTool);

	// The page stays while another version of the game opens: what was found
	// for the one before never counts for it
	const instanceKey = `${appId}/${instanceId}`;
	const savedEntry = library.getEntry(appId, instanceId);
	const [foundDir, setFoundDir] = useState<{ key: string; dir: string }>();
	const setInstanceDir = (dir: string) =>
		setFoundDir({ key: instanceKey, dir });
	const instanceDir =
		foundDir?.key === instanceKey ? foundDir.dir : savedEntry?.installPath;

	// Single source of truth for where this instance lives: the library entry's
	// path if it exists, else the app default (app settings, then preferences).
	// Detection, launch and the download dialog all resolve through this.
	// A game a tool opens goes into the Games folder of the tool picked in
	// the install dialog, or of `toolId`.
	const resolveInstallDir = async (
		toolId: string | undefined = pickedTool,
	): Promise<string | undefined> => {
		if (!appId || !instanceId || library.loading) return undefined;
		return instanceInstallDir(
			appId,
			instanceId,
			library.getAppSettings(appId),
			library.getEntry(appId, instanceId),
			undefined,
			await gamesFolderOf(appId, undefined, instanceId, toolId),
		);
	};

	// Where a download puts it. A game that has to be in its tool's games
	// folder goes there, whatever folder its entry has from before: only files
	// already there keep it in place, until another tool is picked.
	const resolveDownloadDir = async (
		toolId: string | undefined = pickedTool,
	): Promise<string | undefined> => {
		const entry = library.getEntry(appId, instanceId);
		const tool = folderToolOf(appId, instanceId, toolId);
		if (
			!entry ||
			!tool ||
			(tool.id === toolOfGame(appId, instanceId)?.id &&
				!(await isFreshFolder(entry.installPath)))
		)
			return resolveInstallDir(toolId);
		return instanceInstallDir(
			appId,
			instanceId,
			undefined,
			undefined,
			undefined,
			await gamesFolderOf(appId, undefined, instanceId, tool.id),
		);
	};

	return {
		savedEntry,
		instanceDir,
		setInstanceDir,
		folderTool,
		resolveInstallDir,
		resolveDownloadDir,
	};
};

type InstallFolder = ReturnType<typeof useInstallFolder>;

export type { InstallFolder };
export default useInstallFolder;
