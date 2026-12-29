import type { RegistryDetails } from "./app.ts";
import { isSafeRelativePath } from "./common.ts";
import { isKnownSource } from "./modSources.ts";
import type { FileStep, KnownTask } from "./patches.ts";
import { type SaveLocation, savePathProblem } from "./saves.ts";

/*
 * Rules a registry can break while still parsing: ids it names that it
 * doesn't define, and ids it defines twice. `yarn registry-schema --check`
 * runs them over the registries the launcher ships. Imported by relative .ts
 * paths, like the rest of the format (see ../registry.ts).
 */

type App = RegistryDetails["apps"][number];
type Tool = NonNullable<RegistryDetails["tools"]>[number];

/** The ids a list holds more than once. */
const duplicates = (ids: string[]): string[] => [
	...new Set(ids.filter((id, index) => ids.indexOf(id) !== index)),
];

/**
 * Earlier names that are still in use, or that two things say they had: a
 * player's install under one could be either's.
 */
const renameProblems = (
	what: string,
	things: { name: string; before: readonly string[] | undefined }[],
	taken: readonly string[],
): string[] => [
	...things.flatMap(({ name, before = [] }) =>
		before
			.filter((old) => taken.includes(old))
			.map(
				(old) => `${name}: renamedFrom names ${old}, which is still ${what}`,
			),
	),
	...duplicates(things.flatMap(({ before }) => [...new Set(before)])).map(
		(old) => `renamedFrom names ${old} more than once`,
	),
];

const presetProblems = (
	app: Pick<App, "presets" | "presetGroups">,
): string[] => {
	const problems: string[] = [];
	const groupIds = (app.presetGroups ?? []).map((group) => group.id);
	for (const id of duplicates(groupIds))
		problems.push(`defines preset group ${id} twice`);
	for (const preset of app.presets ?? [])
		if (preset.group && !groupIds.includes(preset.group))
			problems.push(
				`preset ${preset.id} is in group ${preset.group}, which isn't defined`,
			);
	// Arguments and variables for one system have os of their own
	for (const id of duplicates((app.presets ?? []).map((preset) => preset.id)))
		problems.push(`defines preset ${id} twice`);
	return problems;
};

// The prefixes of the ids of the patches the launcher makes of tasks
const RESERVED_PATCH_IDS = ["mod:", "task:"];

const patchProblems = (app: App): string[] => {
	const problems: string[] = [];
	const patchIds = (app.patches ?? []).map((patch) => patch.id);
	// Two with one id would run as one
	for (const id of duplicates(patchIds))
		problems.push(`defines patch ${id} twice`);
	// The launcher names the runs of mods' and instances' tasks so: one of
	// these would run in place of theirs
	for (const id of patchIds)
		if (RESERVED_PATCH_IDS.some((prefix) => id.startsWith(prefix)))
			problems.push(
				`patch ${id} starts with ${id.split(":")[0]}:, kept for the launcher`,
			);
	return problems;
};

/**
 * Instance versions: each once, and the mods and patches that name some name
 * ones there are. A misspelt one would leave the mod or patch out of it.
 */
const instanceProblems = (app: App): string[] => {
	const problems: string[] = [];
	const versions = app.instances.map((instance) => instance.version);
	for (const version of duplicates(versions))
		problems.push(`defines instance ${version} twice`);
	problems.push(
		...renameProblems(
			"an instance",
			app.instances.map(({ version, renamedFrom }) => ({
				name: `instance ${version}`,
				before: renamedFrom,
			})),
			versions,
		),
	);
	const named = [
		...(app.mods ?? []).map((mod) => [`mod ${mod.id}`, mod.instances] as const),
		...(app.patches ?? []).map(
			(patch) => [`patch ${patch.id}`, patch.instances] as const,
		),
	];
	for (const [what, instances] of named) {
		if (instances?.length === 0)
			problems.push(`${what} is for no instance (an empty instances list)`);
		for (const version of instances ?? [])
			if (!versions.includes(version))
				problems.push(`${what} names instance ${version}, which isn't defined`);
	}
	return problems;
};

type Mod = NonNullable<App["mods"]>[number];
type PatchTask = NonNullable<App["patches"]>[number]["tasks"][number];

/** Every list of tasks of an app or a tool, with the name of what has it. */
const taskLists = (
	owner: Pick<App, "patches" | "mods"> & {
		instances?: App["instances"];
		tasks?: Task[];
	},
): { where: string; tasks: Task[] }[] => [
	{ where: "tasks", tasks: owner.tasks ?? [] },
	...(owner.patches ?? []).map((patch) => ({
		where: `patch ${patch.id}`,
		tasks: (patch.tasks ?? []) as Task[],
	})),
	...(owner.instances ?? []).map((instance) => ({
		where: `instance ${instance.version}`,
		tasks: instance.tasks ?? [],
	})),
	...(owner.mods ?? []).flatMap((mod) => [
		{
			where: `mod ${mod.id}`,
			tasks: [...(mod.tasks ?? []), ...((mod.cleanup ?? []) as Task[])],
		},
		...(mod.versions ?? []).map((version) => ({
			where: `mod ${mod.id} version ${version.id}`,
			tasks: [...(version.tasks ?? []), ...((version.cleanup ?? []) as Task[])],
		})),
	]),
];

/** The patch tasks of a list of the kind asked for, its options' included. */
const patchTasks = <K extends KnownTask["kind"]>(
	tasks: Task[],
	kind: K,
): Extract<KnownTask, { kind: K }>[] =>
	tasks
		.flatMap((task) =>
			task.type === "choice"
				? (task as Choice).options.flatMap((option) => option.tasks as Task[])
				: [task],
		)
		.filter(
			(task) => task.type === "patch" && (task as PatchTask).kind === kind,
		) as unknown as Extract<KnownTask, { kind: K }>[];

const isPattern = (entry: string) => entry.trim().startsWith("regex:");
const isFolder = (path: string) => /[\\/]\s*$/.test(path);
// The launcher's own folders in an instance's (files::is_launcher_path)
const isReserved = (path: string) =>
	/^(\.?[\\/])*\.launcher-(kept|backup)[ .]*([\\/]|$)/i.test(path.trim());

/** What is wrong with a files task's or a delta's paths. */
const pathProblems = (path: string): string[] =>
	isPattern(path)
		? []
		: !isSafeRelativePath(path)
			? [`${path} leaves the instance directory`]
			: isReserved(path)
				? [`${path} is in a folder the launcher keeps for itself`]
				: [];

const stepProblems = (step: FileStep): string[] => {
	switch (step.op) {
		case "delete":
			return step.files.flatMap(pathProblems);
		case "folder":
			return pathProblems(step.path);
		default:
			return [
				...pathProblems(step.from),
				...pathProblems(step.to),
				...((isPattern(step.from) || isFolder(step.from)) && !isFolder(step.to)
					? [`${step.from} needs a folder to go to: end ${step.to} in "/"`]
					: []),
			];
	}
};

/**
 * What the schema can't say about deltas and file operations: paths that
 * leave the instance, a folder put in place of a file.
 */
const fileTaskProblems = (owner: Parameters<typeof taskLists>[0]): string[] =>
	taskLists(owner).flatMap(({ where, tasks }) => [
		...patchTasks(tasks, "files")
			.flatMap((task) => task.steps.flatMap(stepProblems))
			.map((problem) => `${where} files task: ${problem}`),
		...patchTasks(tasks, "delta").flatMap((task) => [
			...[task.file, task.diff]
				.flatMap(pathProblems)
				.map((problem) => `${where} delta task: ${problem}`),
			...(task.file === task.diff
				? [`${where} delta task: ${task.file} can't be its own diff`]
				: []),
		]),
	]);

/** Deltas a wrong version of their file would break, with nothing to tell. */
const deltaWarnings = (owner: Parameters<typeof taskLists>[0]): string[] =>
	taskLists(owner).flatMap(({ where, tasks }) =>
		patchTasks(tasks, "delta")
			.filter((task) => !task.source)
			.map(
				(task) =>
					`${where} delta task: without a source hash, another version of ${task.file} is patched too, and broken`,
			),
	);

/**
 * What a mod's requires and conflicts name that isn't there: a mod, a
 * version, versions of a mod without any. A default mod that needs another
 * one at a version other than its default would be left unused.
 */
const dependencyProblems = (app: App, mod: Mod): string[] => {
	const problems: string[] = [];
	for (const [kind, refs] of [
		["requires", mod.requires],
		["conflicts with", mod.conflicts],
	] as const)
		for (const ref of refs ?? []) {
			const other = (app.mods ?? []).find((m) => m.id === ref.mod);
			if (!other) {
				problems.push(`mod ${mod.id} ${kind} ${ref.mod}, which isn't defined`);
				continue;
			}
			if (!ref.versions) continue;
			const versions = (other.versions ?? []).map((v) => v.id);
			if (!versions.length) {
				problems.push(
					`mod ${mod.id} ${kind} versions of ${ref.mod}, which has none`,
				);
				continue;
			}
			for (const version of ref.versions)
				if (!versions.includes(version))
					problems.push(
						`mod ${mod.id} ${kind} ${ref.mod} ${version}, which isn't defined`,
					);
			const fallback =
				(other.versions ?? []).find((v) => v.default)?.id ?? versions[0];
			if (
				kind === "requires" &&
				mod.default &&
				!ref.versions.includes(fallback)
			)
				problems.push(
					`default mod ${mod.id} requires ${ref.mod} at a version other than its default, so it is left unused`,
				);
		}
	return problems;
};

const modProblems = (app: App): string[] => {
	const problems: string[] = [];
	const modIds = (app.mods ?? []).map((mod) => mod.id);
	for (const id of duplicates(modIds)) problems.push(`defines mod ${id} twice`);
	const groupIds = (app.modGroups ?? []).map((group) => group.id);
	for (const id of duplicates(groupIds))
		problems.push(`defines mod group ${id} twice`);
	for (const group of app.modGroups ?? [])
		if (!(app.mods ?? []).some((mod) => mod.group === group.id))
			problems.push(`mod group ${group.id} has no mods`);
	for (const mod of app.mods ?? []) {
		problems.push(...dependencyProblems(app, mod));
		if (mod.group && !groupIds.includes(mod.group))
			problems.push(
				`mod ${mod.id} is in group ${mod.group}, which isn't defined`,
			);
		const versions = mod.versions ?? [];
		for (const id of duplicates(versions.map((v) => v.id)))
			problems.push(`mod ${mod.id} defines version ${id} twice`);
		if (versions.filter((v) => v.default).length > 1)
			problems.push(`mod ${mod.id} has more than one default version`);
		const settings = mod.settings ?? [];
		for (const id of duplicates(settings.map((s) => s.id)))
			problems.push(`mod ${mod.id} defines setting ${id} twice`);
		const settingGroups = (mod.settingGroups ?? []).map((group) => group.id);
		for (const id of duplicates(settingGroups))
			problems.push(`mod ${mod.id} defines setting group ${id} twice`);
		for (const id of settingGroups)
			if (!settings.some((setting) => setting.group === id))
				problems.push(`mod ${mod.id} setting group ${id} has no settings`);
		for (const setting of settings) {
			const where = `mod ${mod.id} setting ${setting.id}`;
			// Listed with the settings without a group, under no heading
			if (
				typeof setting.group === "string" &&
				!settingGroups.includes(setting.group)
			)
				problems.push(
					`${where} is in group ${setting.group}, which isn't defined`,
				);
			if (setting.type === "select") {
				const options = (setting.options as { value: string }[]).map(
					(option) => option.value,
				);
				for (const id of duplicates(options))
					problems.push(`${where} lists option ${id} twice`);
				if (
					setting.default !== undefined &&
					!options.includes(setting.default as string)
				)
					problems.push(
						`${where} defaults to ${setting.default}, not an option`,
					);
				const targets = (setting.targets ?? []) as {
					if?: unknown[];
				}[];
				for (const value of targets.flatMap((target) => target.if ?? []))
					if (!options.includes(String(value)))
						problems.push(`${where} has a target for ${value}, not an option`);
			}
			if (setting.type === "number") {
				const { min, max } = setting as { min?: number; max?: number };
				const value = setting.default as number;
				if (
					(min !== undefined && value < min) ||
					(max !== undefined && value > max)
				)
					problems.push(`${where} defaults to ${value}, out of its range`);
			}
		}
	}
	return problems;
};

type Task = App["instances"][number]["tasks"][number];
type Choice = Extract<Task, { type: "choice" }>;

const choicesIn = (tasks: Task[] | undefined): Choice[] =>
	(tasks ?? []).filter((task): task is Choice => task.type === "choice");

/**
 * What is wrong with the choices of an instance or a mod (`where` names it),
 * given its lists of tasks: for a mod, its own and its versions', whose
 * choices with one id are one.
 */
const choiceListProblems = (
	where: string,
	lists: { where: string; tasks: Task[] | undefined }[],
): string[] => {
	const problems: string[] = [];
	for (const list of lists) {
		const choices = choicesIn(list.tasks);
		for (const id of duplicates(choices.map((choice) => choice.id)))
			problems.push(`${list.where} defines choice ${id} twice`);
		for (const choice of choices) {
			for (const id of duplicates(choice.options.map((option) => option.id)))
				problems.push(
					`${list.where} choice ${choice.id} defines option ${id} twice`,
				);
			if (choice.options.filter((option) => option.default).length > 1)
				problems.push(
					`${list.where} choice ${choice.id} has more than one default option`,
				);
		}
	}
	// An option no list gives a task does nothing
	const all = lists.flatMap((list) => choicesIn(list.tasks));
	const reported = new Set<string>();
	for (const choice of all)
		for (const option of choice.options) {
			const key = `${choice.id}/${option.id}`;
			if (reported.has(key)) continue;
			const empty = all
				.filter((other) => other.id === choice.id)
				.every((other) =>
					other.options
						.filter((o) => o.id === option.id)
						.every((o) => !o.tasks.length),
				);
			if (!empty) continue;
			reported.add(key);
			problems.push(
				`${where} choice ${choice.id} option ${option.id} has no tasks`,
			);
		}
	return problems;
};

const choiceProblems = (app: App): string[] => [
	// Cast registries in tests may leave the tasks out
	...app.instances.flatMap((instance) =>
		choiceListProblems(instance.version, [
			{ where: instance.version, tasks: instance.tasks },
		]),
	),
	...(app.mods ?? []).flatMap((mod) =>
		choiceListProblems(`mod ${mod.id}`, [
			{ where: `mod ${mod.id}`, tasks: mod.tasks },
			...(mod.versions ?? []).map((version) => ({
				where: `mod ${mod.id} version ${version.id}`,
				tasks: version.tasks,
			})),
		]),
	),
];

/**
 * What is wrong in how a game starts: a file a tool opens next to an
 * executable, a file no tool can be found for, a platform game without one.
 */
const launchProblems = (app: App): string[] => {
	const problems: string[] = [];
	const owners = [
		{ where: "the app", launch: app.launch },
		...app.instances.map((instance) => ({
			where: `instance ${instance.version}`,
			launch: instance.launch,
		})),
	];
	for (const { where, launch } of owners)
		if (launch?.file && launch.executable)
			problems.push(`${where} names both a file and an executable`);
	if (owners.some(({ launch }) => launch?.file))
		for (const preset of app.presets ?? [])
			if (preset.executable)
				problems.push(
					`preset ${preset.id} names an executable, but a tool opens the game`,
				);
	for (const instance of app.instances) {
		const file = instance.launch?.file ?? app.launch?.file;
		const tool = instance.launch?.tool ?? app.launch?.tool;
		if (file && !tool && !app.platform)
			problems.push(
				`instance ${instance.version} names a file but no platform or tool to open it`,
			);
		if (!file && (tool || app.platform))
			problems.push(
				`instance ${instance.version} has a platform or tool but no file for it to open`,
			);
	}
	return problems;
};

/**
 * Whether a keep list (see keepSchema) has `path`, as Rust's files/rules.rs
 * matches it: a path whole in any case, a folder with what is in it, or a
 * pattern. A pattern JavaScript can't read is left to that check.
 */
const keeps = (keep: readonly string[], path: string): boolean => {
	const file = path.replaceAll("\\", "/").replace(/^\.\//, "");
	const lower = file.toLowerCase();
	return keep.some((rule) => {
		const line = rule.trim();
		if (line.startsWith("regex:")) {
			try {
				return new RegExp(line.slice(6)).test(file);
			} catch {
				return false;
			}
		}
		const listed = line
			.replaceAll("\\", "/")
			.replace(/^\.\//, "")
			.toLowerCase();
		if (!listed) return false;
		return listed.endsWith("/")
			? lower.startsWith(listed.replace(/\/+$/, "/"))
			: lower === listed;
	});
};

/**
 * Executables a keep list has: the player's once there, an update would
 * never bring a new one. Those of the app, its instances, its mods and
 * their versions, against the app's keep and every mod's.
 */
const keptExecutables = (
	keep: readonly string[],
	launches: (Pick<NonNullable<App["launch"]>, "executable"> | undefined)[],
): string[] => [
	...new Set(
		launches.flatMap((launch) =>
			Object.values(launch?.executable ?? {}).filter((file) =>
				keeps(keep, file),
			),
		),
	),
];

const keepProblems = (app: App): string[] =>
	keptExecutables(
		[...(app.keep ?? []), ...(app.mods ?? []).flatMap((mod) => mod.keep ?? [])],
		[
			app.launch,
			...app.instances.map((instance) => instance.launch),
			...(app.presets ?? []),
			...(app.mods ?? []).flatMap((mod) => [
				mod.launch,
				...(mod.versions ?? []).map((version) => version.launch),
			]),
		],
	).map((file) => `keep has the executable ${file}, which then never updates`);

/** Save paths the launcher would refuse or find nothing by. */
const saveProblems = (app: App): string[] => {
	const problemsOf = (what: string, saves: SaveLocation[] | undefined) =>
		(saves ?? []).flatMap((save) => {
			const problem = savePathProblem(save);
			return problem ? [`${what} ${save.path}: ${problem}`] : [];
		});
	return [
		...problemsOf("saves", app.saves),
		...app.instances.flatMap((instance) =>
			problemsOf(`instance ${instance.version} saves`, instance.saves),
		),
	];
};

/**
 * A site named twice for one version: a mod remembers only which site it is
 * from, so its updates would come by the first one's rules.
 */
const modSourceProblems = (app: App): string[] =>
	app.instances.flatMap(({ version }) =>
		duplicates(
			(app.modSources ?? [])
				.filter(({ instances }) => instances?.includes(version) ?? true)
				.map(({ type }) => type),
		).map((type) => `instance ${version} has two ${type} modSources`),
	);

/** What is wrong in a tool: how it opens a game, its tasks' choices. */
const toolProblems = (tool: Tool): string[] => [
	...presetProblems(tool),
	...fileTaskProblems(tool),
	...(tool.launch?.file || tool.launch?.tool
		? ["a tool's launch has no file or tool"]
		: []),
	...(tool.run && !tool.run.args.some((arg) => arg.value.includes("{file}"))
		? ["run doesn't pass {file}"]
		: []),
	...choiceListProblems("tasks", [{ where: "tasks", tasks: tool.tasks }]),
	...keptExecutables(tool.keep ?? [], [
		tool.launch,
		...(tool.presets ?? []),
	]).map((file) => `keep has the executable ${file}, which then never updates`),
];

/** What is wrong in a parsed registry, one line per problem. */
const registryProblems = (registry: RegistryDetails): string[] => [
	// A tool installs as an app of the same id: the two can't share one
	...duplicates([
		...registry.apps.map((app) => app.id),
		...(registry.tools ?? []).map((tool) => tool.id),
	]).map((id) => `defines app or tool ${id} twice`),
	...renameProblems(
		"defined",
		registry.apps.map(({ id, renamedFrom }) => ({
			name: id,
			before: renamedFrom,
		})),
		[...registry.apps, ...(registry.tools ?? [])].map(({ id }) => id),
	),
	...registry.apps.flatMap((app) =>
		[
			...presetProblems(app),
			...instanceProblems(app),
			...patchProblems(app),
			...fileTaskProblems(app),
			...modProblems(app),
			...choiceProblems(app),
			...launchProblems(app),
			...keepProblems(app),
			...saveProblems(app),
			...modSourceProblems(app),
		].map((problem) => `${app.id}: ${problem}`),
	),
	...(registry.tools ?? []).flatMap((tool) =>
		toolProblems(tool).map((problem) => `${tool.id}: ${problem}`),
	),
];

/** Whether a game has a Steam app of its own, which 480 (Spacewar) isn't. */
const hasSteamApp = (app: App): boolean =>
	[
		app.launch?.steam?.appId,
		...app.instances.flatMap(({ launch, tasks }) => [
			launch?.steam?.appId,
			...(tasks as Task[])
				.flatMap((task) =>
					task.type === "choice"
						? (task as Choice).options.flatMap((o) => o.tasks as Task[])
						: [task],
				)
				.map((task) => ("appId" in task ? Number(task.appId) : undefined)),
		]),
	].some((id) => id && id !== 480);

/**
 * What may be wrong but needn't be: a game a tool opens with no tool for it
 * here (another of the user's registries may have it), a delta that can't
 * tell the file it is for. Reported, never failed on.
 */
const registryWarnings = (registry: RegistryDetails): string[] => {
	const tools = (registry.tools ?? []).filter((tool) => tool.run);
	const deltas = [...registry.apps, ...(registry.tools ?? [])].flatMap(
		(owner) => deltaWarnings(owner).map((warning) => `${owner.id}: ${warning}`),
	);
	const unopened = registry.apps.flatMap((app) =>
		app.instances.flatMap((instance) => {
			const file = instance.launch?.file ?? app.launch?.file;
			if (!file) return [];
			const named = instance.launch?.tool ?? app.launch?.tool;
			const platform = app.platform?.toLowerCase();
			const opened = tools.some((tool) =>
				named
					? tool.id === named
					: !!platform &&
						(tool.platforms ?? []).some((p) => p.toLowerCase() === platform),
			);
			return opened
				? []
				: [
						`${app.id}: instance ${instance.version} has no tool here to open it (${named ?? `platform ${app.platform}`}); fine when another registry has one`,
					];
		}),
	);
	const unfound = registry.apps
		.filter(
			(app) =>
				(app.modSources ?? []).some(
					(source) =>
						isKnownSource(source) &&
						source.type === "thunderstore" &&
						!source.community &&
						!source.steamAppId,
				) && !hasSteamApp(app),
		)
		.map(
			(app) =>
				`${app.id}: thunderstore modSources has no community, and no Steam app to find it by`,
		);
	return [...deltas, ...unopened, ...unfound];
};

export { registryProblems, registryWarnings };
