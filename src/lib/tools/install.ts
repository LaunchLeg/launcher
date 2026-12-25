import { LauncherError } from "#lib/core/errors.js";
import { instanceSteps, isSupportedInstance } from "#lib/instance/choices.js";
import { assertInstallDir, instanceInstallDir } from "#lib/instance/dirs.js";
import { isFreshFolder } from "#lib/instance/unfinished.js";
import { hostVariants } from "#lib/instance/variants.js";
import type { LaunchLibrary } from "#lib/launch/instance.js";
import { TOOL_VERSION, toolApp } from "#lib/tools/core.js";
import type { JobInput } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { JobRecord } from "#schema/queue.js";
import type { ToolDetails } from "#schema/registry.js";

interface InstallToolDeps extends LaunchLibrary {
	addEntry: (entry: LibraryEntry) => Promise<void>;
	// The download manager's enqueue; rejects when a step failed or was
	// cancelled, which it reports itself
	enqueue: (
		steps: JobInput[],
		options?: { notify?: boolean; record?: JobRecord },
	) => Promise<void>;
}

/**
 * Installs a tool where a new one goes, for the first system this machine
 * runs it on, as the install dialog would with nothing changed. Resolves
 * true once its files are there, false when a step failed or was cancelled
 * (the download manager said so); throws when it can't be installed here.
 */
const installTool = async (
	tool: ToolDetails,
	{ getEntry, getAppSettings, addEntry, updateEntry, enqueue }: InstallToolDeps,
): Promise<boolean> => {
	const app = toolApp(tool);
	const instance = app.instances[0];
	// It uses a task this launcher doesn't know
	if (!isSupportedInstance(app, instance))
		throw new LauncherError("errors.launcher.tool_needs_update", undefined, {
			tool: tool.name,
		});
	const os = hostVariants(app, instance)[0];
	if (!os)
		throw new LauncherError("errors.launcher.tool_unsupported", undefined, {
			tool: tool.name,
		});
	const existing = getEntry(tool.id, TOOL_VERSION);
	const installDir = await instanceInstallDir(
		tool.id,
		TOOL_VERSION,
		getAppSettings(tool.id),
		existing,
	);
	assertInstallDir(installDir);
	if (!existing)
		await addEntry({
			appId: tool.id,
			instanceId: TOOL_VERSION,
			appName: tool.name,
			instanceName: tool.name,
			os,
			installPath: installDir,
			status: "incomplete",
			createdFolder: (await isFreshFolder(installDir)) || undefined,
			addedAt: new Date().toISOString(),
		});
	try {
		await enqueue(
			instanceSteps(
				app,
				instance,
				{ appId: tool.id, instanceId: TOOL_VERSION, installDir, os },
				undefined,
			),
			{
				notify: true,
				record: {
					kind: "install",
					appId: tool.id,
					instanceId: TOOL_VERSION,
				},
			},
		);
	} catch {
		return false;
	}
	await updateEntry(tool.id, TOOL_VERSION, { status: "installed" });
	return true;
};

export { installTool };
