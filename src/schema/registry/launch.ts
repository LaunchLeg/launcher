import { z } from "zod";
import {
	executableSchema,
	isSafeRelativePath,
	osListSchema,
	steamAppIdSchema,
	steamRuntimeSchema,
} from "./common.ts";

// How a game starts: its file, startup arguments, environment variables and
// Steam settings, and the startup presets the user picks. See ../registry.ts.

const envVarSchema = z
	.object({
		name: z.string().meta({ examples: ["LD_PRELOAD", "PATH"] }),
		value: z.string().meta({
			description: "{installDir} stands for the instance's directory",
			examples: ["{installDir}/bin"],
		}),
		append: z
			.string()
			.optional()
			.meta({
				description:
					'Without it the value replaces what an earlier entry set. With it, the value is added after that one, joined with this separator (":" for LD_PRELOAD or PATH on Linux, for instance).',
				examples: [":", ";"],
			}),
		os: osListSchema.optional().meta({
			description: "The variants it applies to. Every one when not set.",
		}),
	})
	.meta({
		id: "EnvVar",
		title: "Environment variable",
		description: "An environment variable for the launched game",
	});
type EnvVar = z.infer<typeof envVarSchema>;

const launchArgSchema = z
	.object({
		value: z.string().meta({
			description:
				"Several arguments in one string are fine; {installDir} stands for the instance's directory",
			examples: ["-nographics -batchmode"],
		}),
		os: osListSchema.optional().meta({
			description: "The variants it applies to. Every one when not set.",
		}),
	})
	.meta({
		id: "LaunchArg",
		title: "Startup arguments for some systems",
		description: "Startup arguments used only for the variants in os",
	});

/** Startup arguments as the launcher reads them: one shape for all. */
interface ArgValue {
	value: string;
	os?: string[];
}

// A string, or a list of strings and entries for some systems. Read as a
// list of entries, which parses again the same (registries are saved parsed).
const launchArgsSchema = z
	.union([z.string(), z.array(z.union([z.string(), launchArgSchema]))])
	.transform((value): ArgValue[] =>
		(typeof value === "string" ? [value] : value).map((arg) =>
			typeof arg === "string" ? { value: arg } : arg,
		),
	)
	.meta({
		id: "LaunchArgs",
		title: "Startup arguments",
		description:
			'A string for every system, or a list of strings and { "value", "os" } entries for some systems. Each one is split into arguments like a command line (quotes keep spaces in one), and {installDir} stands for the instance\'s directory.',
		examples: ["-steam", ["-nolog", { value: "-force-vulkan", os: "linux" }]],
	});

const steamSchema = z
	.object({
		appId: steamAppIdSchema,
		runtime: steamRuntimeSchema,
	})
	.meta({
		id: "Steam",
		title: "Steam",
		description:
			"How the game runs alongside Steam. In an instance, each field set replaces the app's.",
	});

const launchFields = {
	executable: executableSchema.optional().meta({
		description:
			"The file to start, by its path from the instance directory. A plain string is the Windows one; a map names one per system. Without it in the app and the instance the launcher looks for the game's executable in the installed files, and the user can pick another; the downloads then need their os set for any system other than Windows.",
	}),
	args: launchArgsSchema.optional(),
	env: z.array(envVarSchema).optional(),
};

/** Whether `file` is a launch file: a safe path, or `regex:` and a pattern. */
const isLaunchFile = (file: string): boolean =>
	file.startsWith("regex:")
		? file.length > "regex:".length
		: isSafeRelativePath(file);

const launchSchema = z
	.object({
		...launchFields,
		steam: steamSchema.optional(),
		file: z
			.string()
			.refine(isLaunchFile, {
				message: "A path in the instance directory, or regex: and a pattern",
			})
			.optional()
			.meta({
				description:
					'The file a tool opens to play the game, such as a ROM, instead of an executable: its path from the instance directory, or "regex:" and a pattern tested against the paths with "/" slashes (the first match, in order of path). The game then starts in a tool (see tool) and is not searched for an executable.',
				examples: ["game.nsp", "regex:^BASE/.*[.](nsp|xci)$"],
			}),
		tool: z
			.string()
			.optional()
			.meta({
				description:
					"The id of the tool that opens file, from any registry. Without it, the tools listing the game's platform; with several, the user picks.",
				examples: ["example.eden"],
			}),
	})
	.meta({
		id: "Launch",
		title: "Launch",
		description:
			"How the game starts. An instance's adds to the app's: its executable replaces the app's for the systems it names, its arguments and variables come after the app's, and its steam replaces the app's field by field.",
	});
type LaunchDetails = z.infer<typeof launchSchema>;

const modLaunchSchema = z.object(launchFields).meta({
	id: "ModLaunch",
	title: "Mod launch",
	description:
		"What a mod changes in how the game starts while it is on: an executable it brings (a game client, say) replaces the instance's, and its arguments and variables come after the presets'. A version's comes on top of its mod's: its executable first, its arguments and variables after the mod's.",
});
type ModLaunchDetails = z.infer<typeof modLaunchSchema>;

const presetSchema = z
	.object({
		id: z.string().meta({
			description:
				"Identifies the preset within the app; the user's choice is kept by it, so keep it once released",
			examples: ["windowed"],
		}),
		name: z.string().meta({
			description: "Shown in the preset list",
			examples: ["Windowed"],
		}),
		description: z
			.string()
			.optional()
			.meta({
				description: "Shown under its name, to say what it is for",
				examples: ["Starts in a 1280×720 window instead of full screen"],
			}),
		executable: executableSchema.optional().meta({
			description:
				"The file it starts instead of the instance's or the app's, such as another build of the program; a used mod's still replaces it. With several picked, the first in the list that names one counts. The files have to be there whichever preset is picked. Not for a game a tool opens.",
			examples: ["other-build.exe"],
		}),
		args: launchArgsSchema.optional().meta({
			description: "The startup arguments it adds",
			examples: ["-window-mode windowed -screen-width 1280 -screen-height 720"],
		}),
		env: z.array(envVarSchema).optional().meta({
			description:
				"Environment variables it sets, after the app's and the instance's and before the mods' and the user's own",
		}),
		group: z
			.string()
			.optional()
			.meta({
				description:
					"The id of one of the app's presetGroups it is listed under. In an exclusive group, picking it unpicks the others.",
				examples: ["display"],
			}),
		default: z.boolean().optional().meta({
			description:
				"Picked on every instance until the user changes the instance's presets",
		}),
		os: osListSchema.optional().meta({
			description: "The variants it is offered for. Every one when not set.",
		}),
	})
	.refine(
		(preset) =>
			preset.args !== undefined ||
			!!preset.env?.length ||
			!!Object.keys(preset.executable ?? {}).length,
		{ message: "A preset needs args, env or an executable" },
	)
	.meta({
		id: "Preset",
		title: "Startup preset",
		description:
			"A named set of startup arguments and environment variables, or another file to start, the user can pick for an instance; several can be picked. Its arguments come after the instance's startup arguments (the app's args, or what the user set) and before the mods' own.",
		anyOf: [
			{ required: ["args"] },
			{ required: ["env"] },
			{ required: ["executable"] },
		],
	});
type PresetDetails = z.infer<typeof presetSchema>;

export type {
	ArgValue,
	EnvVar,
	LaunchDetails,
	ModLaunchDetails,
	PresetDetails,
};
export {
	envVarSchema,
	isLaunchFile,
	launchArgsSchema,
	launchSchema,
	modLaunchSchema,
	presetSchema,
};
