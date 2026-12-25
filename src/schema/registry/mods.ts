import { z } from "zod";
import {
	instanceListSchema,
	osListSchema,
	relativePathSchema,
} from "./common.ts";
import { envVarSchema, modLaunchSchema } from "./launch.ts";
import {
	CONFIG_KINDS,
	jsonValueSchema,
	patchTaskSchema,
	valuePathSchema,
} from "./patches.ts";
import { tasksSchema } from "./tasks.ts";

// Optional modifications, defined per app. See ../registry.ts.

const removeSchema = z
	.array(z.string())
	.optional()
	.meta({
		description:
			'Files removed from the instance directory when the user turns the mod off. Entries are like a Steam download\'s files: a path from the instance directory matched whole (any case, either slash), or "regex:" and a pattern tested against the path with "/" slashes. A path that ends with a slash is a folder, removed with everything in it. Only files inside the instance directory can match. Nothing is removed when not set.',
		examples: [["BepInEx/", "winhttp.dll"]],
	});

// Files that are the player's once they are there
const keepSchema = z
	.array(z.string())
	.optional()
	.meta({
		description:
			"Files that belong to the player once they are in the instance directory, such as a config file they edit or their saves, listed like remove. One that is not there yet comes with the download that brings it; one that is stays as it is when the files are updated or verified, and when a mod is turned off or changes version. Patch tasks of the mods and the instance change one only when it just came. Uninstalling the game removes them too.",
		examples: [["BepInEx/config/", "regex:^saves/"]],
	});

/* Settings: values the user picks per mod, and where each one goes */

const targetFields = {
	if: z
		.array(z.union([z.string(), z.number(), z.boolean()]))
		.optional()
		.meta({
			description:
				"Used only while the setting has one of these values. Always when not set.",
			examples: [[true]],
		}),
	map: z
		.record(z.string(), jsonValueSchema)
		.optional()
		.meta({
			description:
				'What each value of the setting (as text: "true", "eu", "60") becomes here. A value it maps to null skips the target; a value it doesn\'t list is used as it is.',
			examples: [{ true: "1", false: "0" }],
		}),
};

const VALUE = "{value} stands for the setting's value";

const envTargetSchema = z
	.object({
		type: z.literal("env"),
		name: z.string().meta({ examples: ["FPS_CAP"] }),
		value: z
			.string()
			.optional()
			.meta({
				description: `What the variable is set to. ${VALUE}; the value itself when not set.`,
				examples: ["{value}"],
			}),
		append: envVarSchema.shape.append,
		...targetFields,
	})
	.meta({
		id: "EnvTarget",
		title: "Environment variable target",
		description: "Sets an environment variable for the launched game",
	});

const argsTargetSchema = z
	.object({
		type: z.literal("args"),
		value: z.string().meta({
			description: `The startup arguments it adds, after the mod's own. ${VALUE}, and stays one argument even with spaces in it.`,
			examples: ["-fps {value}"],
		}),
		...targetFields,
	})
	.meta({
		id: "ArgsTarget",
		title: "Startup arguments target",
		description: "Adds startup arguments",
	});

const configTargetSchema = z
	.object({
		type: z.literal("config"),
		file: relativePathSchema.meta({
			description:
				"The file, by its path from the instance directory. It is created when it isn't there.",
		}),
		format: z.enum(CONFIG_KINDS),
		path: valuePathSchema,
		value: jsonValueSchema.optional().meta({
			description: `What is written there. In text, ${VALUE}. The value itself when not set: true or false for a toggle, a number for a number.`,
		}),
		...targetFields,
	})
	.meta({
		id: "ConfigTarget",
		title: "Config file target",
		description:
			"Writes the value into a JSON, YAML, KeyValues or INI file in the instance directory, before every launch. Only a value the user picked is written: until then the file keeps its own.",
	});

const TARGET_TYPES = new Set(["env", "args", "config"]);

// A target type this launcher doesn't know: the mod is offered but can't be
// used until the launcher is updated
const unknownTargetSchema = z
	.looseObject({
		type: z.string().refine((type) => !TARGET_TYPES.has(type)),
	})
	.meta({ internal: true });

const settingTargetSchema = z
	.union([
		z.discriminatedUnion("type", [
			envTargetSchema,
			argsTargetSchema,
			configTargetSchema,
		]),
		unknownTargetSchema,
	])
	.meta({
		id: "SettingTarget",
		title: "Setting target",
		description:
			'Where a setting\'s value goes: an environment variable ("type": "env"), startup arguments ("args") or a config file ("config")',
	});

const settingFields = {
	id: z.string().meta({
		description:
			"Unique within the mod; the user's value is kept by it, so keep it once released",
	}),
	name: z.string(),
	description: z.string().optional(),
	os: osListSchema.optional().meta({
		description: "The variants it is offered for. Every one when not set.",
	}),
	group: z.string().optional().meta({
		description:
			"The id of one of the mod's settingGroups, to list the setting under. Listed first, under no heading, when not set.",
	}),
	targets: z.array(settingTargetSchema).min(1),
};

const toggleSettingSchema = z
	.object({
		type: z.literal("toggle"),
		...settingFields,
		default: z.boolean().default(false),
	})
	.meta({ id: "ToggleSetting", title: "Toggle setting" });

const selectSettingSchema = z
	.object({
		type: z.literal("select"),
		...settingFields,
		options: z
			.array(
				z.object({
					value: z.string(),
					name: z.string(),
					description: z.string().optional(),
				}),
			)
			.min(1),
		default: z.string().optional().meta({
			description: "The value of one of the options. The first when not set.",
		}),
	})
	.meta({ id: "SelectSetting", title: "Select setting" });

const textSettingSchema = z
	.object({
		type: z.literal("text"),
		...settingFields,
		default: z.string().default(""),
		pattern: z
			.string()
			.optional()
			.meta({
				description:
					"A JavaScript regular expression the whole value has to match",
				examples: ["^[A-Za-z0-9_]{3,16}$"],
			}),
		placeholder: z.string().optional(),
	})
	.meta({ id: "TextSetting", title: "Text setting" });

const numberSettingSchema = z
	.object({
		type: z.literal("number"),
		...settingFields,
		default: z.number(),
		min: z.number().optional(),
		max: z.number().optional(),
		step: z.number().positive().optional(),
		integer: z.boolean().optional(),
	})
	.meta({ id: "NumberSetting", title: "Number setting" });

const SETTING_TYPES = new Set(["toggle", "select", "text", "number"]);

const unknownSettingSchema = z
	.looseObject({
		type: z.string().refine((type) => !SETTING_TYPES.has(type)),
		id: z.string(),
		name: z.string(),
	})
	.meta({ internal: true });

const knownSettingSchema = z.discriminatedUnion("type", [
	toggleSettingSchema,
	selectSettingSchema,
	textSettingSchema,
	numberSettingSchema,
]);
type KnownSetting = z.infer<typeof knownSettingSchema>;

const modSettingSchema = z
	.union([knownSettingSchema, unknownSettingSchema])
	.meta({
		id: "ModSetting",
		title: "Mod setting",
		description:
			'A value the user picks for a mod: on or off ("type": "toggle"), one of a list ("select"), text ("text") or a number ("number"). Its targets say where the value goes.',
	});
type ModSetting = z.infer<typeof modSettingSchema>;
type SettingTarget = z.infer<typeof settingTargetSchema>;
type KnownTarget = z.infer<
	typeof envTargetSchema | typeof argsTargetSchema | typeof configTargetSchema
>;

// A heading a mod's settings are listed under
const settingGroupSchema = z
	.object({
		id: z.string().meta({
			description: "Named by the group of the settings in it",
			examples: ["video"],
		}),
		name: z.string().meta({ examples: ["Video"] }),
		description: z.string().optional(),
	})
	.meta({
		id: "SettingGroup",
		title: "Setting group",
		description: "A heading a mod's settings are listed under",
	});
type SettingGroup = z.infer<typeof settingGroupSchema>;

/** Whether this launcher knows how to use a setting. */
const isKnownSetting = (setting: ModSetting): setting is KnownSetting =>
	SETTING_TYPES.has(setting.type);

/** Whether this launcher knows how to use a target. */
const isKnownTarget = (target: SettingTarget): target is KnownTarget =>
	TARGET_TYPES.has(target.type);

/* Versions */

// Another mod a mod needs or rules out: its id, or the id with the versions
// that count. Read as the second, which parses again the same.
const modRefSchema = z
	.union([
		z.string(),
		z.object({
			mod: z.string().meta({ description: "The other mod's id" }),
			versions: z.array(z.string()).min(1).optional().meta({
				description:
					"The ids of the other mod's versions that count. Every version when not set.",
			}),
		}),
	])
	.transform((ref): ModRef => (typeof ref === "string" ? { mod: ref } : ref))
	.meta({
		id: "ModRef",
		title: "Mod reference",
		description:
			'Another mod of the app, by id ("bepinex"), or with the versions of it that count ({ "mod": "update", "versions": ["1.2.0"] })',
	});

/** Another mod, as requires and conflicts name it. */
interface ModRef {
	mod: string;
	versions?: string[];
}

const modVersionSchema = z
	.object({
		id: z.string().meta({
			description:
				"Unique within the mod; the user's pick is kept by it, so keep it once released",
			examples: ["5.4"],
		}),
		name: z.string().meta({ examples: ["5.4 (stable)"] }),
		description: z.string().optional(),
		default: z.boolean().optional().meta({
			description:
				"Picked until the user picks another. The first one offered when none is.",
		}),
		os: osListSchema.optional().meta({
			description: "The variants it is offered for. Every one when not set.",
		}),
		launch: modLaunchSchema.optional(),
		tasks: tasksSchema.optional().meta({
			description:
				"Its own files and tasks, before the mod's: the mod's tasks find its files in place. Its choices are one with the mod's choices of the same id.",
		}),
		remove: removeSchema.meta({
			description:
				"Replaces the mod's remove while this version is installed. See the mod's remove.",
		}),
		cleanup: z.array(patchTaskSchema).optional().meta({
			description:
				"Run in order once this version's files are removed: when the user picks another version, and before the mod's cleanup when the mod is turned off",
		}),
	})
	.meta({
		id: "ModVersion",
		title: "Mod version",
		description:
			"One of the versions of a mod the user picks between. It adds its files, tasks and launch to the mod's own.",
	});
type ModVersion = z.infer<typeof modVersionSchema>;

// What a mod is, in the order the mods settings list them. Only how it is
// shown depends on it.
const MOD_KINDS = ["update", "dlc", "mod"] as const;
type ModKind = (typeof MOD_KINDS)[number];

const modSchema = z
	.object({
		id: z.string().meta({
			description:
				"Unique within the app; the user's choices are kept by it, so keep it once released",
		}),
		name: z.string(),
		description: z.string().optional(),
		type: z
			.union([z.enum(MOD_KINDS), z.string()])
			.optional()
			.meta({
				description:
					'What it is. mod: a change to the game (the default). update: the game\'s own update, usually one mod with a version per update. dlc: downloadable content. Updates and DLC are listed apart from the mods, and can be picked in the install dialog. Only how it is shown depends on it; another value counts as "mod".',
			}),
		group: z
			.string()
			.optional()
			.meta({
				description:
					"The id of one of the app's modGroups, to list the mod under. In an exclusive group only one mod can be on at a time; turning one on turns the others off.",
				examples: ["client"],
			}),
		default: z.boolean().optional().meta({
			description:
				"Enabled on every instance that offers it, until the user turns it off",
		}),
		when: z.enum(["install", "launch"]).default("install").meta({
			description:
				"When the mod's files are downloaded. install: once, after the instance is installed or verified. launch: every time, right before the instance is launched.",
		}),
		instances: instanceListSchema.meta({
			description:
				"The versions of the instances that offer it. Every instance when not set.",
		}),
		requires: z
			.array(modRefSchema)
			.optional()
			.meta({
				description:
					"Other mods of the app this one needs, at any version or at one of the versions listed. Turning it on turns them on too, at a version it accepts (the default when it is listed, else the first one offered), and turning one of them off, or to a version it doesn't accept, turns it off. It is only used while all of them are on at such a version, and is not offered where one of them isn't (not for the instance, no files or no such version for its system). Make the mods a default mod needs default too, at a version it accepts.",
				examples: [["bepinex", { mod: "update", versions: ["1.2.0"] }]],
			}),
		conflicts: z
			.array(modRefSchema)
			.optional()
			.meta({
				description:
					"Other mods of the app that can't be on together with this one, either way round: while one of them is on (at one of the versions listed, when there are some), this one can't be turned on, and the other way round. Ids the app doesn't have are ignored.",
				examples: [["melonloader", { mod: "old-loader", versions: ["1.0"] }]],
			}),
		launch: modLaunchSchema.optional(),
		tasks: tasksSchema.default([]).meta({
			description:
				"What every version of the mod gets, after the version's own tasks: files to download, patch tasks, and choices between them, such as where to download from. The patch tasks run when it is turned on, installed or verified, and after its files update; a launch mod runs them before every launch. A script is shown and asked about before it first runs, a program before every run.",
		}),
		versions: z.array(modVersionSchema).optional().meta({
			description:
				"Versions the user picks between, each with its own files. Switching removes the old one's files (its remove, else the mod's) and downloads the new one's.",
		}),
		settingGroups: z.array(settingGroupSchema).optional().meta({
			description:
				"Headings the mod's settings are listed under, in this order, after the settings without a group",
		}),
		settings: z.array(modSettingSchema).optional().meta({
			description: "Values the user picks for the mod, and where they go",
		}),
		keep: keepSchema.meta({
			description:
				"Files of the mod that belong to the player once they are there, kept for the whole instance: see the app's keep. remove leaves them where they are.",
		}),
		remove: removeSchema,
		cleanup: z.array(patchTaskSchema).optional().meta({
			description:
				"Run in order when the user turns the mod off, after its files are removed (and after its version's cleanup): to undo what its tasks or settings changed in files that stay",
		}),
	})
	.meta({
		id: "Mod",
		title: "Mod",
		description: "An optional modification, defined per app",
	});
type ModDetails = z.infer<typeof modSchema>;

export type {
	KnownSetting,
	KnownTarget,
	ModDetails,
	ModRef,
	ModSetting,
	ModVersion,
	SettingGroup,
	SettingTarget,
};

/** What a mod is; one without a type, or with one the launcher doesn't know, is a mod. */
const modKind = (mod: { type?: string }): ModKind =>
	MOD_KINDS.find((kind) => kind === mod.type) ?? "mod";

export type { ModKind };
export {
	isKnownSetting,
	isKnownTarget,
	keepSchema,
	MOD_KINDS,
	modKind,
	modSchema,
};
