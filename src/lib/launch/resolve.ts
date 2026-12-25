import { INSTALL_DIR, isEnvName, parseEnv } from "#lib/launch/env.js";
import {
	effectiveArgsMode,
	pickedPresetIds,
	registryArgs,
	selectedPresets,
	tokenizeArgs,
} from "#lib/launch/options.js";
import type {
	AppSettings,
	ArgsMode,
	LibraryEntry,
	UserPreset,
} from "#schema/library.js";
import type {
	AppDetails,
	ArgValue,
	EnvVar,
	InstanceDetails,
	Os,
} from "#schema/registry.js";

/*
 * Everything a game starts with, from every place that adds to it, in one
 * order. The launch, the prefix tools and the settings preview all read it
 * from here, so they never differ.
 *
 * Arguments:
 *   1. the base: the app's launch args, then the instance's, then the
 *      user's app-wide ones, then the user's for the instance; each of the
 *      user's either adds to what is before it or replaces it (see
 *      effectiveArgsMode)
 *   2. the picked presets: the registry's in registry order, then the user's
 *   3. the used mods, in mod order: each mod's parts in order
 *   4. a link's parameters
 * Variables (a later one replaces an earlier one by name, unless a registry
 * entry has `append`):
 *   1. SteamAppId and SteamGameId
 *   2. the app's, then the instance's
 *   3. the picked presets'
 *   4. the used mods'
 *   5. the user's text: app-wide, then the instance's
 */

/** Where an argument or a variable came from. */
type LaunchSource =
	| { kind: "steam" }
	| { kind: "app" }
	| { kind: "instance" }
	| { kind: "app-user" }
	| { kind: "instance-user" }
	| { kind: "preset"; id: string; name: string; user: boolean }
	| { kind: "mod"; id: string; name: string; part?: string }
	| { kind: "link" };

/**
 * Something a used mod adds: the mod's own variables and arguments, its
 * version's, or one setting's. `part` names it in the preview.
 */
interface ModLaunchPart {
	part?: string;
	env?: EnvVar[];
	args?: ArgValue[];
	// Arguments already split, used as they are
	argv?: string[];
}

interface ModLaunch {
	id: string;
	name: string;
	parts: ModLaunchPart[];
}

interface LaunchInputs {
	app: Pick<AppDetails, "launch" | "presets" | "presetGroups">;
	instance: Pick<InstanceDetails, "launch">;
	os: Os;
	installDir: string;
	mods?: ModLaunch[];
	user?: {
		appArgs?: string;
		appArgsMode?: ArgsMode;
		args?: string;
		argsMode?: ArgsMode;
		appEnv?: string;
		env?: string;
		// Not set: the registry's default presets
		presetIds?: string[];
		userPresets?: UserPreset[];
	};
	linkArgs?: string[];
}

interface ResolvedArg {
	value: string;
	source: LaunchSource;
}

interface ResolvedVar {
	name: string;
	value: string;
	// What set it: one, or several when registry entries appended to it
	sources: LaunchSource[];
	// What it replaced, earliest first
	overridden: Array<{ value: string; source: LaunchSource }>;
}

interface ResolvedLaunch {
	args: ResolvedArg[];
	env: ResolvedVar[];
}

const resolveLaunchOptions = ({
	app,
	instance,
	os,
	installDir,
	mods = [],
	user = {},
	linkArgs = [],
}: LaunchInputs): ResolvedLaunch => {
	/* Arguments */
	const tagged = (values: string[], source: LaunchSource): ResolvedArg[] =>
		values.map((value) => ({ value, source }));
	let base = [
		...tagged(registryArgs(app.launch?.args, os, installDir), {
			kind: "app",
		}),
		...tagged(registryArgs(instance.launch?.args, os, installDir), {
			kind: "instance",
		}),
	];
	for (const [args, mode, kind] of [
		[user.appArgs, user.appArgsMode, "app-user"],
		[user.args, user.argsMode, "instance-user"],
	] as const) {
		const own = tagged(tokenizeArgs(args ?? ""), { kind });
		base =
			effectiveArgsMode(args, mode) === "replace" ? own : [...base, ...own];
	}
	const presets = selectedPresets(app, user.userPresets, os, user.presetIds);
	const presetSource = (preset: (typeof presets)[number]): LaunchSource => ({
		kind: "preset",
		id: preset.id,
		name: preset.name,
		user: preset.kind === "user",
	});
	const presetArgs = presets.flatMap((preset) =>
		tagged(
			preset.kind === "registry"
				? registryArgs(preset.args, os, installDir)
				: tokenizeArgs(preset.args ?? ""),
			presetSource(preset),
		),
	);
	const modArgs = mods.flatMap((mod) =>
		mod.parts.flatMap((part) => {
			const source: LaunchSource = {
				kind: "mod",
				id: mod.id,
				name: mod.name,
				part: part.part,
			};
			return tagged(
				[...registryArgs(part.args, os, installDir), ...(part.argv ?? [])],
				source,
			);
		}),
	);

	/* Variables */
	const vars = new Map<string, ResolvedVar>();
	const set = (
		name: string,
		value: string,
		source: LaunchSource,
		append?: string,
	) => {
		const before = vars.get(name);
		if (before && append !== undefined && before.value) {
			before.value = `${before.value}${append}${value}`;
			before.sources.push(source);
			return;
		}
		vars.set(name, {
			name,
			value,
			sources: [source],
			overridden: before
				? [
						...before.overridden,
						...before.sources.map((s) => ({ value: before.value, source: s })),
					]
				: [],
		});
	};
	const fromRegistry = (list: EnvVar[] | undefined, source: LaunchSource) => {
		for (const variable of list ?? []) {
			if (variable.os?.length && !variable.os.includes(os)) continue;
			const name = variable.name.trim();
			if (!isEnvName(name)) continue;
			set(
				name,
				variable.value.split(INSTALL_DIR).join(installDir),
				source,
				variable.append,
			);
		}
	};
	const fromText = (text: string | undefined, source: LaunchSource) => {
		for (const [name, value] of Object.entries(parseEnv(text)))
			set(name, value, source);
	};

	// An instance's steam replaces the app's field by field
	const steamAppId = instance.launch?.steam?.appId ?? app.launch?.steam?.appId;
	if (steamAppId) {
		set("SteamAppId", String(steamAppId), { kind: "steam" });
		set("SteamGameId", String(steamAppId), { kind: "steam" });
	}
	fromRegistry(app.launch?.env, { kind: "app" });
	fromRegistry(instance.launch?.env, { kind: "instance" });
	for (const preset of presets) {
		if (preset.kind === "registry")
			fromRegistry(preset.env, presetSource(preset));
		else fromText(preset.env, presetSource(preset));
	}
	for (const mod of mods)
		for (const part of mod.parts)
			fromRegistry(part.env, {
				kind: "mod",
				id: mod.id,
				name: mod.name,
				part: part.part,
			});
	fromText(user.appEnv, { kind: "app-user" });
	fromText(user.env, { kind: "instance-user" });

	return {
		args: [
			...base,
			...presetArgs,
			...modArgs,
			...tagged(linkArgs, { kind: "link" }),
		],
		env: [...vars.values()],
	};
};

/** The user's part of the inputs, as the library keeps it. */
const userLaunchInputs = (
	appSettings: AppSettings,
	entry:
		| Pick<
				LibraryEntry,
				"launchArgs" | "argsMode" | "env" | "launchPreset" | "launchPresets"
		  >
		| undefined,
): NonNullable<LaunchInputs["user"]> => ({
	appArgs: appSettings.launchArgs,
	appArgsMode: appSettings.argsMode,
	args: entry?.launchArgs,
	argsMode: entry?.argsMode,
	appEnv: appSettings.env,
	env: entry?.env,
	presetIds: pickedPresetIds(entry),
	userPresets: appSettings.userPresets,
});

/** The arguments the game gets, in order. */
const argv = (resolved: ResolvedLaunch): string[] =>
	resolved.args.map((arg) => arg.value);

/** The variables the game gets. */
const envRecord = (resolved: ResolvedLaunch): Record<string, string> =>
	Object.fromEntries(resolved.env.map((v) => [v.name, v.value]));

export type {
	ArgValue,
	LaunchInputs,
	LaunchSource,
	ModLaunch,
	ModLaunchPart,
	ResolvedArg,
	ResolvedLaunch,
	ResolvedVar,
};
export { argv, envRecord, resolveLaunchOptions, userLaunchInputs };
