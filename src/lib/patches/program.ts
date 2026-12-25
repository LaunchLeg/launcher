import { Channel } from "@tauri-apps/api/core";
import { invokeCommand, LauncherError } from "#lib/core/errors.js";
import type { ProgramTask } from "#schema/registry.js";

/*
 * Programs a registry's patches run, such as installers (patches::program in
 * the backend): which file it would be, and with which arguments.
 */

/** patches::program::Program */
interface Program {
	// From the instance folder, with "/" slashes
	path: string;
	size: number;
	// A batch file's text
	content: string | null;
	// Of the file as it is now: run_program runs no other
	stamp: string;
	// Named like an installer
	likely: boolean;
}

/** patches::program::ProgramSearch */
interface ProgramSearch {
	runnable: boolean;
	programs: Program[];
}

// ERROR_SUCCESS_REBOOT_REQUIRED and ERROR_SUCCESS_REBOOT_INITIATED: an
// installer that is done and wants a restart
const DONE_CODES = [0, 3010, 1641];

/** Whether a program that exited with `code` did what it was run for. */
const programSucceeded = (code: number) => DONE_CODES.includes(code);

/** A program task's arguments, with {installDir} filled in. */
const programArgs = (task: ProgramTask, installDir: string) =>
	(task.args ?? []).map((arg) => arg.split("{installDir}").join(installDir));

/** What a program task could run in the folder, best first. */
const searchPrograms = (dir: string, task: ProgramTask) =>
	invokeCommand<ProgramSearch>("find_programs", {
		dir,
		file: task.file,
		folder: task.folder,
	});

/**
 * Deletes the installer's folder of a task that asks for it, once it ran.
 * No originals are kept, unlike with a files task: it can be as large as the
 * game. The game is installed by then, so a file still in use only stays.
 */
const cleanUpProgram = async (
	dir: string,
	task: ProgramTask,
	keep: string[],
) => {
	if (!task.cleanup || !task.folder) return;
	const folder = task.folder
		.split(/[\\/]/)
		.filter((part) => part && part !== ".")
		.join("/");
	if (!folder) return;
	await invokeCommand<number>("patch_files", {
		dir,
		steps: [{ op: "delete", files: [`${folder}/`] }],
		keep,
		channel: new Channel(),
	}).catch((err) =>
		console.warn("Deleting the installer's folder failed:", err),
	);
};

/**
 * The files a program task can run, best first. Undefined when it is to be
 * skipped: on a system that can't run them, or with none there when the task
 * is optional. Without that, having none fails.
 */
const findPrograms = async (
	dir: string,
	task: ProgramTask,
): Promise<Program[] | undefined> => {
	const { runnable, programs } = await searchPrograms(dir, task);
	if (!runnable) return undefined;
	if (programs.length) return programs;
	if (task.optional) return undefined;
	throw task.file
		? new LauncherError(
				"errors.program.missing",
				`${task.file} isn't in the instance folder`,
				{ file: task.file },
			)
		: new LauncherError(
				"errors.program.not_found",
				"The instance folder has no program to run",
			);
};

/**
 * The one to offer first: the only one, or the best when it is named like an
 * installer. Otherwise the user has to pick.
 */
const suggestedProgram = (programs: Program[]): Program | undefined =>
	programs.length === 1 || programs[0]?.likely ? programs[0] : undefined;

export type { Program };
export {
	cleanUpProgram,
	findPrograms,
	programArgs,
	programSucceeded,
	searchPrograms,
	suggestedProgram,
};
