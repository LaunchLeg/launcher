import { invokeCommand } from "#lib/core/errors.js";
import { instanceSteps } from "#lib/instance/choices.js";
import { folderKeep, keptPatch } from "#lib/instance/keep.js";
import { programArgs, searchPrograms } from "#lib/patches/program.js";
import {
	configArgs,
	deltaArgs,
	patchesFor,
	type RunnablePatch,
} from "#lib/patches/run.js";
import { withGamesDir } from "#lib/tools/core.js";
import { isPatchStep } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import {
	type AppDetails,
	type InstanceDetails,
	isKnownTask,
	type Os,
	type PatchTask,
	type ScriptTask,
} from "#schema/registry.js";

/*
 * What a version's patches would change in its files as they are now. The
 * backend works the tasks out in order without writing (patches::preview);
 * scripts and programs can only be named.
 */

/** patches::preview::FileChange */
interface FileChange {
	kind: "create" | "change" | "copy" | "move" | "delete" | "folder";
	path: string;
	to: string | null;
	// Sizes in bytes, when known
	before: number | null;
	after: number | null;
}

/** patches::preview::Difference */
interface Difference {
	before: string;
	after: string;
	// The first line, in a text file
	line: number | null;
}

/** patches::preview::Preview: the lists hold the first ones, not all */
interface TaskChanges {
	files: FileChange[];
	fileCount: number;
	differences: Difference[];
	count: number;
	skipped: boolean;
	error: { key: string; params?: Record<string, string> } | null;
}

type TaskPreview =
	| { type: "changes"; file?: string; changes: TaskChanges }
	// `content` is null when the script is for another system
	| { type: "script"; script: ScriptTask; content: string | null }
	// `files` are those it could run now; null on a system that can't
	| { type: "program"; files: string[] | null; args: string[] }
	| { type: "unknown"; kind: string };

interface PatchPreview {
	id: string;
	name: string;
	when: "install" | "launch";
	tasks: TaskPreview[];
}

/** The patches of a version, in the order they run: its tasks', the app's. */
const versionPatches = (
	app: AppDetails,
	instance: InstanceDetails,
	entry: Pick<LibraryEntry, "choices" | "installPath">,
	os: Os,
): RunnablePatch[] => [
	...instanceSteps(
		app,
		instance,
		{
			appId: app.id,
			instanceId: instance.version,
			installDir: entry.installPath,
			os,
		},
		entry.choices,
	)
		.filter(isPatchStep)
		.map((step) => ({
			...step.patch,
			...(step.keep && { keep: step.keep }),
		})),
	...patchesFor(app, instance, os, "launch"),
];

/** A task as patches::preview::Task takes it; `undefined` for what it can't. */
const previewTask = (task: PatchTask, patch: RunnablePatch) => {
	if (!isKnownTask(task)) return undefined;
	switch (task.kind) {
		case "metadata":
		case "assembly":
			return {
				kind: "strings",
				file: task.file,
				format: task.kind,
				replacements: task.replace,
				optional: task.optional ?? false,
			};
		case "text":
		case "json":
		case "yaml":
		case "keyvalues":
		case "ini":
		case "xml":
			return { kind: "config", ...configArgs(task) };
		case "delta":
			return { kind: "delta", patch: patch.id, task: deltaArgs(task) };
		case "files":
			return { kind: "files", steps: task.steps, keep: patch.keep ?? [] };
		case "script":
		case "program":
			return undefined;
	}
};

const previewPatches = async (
	app: AppDetails,
	instance: InstanceDetails,
	entry: Pick<
		LibraryEntry,
		"choices" | "gamesDir" | "installPath" | "keptPatched"
	>,
	os: Os,
): Promise<PatchPreview[]> => {
	const dir = entry.installPath;
	const keep = folderKeep(app);
	// As the queue runs them (see DownloadQueue): the version's own tasks
	// leave out kept files they changed before
	const patches = await Promise.all(
		versionPatches(app, instance, entry, os).map(async (listed) => {
			const patch: RunnablePatch = listed.id.startsWith("task:")
				? (await keptPatch(dir, listed, keep, entry.keptPatched ?? [])).patch
				: listed;
			return entry.gamesDir === undefined
				? patch
				: withGamesDir(patch, entry.gamesDir);
		}),
	);
	// All at once: each finds what the ones before it would have done
	const tasks = patches.flatMap((patch: RunnablePatch) =>
		patch.tasks.flatMap((task) => previewTask(task, patch) ?? []),
	);
	const changes = tasks.length
		? await invokeCommand<TaskChanges[]>("preview_patch", { dir, tasks })
		: [];
	let next = 0;
	const results: PatchPreview[] = [];
	for (const patch of patches) {
		const previews: TaskPreview[] = [];
		for (const task of patch.tasks) {
			if (!isKnownTask(task))
				previews.push({
					type: "unknown",
					kind: String(task.kind ?? task.type),
				});
			else if (task.kind === "script") {
				const info = await invokeCommand<{
					runnable: boolean;
					content: string;
				}>("prepare_script", { dir, script: task });
				previews.push({
					type: "script",
					script: task,
					content: info.runnable ? info.content : null,
				});
			} else if (task.kind === "program") {
				const { runnable, programs } = await searchPrograms(dir, task);
				previews.push({
					type: "program",
					// One a download is yet to bring is still named
					files: runnable
						? task.file
							? [task.file]
							: programs.map(({ path }) => path)
						: null,
					args: programArgs(task, dir),
				});
			} else
				previews.push({
					type: "changes",
					file: "file" in task ? task.file : undefined,
					changes: changes[next++],
				});
		}
		results.push({
			id: patch.id,
			name: patch.name ?? patch.id,
			when: patch.when,
			tasks: previews,
		});
	}
	return results;
};

export type { Difference, FileChange, PatchPreview, TaskChanges, TaskPreview };
export { previewPatches, previewTask, versionPatches };
