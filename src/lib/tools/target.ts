import {
	entryVariant,
	hostVariants,
	launchFile,
} from "#lib/instance/variants.js";
import type { GameProcess } from "#lib/launch/running.js";
import { instanceExecutable } from "#lib/mods/core.js";
import { gameTool, TOOL_VERSION, toolApp } from "#lib/tools/core.js";
import type { LibraryEntry } from "#schema/library.js";
import type {
	AppDetails,
	InstanceDetails,
	ToolDetails,
} from "#schema/registry.js";

/** `file` (with "/" slashes) in `dir`, with the folder's own separator. */
const inFolder = (dir: string, file: string): string => {
	const separator = dir.includes("\\") ? "\\" : "/";
	return [dir.replace(/[\\/]+$/, ""), ...file.split(/[\\/]/)].join(separator);
};

/** Whether this machine can run the tool. */
const runsHere = (tool: ToolDetails): boolean => {
	const app = toolApp(tool);
	return hostVariants(app, app.instances[0]).length > 0;
};

/** The tool an installed game opens in, and the tool's library entry. */
const installedTool = (
	app: AppDetails,
	instance: Pick<InstanceDetails, "launch">,
	entry: Pick<LibraryEntry, "tool">,
	tools: readonly ToolDetails[],
	entries: readonly LibraryEntry[],
): { tool: ToolDetails; entry: LibraryEntry } | undefined => {
	const own = (toolId: string) =>
		entries.find(
			(other) => other.appId === toolId && other.instanceId === TOOL_VERSION,
		);
	const tool = gameTool(app, tools, (toolId) => !!own(toolId), {
		instance,
		picked: entry.tool,
	});
	const toolEntry = tool && own(tool.id);
	return tool && toolEntry ? { tool, entry: toolEntry } : undefined;
};

/**
 * What runs when an installed instance is played, to find, watch and stop:
 * the game's own program, or for a game a tool opens, the tool's program
 * with the game's file (a full path). `undefined` when nothing would start:
 * no file is known, or the game's tool isn't installed.
 */
const launchTarget = (
	app: AppDetails,
	instance: InstanceDetails,
	entry: LibraryEntry,
	tools: readonly ToolDetails[],
	entries: readonly LibraryEntry[],
): GameProcess | undefined => {
	const os = entryVariant(entry) ?? "windows";
	const executable = instanceExecutable(app, instance, entry, os);
	if (!executable) return undefined;
	if (!launchFile(app, instance)) return { dir: entry.installPath, executable };
	const found = installedTool(app, instance, entry, tools, entries);
	if (!found) return undefined;
	const asApp = toolApp(found.tool);
	const program = instanceExecutable(
		asApp,
		asApp.instances[0],
		found.entry,
		entryVariant(found.entry) ?? "windows",
	);
	return program
		? {
				dir: found.entry.installPath,
				executable: program,
				file: inFolder(entry.installPath, executable),
			}
		: undefined;
};

/**
 * What runs for an installed game a tool opens, to keep a move from
 * touching it while it runs; undefined for any other entry, whose own
 * program is checked.
 */
const runningAs = (
	apps: readonly AppDetails[],
	tools: readonly ToolDetails[],
	entries: readonly LibraryEntry[],
	entry: LibraryEntry,
): GameProcess | undefined => {
	const app = apps.find((a) => a.id === entry.appId);
	const instance = app?.instances.find((i) => i.version === entry.instanceId);
	return app && instance && launchFile(app, instance)
		? launchTarget(app, instance, entry, tools, entries)
		: undefined;
};

export { inFolder, installedTool, launchTarget, runningAs, runsHere };
