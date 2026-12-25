import type { JobInput } from "#schema/download.js";
import {
	isDownloadTask,
	type OptionTask,
	type Os,
	type PatchDetails,
	type PatchTask,
} from "#schema/registry.js";

/*
 * An instance's or a mod's tasks as the steps of a download job: each
 * download on its own, and each run of adjacent patch tasks as one patch in
 * its place, so a patch finds the files listed before it and none of those
 * after it.
 */

interface StepTarget {
	appId: string;
	instanceId: string;
	installDir: string;
	os: Os;
	// What the player keeps in the folder (folderKeep): put aside during
	// the downloads, and changed by the patch tasks only when it just came
	keep?: string[];
}

interface StepRuns {
	// The id of the k-th run of patch tasks, counted from 1
	id: (k: number) => string;
	name?: string;
	// `install` for an instance's: they read as pending until they ran
	when: PatchDetails["when"];
	modId?: string;
}

/** Whether a task is a patch task, of a kind this launcher knows or not. */
const isPatchTask = (task: OptionTask): task is PatchTask =>
	task.type === "patch";

/**
 * The steps of resolved tasks (see resolveTasks), in order. Tasks this
 * launcher does not know are left out.
 */
const taskSteps = (
	tasks: readonly OptionTask[],
	target: StepTarget,
	runs: StepRuns,
): JobInput[] => {
	const { appId, instanceId, installDir, os } = target;
	const keep = target.keep?.length ? { keep: target.keep } : {};
	const steps: JobInput[] = [];
	let run: PatchTask[] | undefined;
	let count = 0;
	for (const task of tasks) {
		if (isPatchTask(task)) {
			if (!run) {
				run = [];
				count += 1;
				steps.push({
					appId,
					instanceId,
					installDir,
					...(runs.modId && { modId: runs.modId }),
					...keep,
					patch: {
						id: runs.id(count),
						name: runs.name,
						when: runs.when,
						tasks: run,
					},
				});
			}
			run.push(task);
			continue;
		}
		if (!isDownloadTask(task)) continue;
		run = undefined;
		steps.push({
			instanceId,
			installDir,
			download: task,
			...(runs.modId && { modId: runs.modId }),
			...keep,
			os,
		});
	}
	return steps;
};

export type { StepRuns, StepTarget };
export { isPatchTask, taskSteps };
