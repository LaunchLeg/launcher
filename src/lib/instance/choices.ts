import { folderKeep } from "#lib/instance/keep.js";
import { patchesFor } from "#lib/patches/run.js";
import {
	allTasks,
	type OfferedChoice,
	offeredChoices,
	type Picks,
	pickAll,
	resolveTasks,
} from "#lib/tasks/resolve.js";
import { type StepTarget, taskSteps } from "#lib/tasks/steps.js";
import type { DownloadOptions, JobInput } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import {
	type AppDetails,
	type DownloadConfig,
	forInstance,
	type InstanceDetails,
	isDownloadTask,
	isKnownTask,
	type Os,
	type PatchTask,
} from "#schema/registry.js";

/*
 * An instance's choices: the options its tasks offer, such as Steam or a
 * torrent for where its files come from. The user picks when installing and
 * the picks are kept in the library entry, by choice id.
 *
 * Without a usable pick (an install from before choices, a folder imported,
 * an option the registry dropped) a choice goes to its default, else to its
 * first option offered.
 */

type WithTasks = Pick<InstanceDetails, "tasks">;

// The ids of the runs of an instance's own patch tasks
const INSTANCE_RUN_PREFIX = "task:";

/** The choices an instance offers for a variant, with the options that are. */
const instanceChoices = (instance: WithTasks, os: Os): OfferedChoice[] =>
	offeredChoices([instance.tasks], os);

/** The option of each choice for a variant, `wanted` while it is offered. */
const pickChoices = (
	instance: WithTasks,
	os: Os,
	wanted: Picks | undefined,
): Picks => pickAll(instanceChoices(instance, os), wanted);

/** The options an installed instance uses, see pickChoices. */
const entryChoices = (
	instance: WithTasks,
	entry: Pick<LibraryEntry, "choices"> | undefined,
	os: Os,
): Picks => pickChoices(instance, os, entry?.choices);

/**
 * The instance's downloads for a variant and some picks (see pickChoices):
 * its own, and those of the options picked, in order.
 */
const instanceFiles = (
	instance: WithTasks,
	os: Os,
	picks: Picks | undefined,
): DownloadConfig[] =>
	resolveTasks([instance.tasks], os, picks).filter(isDownloadTask);

/** Queue entries for the downloads of an instance's variant and picks. */
const instanceDownloads = (
	instance: WithTasks,
	instanceId: string,
	installDir: string,
	os: Os,
	picks: Picks | undefined,
): DownloadOptions[] =>
	instanceFiles(instance, os, picks).map((download) => ({
		instanceId,
		installDir,
		download,
		os,
	}));

/**
 * The steps of installing an instance's files for a variant and some picks
 * (see pickChoices): its downloads in order, each run of its patch tasks in
 * its place (`task:<k>`, counted from 1), then the app's `install`
 * patches. Its patch tasks and the app's install patches read as pending
 * until they ran, see launchInstance.
 */
const instanceSteps = (
	app: Pick<AppDetails, "name" | "patches" | "keep" | "mods">,
	instance: Pick<InstanceDetails, "tasks" | "version" | "name">,
	target: StepTarget,
	picks: Picks | undefined,
): JobInput[] => {
	const { appId, instanceId, installDir, os } = target;
	const at = { ...target, keep: target.keep ?? folderKeep(app) };
	return [
		...taskSteps(resolveTasks([instance.tasks], os, picks), at, {
			id: (k) => `${INSTANCE_RUN_PREFIX}${k}`,
			name: instance.name ?? app.name,
			when: "install",
		}),
		...patchesFor(app, instance, os, "install").map((patch) => ({
			appId,
			instanceId,
			installDir,
			patch,
		})),
	];
};

/**
 * Whether this launcher can install the instance: it knows every task in
 * it, its choices' options included, and every task of the app's patches
 * it gets. One it can't is shown, asking for an update, and never
 * installed or verified.
 */
const isSupportedInstance = (
	app: Pick<AppDetails, "patches">,
	instance: Pick<InstanceDetails, "tasks" | "version">,
): boolean =>
	allTasks([instance.tasks]).every(
		(task) => isDownloadTask(task) || isKnownTask(task as PatchTask),
	) &&
	(app.patches ?? [])
		.filter(forInstance(instance))
		.every((patch) => patch.tasks.every(isKnownTask));

export {
	entryChoices,
	INSTANCE_RUN_PREFIX,
	instanceChoices,
	instanceDownloads,
	instanceFiles,
	instanceSteps,
	isSupportedInstance,
	pickChoices,
};
