// download/index.ts runs the patches and this uses its cancel error. Each only
// calls the other's functions, never at load time.

import { invokeCommand, LauncherError } from "#lib/core/errors.js";
import { cancelledError } from "#lib/download/index.js";
import { withWork } from "#lib/download/work.js";
import { folderKeep } from "#lib/instance/keep.js";
import { cleanUpProgram } from "#lib/patches/program.js";
import { isUndoable } from "#lib/patches/undo.js";
import { type DownloadItem, DownloadStatus } from "#schema/download.js";
import {
	type AppDetails,
	type ConfigTask,
	type DeltaTask,
	forInstance,
	type InstanceDetails,
	isKnownTask,
	type JsonValue,
	type KnownTask,
	type Os,
	type PatchDetails,
	type ProgramTask,
	type Replacement,
	type ScriptTask,
	tasksFor,
	type XmlTask,
} from "#schema/registry.js";

/*
 * Patches an app defines and its instances use (see forInstance). Each runs as its own item in the download queue, once the
 * downloads queued with it finished: `install` ones after the instance's own
 * files arrive, `launch` ones before every launch. Its tasks run in order:
 * replacing strings in game files (patches::patch_file in the backend),
 * editing text, JSON, YAML, KeyValues, INI and XML files (patches::config),
 * applying binary differences (patches::delta), copying, moving and deleting
 * files (patches::files), running scripts (patches::script) and programs such
 * as installers (patches::program), both through the script dialog, which
 * asks the user first. A task that fails stops the
 * patch, and the files go back to how they were before it (patches::backup),
 * but for what its scripts and programs did.
 */

/** A script or program a patch wants to run, for the script dialog. */
interface ScriptRequest {
	// The patch's queue id: cancelling it stops the script
	id: string;
	instanceId: string;
	installDir: string;
	script: ScriptTask | ProgramTask;
	signal?: AbortSignal;
}

/**
 * Shows the script, asks the user when they haven't agreed to it before,
 * and runs it with its output on screen. Resolves with true once it exited
 * with 0, and with false at once when it is skipped, such as when this system
 * has no shell for it. A program is asked
 * about every time, and runs in a window of its own. Rejects as cancelled
 * when the user declines or stops it.
 */
type RunScript = (request: ScriptRequest) => Promise<boolean>;

interface PatchContext {
	id: string;
	instanceId: string;
	installDir: string;
	// What the player keeps in the folder (folderKeep): file operations leave
	// it alone
	keep?: string[];
	signal?: AbortSignal;
	patchItem: (patch: (item: DownloadItem) => Partial<DownloadItem>) => void;
	runScript: RunScript;
}

type StringFormat = "metadata" | "assembly";

/**
 * Replaces strings in a file of the instance folder. Resolves with how many
 * changed, or null when the file isn't there and `optional` allows that.
 * With `patch`, the id of the patch it is part of, the file is kept for
 * undoing it.
 */
const patchFile = (
	dir: string,
	file: string,
	format: StringFormat,
	replacements: Replacement[],
	optional = false,
	patch?: string,
) =>
	invokeCommand<number | null>("patch_file", {
		dir,
		file,
		format,
		replacements,
		optional,
		patch,
	});

type EditTask = ConfigTask | XmlTask | Extract<KnownTask, { kind: "text" }>;

type ValueEdit = { path: (string | number)[]; value: JsonValue };
const valueArgs = (edits: ValueEdit[] = []) =>
	edits.map(({ path, value }) => ({ path, value: JSON.stringify(value) }));

/**
 * A config task as the backend takes it. Values go as JSON text, so objects
 * keep the order the registry gives their keys in.
 */
const configArgs = (task: EditTask) => ({
	file: task.file,
	format: task.kind,
	edits: {
		replacements: task.replace ?? [],
		set: valueArgs("set" in task ? task.set : undefined),
		add: valueArgs("add" in task ? task.add : undefined),
		remove: ("remove" in task ? task.remove : undefined) ?? [],
	},
	optional: task.optional ?? false,
	create: ("create" in task && task.create) || false,
});

/**
 * Edits a text, JSON, YAML, KeyValues, INI or XML file of the instance folder in
 * place, creating it first when the task says so. Resolves with how many
 * changes were made (0 when the file already held them), or null when the
 * file isn't there and `optional` allows that.
 */
const patchConfig = (dir: string, task: EditTask, patch: string) =>
	invokeCommand<number | null>("patch_config", {
		dir,
		...configArgs(task),
		patch,
	});

/** A delta task as the backend takes it. */
const deltaArgs = ({ file, diff, source, result, optional }: DeltaTask) => ({
	file,
	diff,
	source,
	result,
	optional: optional ?? false,
});

/**
 * The values at `paths` in a config file of the instance folder `dir`, as
 * JSON: null for a path the file lacks, and for all of them when the file
 * isn't there. Reads only (see read_config).
 */
const readConfig = (
	dir: string,
	file: string,
	format: ConfigTask["kind"],
	paths: (string | number)[][],
) =>
	invokeCommand<(JsonValue | null)[]>("read_config", {
		dir,
		file,
		format,
		paths,
	});

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? "";

/** What the queue item shows while a task runs, after the patch's name. */
const taskLabel = (task: KnownTask): string => {
	switch (task.kind) {
		case "metadata":
		case "assembly":
		case "text":
		case "json":
		case "yaml":
		case "keyvalues":
		case "ini":
		case "xml":
		case "delta":
			return fileName(task.file);
		case "script":
		case "program":
			return task.file ? fileName(task.file) : "";
		case "files":
			return "";
	}
};

/** A patch with what the player keeps, for its file operations. */
interface RunnablePatch extends PatchDetails {
	keep?: string[];
}

/**
 * Patches an instance uses for a variant that run at `stage`, in app order,
 * with only their tasks for the variant. One left with none is left out.
 */
const patchesFor = (
	app: Pick<AppDetails, "patches"> & Partial<Pick<AppDetails, "keep" | "mods">>,
	instance: Pick<InstanceDetails, "version">,
	os: Os,
	stage: PatchDetails["when"],
): RunnablePatch[] => {
	const keep = folderKeep(app);
	return (app.patches ?? [])
		.filter(
			(patch) =>
				forInstance(instance)(patch) &&
				patch.when === stage &&
				(!patch.os?.length || patch.os.includes(os)),
		)
		.map((patch) => ({ ...patch, tasks: tasksFor(patch.tasks, os) }))
		.filter((patch) => patch.tasks.length)
		.map((patch) =>
			keep.length &&
			patch.tasks.some(
				(task) => task.kind === "files" || task.kind === "program",
			)
				? { ...patch, keep }
				: patch,
		);
};

/** Whether undoing puts back what a task changed: not a script's or program's changes. */
const isTracked = (task: PatchDetails["tasks"][number]) =>
	isKnownTask(task) && task.kind !== "script" && task.kind !== "program";

/**
 * Runs a patch's tasks in order. When one fails or the patch is cancelled,
 * the files the others changed go back to how they were. The originals of
 * what a mod's patch changed are kept, for when it is turned off (see
 * lib/patches/undo).
 */
const runPatch = async (patch: RunnablePatch, context: PatchContext) => {
	const { installDir: dir } = context;
	if (!patch.tasks.some(isTracked)) return runTasks(patch, context);
	await invokeCommand<void>("begin_patch", { dir, patch: patch.id });
	const { patchItem } = context;
	const end = (done: boolean) =>
		invokeCommand<void>("end_patch", {
			dir,
			patch: patch.id,
			done,
			undoable: done && isUndoable(patch.id),
		});
	try {
		await runTasks(patch, context);
	} catch (err) {
		patchItem(() => ({
			work: { phase: "restoring", done: 0, total: 0 },
			workingFile: patch.name ?? patch.id,
		}));
		// Why it failed matters more; what could not go back is tried again
		// before the next patch
		await end(false).catch((undo) =>
			console.error("Restoring the files after a patch failed:", undo),
		);
		throw err;
	}
	await end(true);
};

const runTasks = async (patch: RunnablePatch, context: PatchContext) => {
	const { installDir, patchItem, signal } = context;
	const name = patch.name ?? patch.id;
	const count = patch.tasks.length;
	for (const [index, task] of patch.tasks.entries()) {
		if (signal?.aborted) throw cancelledError();
		if (!isKnownTask(task)) {
			const type = task.type === "patch" ? (task.kind ?? task.type) : task.type;
			throw new LauncherError(
				"errors.patch.unsupported",
				`This launcher can't run "${type}" tasks. Update it to install this.`,
				{ type },
			);
		}
		const label = taskLabel(task);
		const step = { index: index + 1, count };
		patchItem(() => ({
			status: DownloadStatus.Patching,
			workingFile: label ? `${name}: ${label}` : name,
			work: { phase: "patching", done: 0, total: 0, step },
		}));
		switch (task.kind) {
			case "metadata":
			case "assembly":
				await patchFile(
					installDir,
					task.file,
					task.kind,
					task.replace,
					task.optional,
					patch.id,
				);
				break;
			case "text":
			case "json":
			case "yaml":
			case "keyvalues":
			case "ini":
			case "xml":
				await patchConfig(installDir, task, patch.id);
				break;
			case "delta":
				await withWork(
					patchItem,
					(channel) =>
						invokeCommand<number | null>("patch_delta", {
							dir: installDir,
							task: deltaArgs(task),
							patch: patch.id,
							channel,
						}),
					step,
				);
				break;
			case "files":
				await withWork(
					patchItem,
					(channel) =>
						invokeCommand<number>("patch_files", {
							dir: installDir,
							steps: task.steps,
							keep: context.keep ?? patch.keep ?? [],
							patch: patch.id,
							channel,
						}),
					step,
				);
				break;
			case "script":
			case "program": {
				const ran = await context.runScript({
					id: context.id,
					instanceId: context.instanceId,
					installDir,
					script: task,
					signal,
				});
				if (ran && task.kind === "program")
					await cleanUpProgram(
						installDir,
						task,
						context.keep ?? patch.keep ?? [],
					);
				break;
			}
		}
	}
	if (signal?.aborted) throw cancelledError();
};

/** Whether any of these patches runs a script or a program. */
const hasScripts = (patches: PatchDetails[]): boolean =>
	patches.some((patch) =>
		patch.tasks.some(
			(task) =>
				task.type === "patch" &&
				(task.kind === "script" || task.kind === "program"),
		),
	);

export type { PatchContext, RunnablePatch, RunScript, ScriptRequest };
export { configArgs, deltaArgs, hasScripts, patchesFor, readConfig, runPatch };
