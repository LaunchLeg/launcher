import { useRef } from "react";
import { useTranslations } from "use-intl";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { useContextMenu } from "#components/ui/contextMenu.js";
import { launchFile } from "#lib/instance/variants.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import {
	gameTool,
	needsGamesFolder,
	TOOL_VERSION,
	toolsFor,
} from "#lib/tools/core.js";
import { runsHere } from "#lib/tools/target.js";
import type { InstallFolder } from "#pages/apps/[appId]/instances/[instanceId]/hooks/folder.js";
import type { PickState } from "#pages/apps/[appId]/instances/[instanceId]/hooks/pickState.js";

interface GameToolsOptions extends LaunchTarget {
	folder: InstallFolder;
	pickState: PickState;
}

/** The tools that can open the game, and the one it opens in. */
const useGameTools = ({
	appId,
	instanceId,
	appData,
	instanceData,
	folder: { instanceDir, setInstanceDir, folderTool, resolveDownloadDir },
	pickState: { pickedTool, setPickedTool },
}: GameToolsOptions) => {
	const t = useTranslations();
	const { tools } = useRegistry();
	const library = useLibrary();

	// A game a tool opens installs only where one of its tools runs
	const fileGame = !!launchFile(appData, instanceData);
	// The tools that open it and run on this machine, in registry order
	const runnableTools = fileGame
		? toolsFor(appData, tools, instanceData).filter(runsHere)
		: [];
	const noTool = fileGame && !runnableTools.length;
	const toolInstalled = (toolId: string) =>
		!!library.getEntry(toolId, TOOL_VERSION);
	// The tool it opens in: the one picked in the install dialog, else the
	// one set for it, else an installed one or the first
	const neededTool = fileGame
		? gameTool(appData, runnableTools, toolInstalled, {
				instance: instanceData,
				picked: pickedTool ?? library.getEntry(appId, instanceId)?.tool,
			})
		: undefined;
	// When that isn't installed: offered in the install dialog, to install
	// along with it
	const missingTool =
		neededTool && !toolInstalled(neededTool.id) ? neededTool : undefined;
	// Another tool picked in the install dialog: the game goes into its
	// Games folder, unless the user chose another one and both tools let them
	const lastPicked = useRef<string | undefined>(undefined);
	const pickTool = async (toolId: string) => {
		lastPicked.current = toolId;
		const picked = runnableTools.find((tool) => tool.id === toolId);
		const before = await resolveDownloadDir();
		const chosen =
			!folderTool &&
			!!picked &&
			!needsGamesFolder(picked) &&
			!!instanceDir &&
			instanceDir !== before;
		setPickedTool(toolId);
		const dir = await resolveDownloadDir(toolId);
		// Not of one picked before the last
		if (dir && !chosen && lastPicked.current === toolId) setInstanceDir(dir);
	};
	// The tool it opens in from now on, picked by the Launch button
	const contextMenu = useContextMenu();
	const toolMenu = contextMenu(() =>
		runnableTools.map((tool) => ({
			label: tool.name,
			checked: tool.id === neededTool?.id,
			hint: toolInstalled(tool.id) ? undefined : t("tools.install.missing"),
			onSelect: () => library.updateEntry(appId, instanceId, { tool: tool.id }),
		})),
	);

	return {
		runnableTools,
		noTool,
		neededTool,
		missingTool,
		toolInstalled,
		pickTool,
		toolMenu,
	};
};

type GameTools = ReturnType<typeof useGameTools>;

export type { GameTools };
export default useGameTools;
