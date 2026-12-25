/*
 * What an instance, a mod or a mod version does, as a list of tasks: files
 * to download, patches, and choices between other tasks, of which the user
 * picks one option (where to download from, say). This module turns such a
 * list into the tasks that run for a variant and the picks, in order.
 *
 * Choices with one id share a pick: a mod's and its version's, so one pick
 * says where both download from. Their options are offered together, each
 * once, by id.
 */

/** Anything in a list of tasks: what the registry gives, or a choice. */
interface Task {
	type: string;
	os?: unknown;
}

interface ChoiceOption<T extends Task = Task> {
	id: string;
	name: string;
	description?: string;
	default?: boolean;
	os?: string[];
	tasks: T[];
}

interface ChoiceTask<T extends Task = Task> {
	type: "choice";
	id: string;
	name: string;
	description?: string;
	os?: string[];
	options: ChoiceOption<T>[];
}

/** An option offered: the first one with its id, of the choices sharing it. */
type OfferedOption = Pick<ChoiceOption, "id" | "name" | "description"> & {
	default?: boolean;
};

/** A choice offered for a variant, with the options that are. */
interface OfferedChoice {
	id: string;
	name: string;
	description?: string;
	options: OfferedOption[];
}

/** The user's picks, by choice id: the option's id. */
type Picks = Readonly<Record<string, string>>;

const isChoice = <T extends Task>(
	task: T | ChoiceTask<T>,
): task is ChoiceTask<T> => task.type === "choice" && "options" in task;

/** Whether a task is for a variant: one without os is for every one. */
const forOs = (task: { os?: unknown }, os: string): boolean => {
	const list = task.os;
	return !Array.isArray(list) || !list.length || list.includes(os);
};

/** The tasks of an option that run for a variant. */
const optionTasks = <T extends Task>(
	option: ChoiceOption<T>,
	os: string,
): T[] =>
	forOs(option, os) ? option.tasks.filter((task) => forOs(task, os)) : [];

/**
 * The choices in some lists of tasks offered for a variant, in the order
 * they first come. An option is offered when it has a task for the variant
 * in one of the choices sharing its id, and comes where it is first listed;
 * a choice is offered when it has an option that is.
 */
const offeredChoices = (
	lists: readonly (readonly (Task | ChoiceTask)[])[],
	os: string,
): OfferedChoice[] => {
	const choices: (OfferedChoice & { offered: Set<string> })[] = [];
	for (const task of lists.flat()) {
		if (!isChoice(task) || !forOs(task, os)) continue;
		let choice = choices.find((c) => c.id === task.id);
		if (!choice) {
			choice = {
				id: task.id,
				name: task.name,
				description: task.description,
				options: [],
				offered: new Set(),
			};
			choices.push(choice);
		}
		for (const option of task.options) {
			if (optionTasks(option, os).length) choice.offered.add(option.id);
			if (choice.options.some((o) => o.id === option.id)) continue;
			choice.options.push({
				id: option.id,
				name: option.name,
				description: option.description,
				default: option.default,
			});
		}
	}
	return choices.flatMap(({ offered, ...choice }) => {
		const options = choice.options.filter((o) => offered.has(o.id));
		return options.length ? [{ ...choice, options }] : [];
	});
};

/**
 * The option a choice uses: the user's pick while it is offered, else the
 * default, else the first one offered.
 */
const pickOption = (
	choice: OfferedChoice,
	wanted: string | undefined,
): string | undefined =>
	(
		choice.options.find((o) => o.id === wanted) ??
		choice.options.find((o) => o.default) ??
		choice.options[0]
	)?.id;

/** The option of every choice offered, see pickOption. */
const pickAll = (choices: OfferedChoice[], picks: Picks | undefined): Picks =>
	Object.fromEntries(
		choices.flatMap((choice) => {
			const id = pickOption(choice, picks?.[choice.id]);
			return id === undefined ? [] : [[choice.id, id]];
		}),
	);

/**
 * The tasks that run for a variant, in order: each list's own, and in place
 * of each choice the tasks of the option picked (see pickAll, over all the
 * lists, so choices sharing an id share the pick).
 */
const resolveTasks = <T extends Task>(
	lists: readonly (readonly (T | ChoiceTask<T>)[])[],
	os: string,
	picks: Picks | undefined,
): T[] => {
	const picked = pickAll(offeredChoices(lists, os), picks);
	return lists.flat().flatMap((task): T[] => {
		if (!isChoice(task)) return forOs(task, os) ? [task] : [];
		if (!forOs(task, os)) return [];
		const option = task.options.find((o) => o.id === picked[task.id]);
		return option ? optionTasks(option, os) : [];
	});
};

/** Whether two sets of picks pick the same; none is no pick. */
const samePicks = (a: Picks | undefined, b: Picks | undefined): boolean => {
	const left = Object.entries(a ?? {});
	return (
		left.length === Object.keys(b ?? {}).length &&
		left.every(([id, option]) => b?.[id] === option)
	);
};

/** Every task of some lists, those of every option included, for any variant. */
const allTasks = <T extends Task>(
	lists: readonly (readonly (T | ChoiceTask<T>)[])[],
): T[] =>
	lists
		.flat()
		.flatMap((task) =>
			isChoice(task) ? task.options.flatMap((o) => o.tasks) : [task],
		);

/**
 * The tasks for a variant with any pick: each list's own, and those of every
 * option offered for it, in order.
 */
const tasksForAny = <T extends Task>(
	lists: readonly (readonly (T | ChoiceTask<T>)[])[],
	os: string,
): T[] =>
	lists.flat().flatMap((task): T[] => {
		if (!isChoice(task)) return forOs(task, os) ? [task] : [];
		if (!forOs(task, os)) return [];
		return task.options.flatMap((option) => optionTasks(option, os));
	});

// The non-empty os lists of a task and what it is in
const osLists = (...owners: { os?: unknown }[]): string[][] =>
	owners.flatMap(({ os }) =>
		Array.isArray(os) && os.length ? [os as string[]] : [],
	);

/**
 * The variants some tasks are tagged for (`counts` picks which tasks count):
 * by their own os and that of the choice and option they are in. Empty when
 * none of them is tagged, which leaves them for every variant.
 */
const taggedSystems = <T extends Task>(
	lists: readonly (readonly (T | ChoiceTask<T>)[])[],
	counts: (task: T) => boolean,
): Set<string> => {
	const tagged = new Set<string>();
	const add = (task: T, ...owners: { os?: unknown }[]) => {
		if (!counts(task)) return;
		const [first, ...rest] = osLists(...owners, task);
		for (const os of first ?? [])
			if (rest.every((list) => list.includes(os))) tagged.add(os);
	};
	for (const task of lists.flat()) {
		if (!isChoice(task)) add(task);
		else
			for (const option of task.options)
				for (const inner of option.tasks) add(inner, task, option);
	}
	return tagged;
};

export type {
	ChoiceOption,
	ChoiceTask,
	OfferedChoice,
	OfferedOption,
	Picks,
	Task,
};
export {
	allTasks,
	forOs,
	isChoice,
	offeredChoices,
	pickAll,
	pickOption,
	resolveTasks,
	samePicks,
	taggedSystems,
	tasksForAny,
};
