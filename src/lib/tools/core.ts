import { samePlatform } from "#lib/library/platforms.js";
import { allTasks } from "#lib/tasks/resolve.js";
import {
	type AppDetails,
	CONFIG_KINDS,
	type ConfigTask,
	type InstanceDetails,
	type JsonValue,
	type PatchDetails,
	type RegistryDetails,
	type ToolDetails,
	type XmlTask,
} from "#schema/registry.js";

/*
 * Tools (emulators and other programs games share) are installed, updated,
 * moved and uninstalled as apps with a single instance, so all of that is the
 * apps' code. They are only listed apart from the games.
 */

/**
 * The version of a tool's only instance. It never changes: a tool is updated
 * in place, and its folder is <storage>/<tool id>/app.
 */
const TOOL_VERSION = "app";

// One app per tool object, so it is the same one each time (React compares
// them, and the checksum records are written into its tasks)
const asApps = new WeakMap<ToolDetails, AppDetails>();

/** A tool as an app with one instance. */
const toolApp = (tool: ToolDetails): AppDetails => {
	const known = asApps.get(tool);
	if (known) return known;
	const app: AppDetails = {
		id: tool.id,
		name: tool.name,
		description: tool.description,
		assets: {
			logo: tool.assets.logo,
			card: tool.assets.card ?? tool.assets.logo,
			background: tool.assets.background ?? tool.assets.logo,
			icon: tool.assets.icon,
		},
		links: tool.links,
		launch: tool.launch,
		presets: tool.presets,
		presetGroups: tool.presetGroups,
		keep: tool.keep,
		instances: [
			{
				version: TOOL_VERSION,
				name: tool.name,
				tasks: tool.tasks,
			},
		],
	};
	asApps.set(tool, app);
	return app;
};

/** A registry's games and tools, the tools as apps (see toolApp). */
const registryApps = (
	registry: Pick<RegistryDetails, "apps" | "tools">,
): AppDetails[] => [...registry.apps, ...(registry.tools ?? []).map(toolApp)];

type ToolMatch = Pick<ToolDetails, "id" | "platforms" | "run">;
type GameMatch = Pick<AppDetails, "platform" | "launch">;

/**
 * Whether a game opens in the tool: the one its launch.tool names, else one
 * listing its platform. A tool that opens no files (no run) opens none.
 */
const usesTool = (
	tool: ToolMatch,
	app: GameMatch,
	instance?: Pick<InstanceDetails, "launch">,
): boolean => {
	if (!tool.run) return false;
	const named = instance?.launch?.tool ?? app.launch?.tool;
	if (named) return tool.id === named;
	return (
		!!app.platform &&
		(tool.platforms ?? []).some((listed) =>
			samePlatform(listed, app.platform ?? ""),
		)
	);
};

/** The tools a game opens in, from every registry, in their order. */
const toolsFor = <T extends ToolMatch>(
	app: GameMatch,
	tools: readonly T[],
	instance?: Pick<InstanceDetails, "launch">,
): T[] => tools.filter((tool) => usesTool(tool, app, instance));

/**
 * The tool a game installs under and opens in: the one the user picked
 * while it can, else one in the library, else the first that opens it.
 */
const gameTool = <T extends ToolMatch>(
	app: GameMatch,
	tools: readonly T[],
	installed: (toolId: string) => boolean,
	{
		instance,
		picked,
	}: { instance?: Pick<InstanceDetails, "launch">; picked?: string } = {},
): T | undefined => {
	const offered = toolsFor(app, tools, instance);
	return (
		offered.find((tool) => tool.id === picked) ??
		offered.find((tool) => installed(tool.id)) ??
		offered[0]
	);
};

/** Whether the tool's games have to be in its games folder (gamesFolder). */
const needsGamesFolder = (tool: Pick<ToolDetails, "gamesFolder">): boolean =>
	tool.gamesFolder !== "any";

/** The placeholder for the folder a tool's games go into. */
const GAMES_DIR = "{gamesDir}";

/** A games folder as {gamesDir} puts it in, with "/" slashes. */
const gamesDirValue = (gamesDir: string) => gamesDir.replaceAll("\\", "/");

const isConfigTask = (task: {
	type: string;
	kind?: unknown;
}): task is ConfigTask | XmlTask =>
	task.type === "patch" &&
	(task.kind === "xml" ||
		(CONFIG_KINDS as readonly unknown[]).includes(task.kind));

// The lists of a config task whose values {gamesDir} may be in
const valueEdits = (task: ConfigTask | XmlTask) => [
	...(task.set ?? []),
	...("add" in task ? (task.add ?? []) : []),
];

const withGamesDirValue = (value: JsonValue, gamesDir: string): JsonValue => {
	if (typeof value === "string") return value.split(GAMES_DIR).join(gamesDir);
	if (Array.isArray(value))
		return value.map((item) => withGamesDirValue(item, gamesDir));
	if (value && typeof value === "object")
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				key,
				withGamesDirValue(item, gamesDir),
			]),
		);
	return value;
};

/**
 * The patch with {gamesDir} in its config tasks' values put in, with "/"
 * slashes: programs read those on every system (Eden writes its own paths
 * so). Scripts are left as they are: one is approved by its content.
 */
const withGamesDir = (patch: PatchDetails, gamesDir: string): PatchDetails => {
	const dir = gamesDirValue(gamesDir);
	let changed = false;
	const tasks = patch.tasks.map((task) => {
		if (!setsGamesDir(task) || !isConfigTask(task)) return task;
		changed = true;
		const filled = <T extends { value: JsonValue }>(edits: T[] | undefined) =>
			edits?.map((edit) => ({
				...edit,
				value: withGamesDirValue(edit.value, dir),
			}));
		return {
			...task,
			...(task.set && { set: filled(task.set) }),
			...("add" in task && task.add && { add: filled(task.add) }),
		} as typeof task;
	});
	return changed ? { ...patch, tasks } : patch;
};

// Whether a config task's values hold {gamesDir}
const setsGamesDir = (task: { type: string; kind?: unknown }) =>
	isConfigTask(task) && JSON.stringify(valueEdits(task)).includes(GAMES_DIR);

/** Whether a patch puts {gamesDir} in (see withGamesDir). */
const usesGamesDir = (patch: Pick<PatchDetails, "tasks">): boolean =>
	(patch.tasks ?? []).some(setsGamesDir);

/**
 * The files a tool's tasks write {gamesDir} into. A player's kept copy of
 * one is written again when the folder changes.
 */
const gamesDirFiles = (tool: Pick<ToolDetails, "tasks">): string[] => [
	...new Set(
		allTasks([tool.tasks]).flatMap((task) =>
			setsGamesDir(task) && isConfigTask(task)
				? [task.file.replaceAll("\\", "/")]
				: [],
		),
	),
];

export {
	GAMES_DIR,
	gamesDirFiles,
	gamesDirValue,
	gameTool,
	needsGamesFolder,
	registryApps,
	TOOL_VERSION,
	toolApp,
	toolsFor,
	usesGamesDir,
	usesTool,
	withGamesDir,
};
