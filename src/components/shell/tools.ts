import { useCallback } from "react";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { type GamesFolder, toolGamesDir } from "#lib/instance/dirs.js";
import { launchFile } from "#lib/instance/variants.js";
import { gameTool, needsGamesFolder } from "#lib/tools/core.js";
import { runsHere } from "#lib/tools/target.js";
import type { AppDetails, ToolDetails } from "#schema/registry.js";

/**
 * The tool a game opens in, which it installs under: one that runs here, as
 * the install dialog offers. Undefined for a game no tool opens. `picked` is
 * a tool picked for it before its library entry records one.
 */
const useGameTool = () => {
	const { games, tools } = useRegistry();
	const { entries } = useLibrary();
	return useCallback(
		(
			appId: string,
			instanceId?: string,
			picked?: string,
		): ToolDetails | undefined => {
			const app = games.find((game) => game.id === appId);
			const instance = app?.instances.find((i) => i.version === instanceId);
			if (!app || !launchFile(app, instance)) return undefined;
			const pick = (from: ToolDetails[]) =>
				gameTool(
					app,
					from,
					(toolId) => entries.some((entry) => entry.appId === toolId),
					{
						instance,
						picked:
							picked ??
							entries.find(
								(entry) =>
									entry.appId === appId && entry.instanceId === instanceId,
							)?.tool,
					},
				);
			return pick(tools.filter(runsHere)) ?? pick(tools);
		},
		[games, tools, entries],
	);
};

/**
 * The tool whose games folder a game has to be in, so the user picks no
 * folder for it; undefined for any other game. As useGameTool.
 */
const useFolderTool = () => {
	const toolOfGame = useGameTool();
	return useCallback(
		(...game: Parameters<typeof toolOfGame>) => {
			const tool = toolOfGame(...game);
			return tool && needsGamesFolder(tool) ? tool : undefined;
		},
		[toolOfGame],
	);
};

/**
 * The games folder of the tool a game opens in (see useGameTool), which the
 * game installs into (see appInstallDir); undefined for a game no tool opens.
 */
const useGamesFolderOf = () => {
	const { getAppSettings } = useLibrary();
	const toolOfGame = useGameTool();
	return useCallback(
		async (
			appId: string,
			storage?: string | null,
			instanceId?: string,
			picked?: string,
		): Promise<GamesFolder | undefined> => {
			const tool = toolOfGame(appId, instanceId, picked);
			return (
				tool && {
					dir: await toolGamesDir(tool.id, getAppSettings(tool.id), storage),
					required: needsGamesFolder(tool),
				}
			);
		},
		[toolOfGame, getAppSettings],
	);
};

/**
 * The installed games that open in a tool, from the library: each in the
 * tool it was set to, or would pick (see gameTool).
 */
const useToolGames = () => {
	const { tools, games } = useRegistry();
	const { entries } = useLibrary();
	return useCallback(
		(toolId: string): AppDetails[] => {
			const tool = tools.find((listed) => listed.id === toolId);
			if (!tool) return [];
			const installed = (id: string) => entries.some((e) => e.appId === id);
			return games.filter((game) =>
				entries.some(
					(entry) =>
						entry.appId === game.id &&
						gameTool(game, tools, installed, {
							instance: game.instances.find(
								(i) => i.version === entry.instanceId,
							),
							picked: entry.tool,
						})?.id === toolId,
				),
			);
		},
		[tools, games, entries],
	);
};

export { useFolderTool, useGamesFolderOf, useGameTool, useToolGames };
