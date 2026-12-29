import { z } from "zod";
import {
	instanceListSchema,
	isSafeRelativePath,
	osListSchema,
	relativePathSchema,
} from "./common.ts";

/* Patches: what the launcher does to an instance's files once they arrive */

const replacementSchema = z
	.object({
		from: z
			.string()
			.min(1)
			.meta({
				description:
					"The text to find. Taken literally, or as a Rust regular expression with regex.",
				examples: ["api.example.com", "^https://api\\.example\\.com/"],
			}),
		to: z.string().meta({
			description:
				"What it becomes, as written: $1 and the like are not expanded",
			examples: ["api.my-server.net"],
		}),
		regex: z.boolean().optional().meta({
			description:
				"from is a Rust regular expression. Not anchored: ^ and $ match the start and end of each string in the file.",
		}),
	})
	.meta({
		id: "Replacement",
		title: "Replacement",
		description:
			"Replaces text in every string of the file. Every match in a string is replaced.",
	});
type Replacement = z.infer<typeof replacementSchema>;

const taskOs = osListSchema.optional().meta({
	description:
		"The variants it runs for, like a download's os. Every one when not set.",
});

// What every patch task starts with: the type that marks a patch, and the
// variants it runs for
const patchBase = { type: z.literal("patch"), os: taskOs };

const fileField = relativePathSchema.meta({
	description: "The file to patch, by its path from the instance directory",
});
const optionalField = z.boolean().optional().meta({
	description:
		"Skip the task when the file isn't there. Without it, a missing file fails the patch.",
});

const binaryTaskSchema = z
	.object({
		...patchBase,
		kind: z.enum(["metadata", "assembly"]).meta({
			description:
				"What the file is. metadata: a Unity IL2CPP game's global-metadata.dat (in <Game>_Data/il2cpp_data/Metadata/), whose string literals are patched. assembly: a .NET assembly, such as a Unity Mono game's Assembly-CSharp.dll, whose string literals and const string fields are patched.",
		}),
		file: fileField,
		replace: z.array(replacementSchema).min(1).meta({
			description:
				"Applied in order to every string in the file, each to the result of the one before",
		}),
		optional: optionalField,
	})
	.meta({
		id: "BinaryPatch",
		title: "Game file patch",
		description: "Replaces text in the strings of a compiled game file",
		examples: [
			{
				type: "patch",
				kind: "metadata",
				file: "Game_Data/il2cpp_data/Metadata/global-metadata.dat",
				replace: [{ from: "api.example.com", to: "api.my-server.net" }],
			},
		],
	});

const textTaskSchema = z
	.object({
		...patchBase,
		kind: z.literal("text"),
		file: fileField,
		replace: z.array(replacementSchema).min(1).meta({
			description:
				"Applied in order over the whole file, each to the result of the one before. In a regex, ^ and $ match at the start and end of every line.",
		}),
		optional: optionalField,
	})
	.meta({
		id: "TextPatch",
		title: "Text file patch",
		description:
			"Replaces text in a plain text file (UTF-8), such as an .ini or .cfg file",
		examples: [
			{
				type: "patch",
				kind: "text",
				file: "Game_Data/settings.ini",
				replace: [
					{ from: "^Host=.*$", to: "Host=api.my-server.net", regex: true },
				],
			},
		],
	});

const valuePathSchema = z
	.array(z.union([z.string(), z.int().min(0)]))
	.min(1)
	.meta({
		id: "ValuePath",
		title: "Value path",
		description:
			"Where a value is: the keys leading to it, and a number for a position in a list (0 is the first)",
		examples: [
			["server", "port"],
			["mods", 0],
		],
	});

type JsonValue =
	| string
	| number
	| boolean
	| null
	| JsonValue[]
	| { [key: string]: JsonValue };
const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() => jsonChoicesSchema);
const jsonChoicesSchema = z
	.union([
		z.string(),
		z.number(),
		z.boolean(),
		z.null(),
		z.array(jsonValueSchema),
		z.record(z.string(), jsonValueSchema),
	])
	.meta({ id: "JsonValue", title: "JSON value" });

const setEditSchema = z
	.object({
		path: valuePathSchema,
		value: jsonValueSchema.meta({
			description:
				"The value to put there: a string, number, true or false, null, a list or an object. In a KeyValues file, numbers are written as text, true and false as 1 and 0, and null and lists can't be used.",
			examples: [7777, "eu", { level: "info" }],
		}),
	})
	.meta({
		id: "SetEdit",
		title: "Set",
		description:
			"Puts a value at a path. Keys missing on the way are added, with the objects they need. A list can grow by one item: the position right after its last.",
	});

const CONFIG_KINDS = ["json", "yaml", "keyvalues", "ini"] as const;

/** A config task changes something: it sets, removes or replaces. */
const hasConfigEdits = (task: {
	set?: unknown[];
	remove?: unknown[];
	replace?: unknown[];
}) => !!(task.set?.length || task.remove?.length || task.replace?.length);

const configTaskSchema = z
	.object({
		...patchBase,
		kind: z.enum(CONFIG_KINDS).meta({
			description:
				"The file's format. json: JSON, comments allowed. yaml: a YAML file (.yaml or .yml) with a single document; files with anchors (&), aliases (*), tags (!) or merge keys (<<) can't be edited. keyvalues: Valve's KeyValues, such as a .vdf or .acf file; keys match whatever their case, and with a key written twice the first counts. ini: an INI file (.ini, .cfg and the like); a path is [key] for a key before any section, or [section, key], sections and keys match whatever their case, values are written as text and comments (; and #) stay.",
		}),
		file: fileField,
		set: z.array(setEditSchema).optional().meta({
			description: "Values to put in place, in order",
		}),
		remove: z.array(valuePathSchema).optional().meta({
			description:
				"Keys or list items to remove, in order. One that isn't there is skipped.",
		}),
		replace: z.array(replacementSchema).optional().meta({
			description:
				"Applied in order to every string value in the file (not to keys), each to the result of the one before",
		}),
		optional: optionalField,
		create: z.boolean().optional().meta({
			description:
				"Create the file, and the folders on the way, when it isn't there, then make the changes in it. A JSON file starts as {}, the others empty.",
		}),
	})
	.refine(hasConfigEdits, {
		message: "A config patch needs set, remove or replace",
	})
	.meta({
		id: "ConfigPatch",
		title: "Config file patch",
		description:
			"Edits a JSON, YAML, KeyValues or INI file. Only the values that change are rewritten: comments, key order and formatting stay. Runs in this order: replace, then set, then remove. The file is read again after each change and has to hold what was asked; otherwise it is left as it was and the patch fails.",
		examples: [
			{
				type: "patch",
				kind: "json",
				file: "config/server.json",
				set: [{ path: ["server", "host"], value: "api.my-server.net" }],
				remove: [["telemetry"]],
			},
			{
				type: "patch",
				kind: "ini",
				file: "BepInEx/config/BepInEx.cfg",
				set: [{ path: ["Logging.Console", "Enabled"], value: true }],
			},
		],
		// For editors: at least one of them
		anyOf: [
			{ required: ["set"] },
			{ required: ["remove"] },
			{ required: ["replace"] },
		],
	});

// Element names from the root one on, a number after a name to pick one of
// several, "@name" at the end for an attribute (see patches/config/xml.rs)
const isXmlPath = (path: (string | number)[]) =>
	path.every((step, index) => {
		const before = path[index - 1];
		if (typeof step === "number")
			return typeof before === "string" && !before.startsWith("@");
		return !step.startsWith("@") || (index > 0 && index === path.length - 1);
	});
const xmlPathSchema = z
	.array(z.union([z.string().min(1), z.int().min(0)]))
	.min(1)
	.refine(isXmlPath, {
		message:
			"An XML path is element names, each with a number after it at most, and an @attribute at the end",
	})
	.meta({
		id: "XmlPath",
		title: "XML path",
		description:
			"Where an element or attribute is: the names of the elements from the root one on. A number after a name picks one of several with that name (0 is the first, which also counts without a number). @name at the end is an attribute.",
		examples: [
			["content", "fullscreen"],
			["content", "Graphic", "@api"],
			["content", "GamePaths", "Entry", 1],
		],
	});

type XmlValue = string | number | boolean | { [key: string]: XmlValue };
const xmlScalarSchema = z.union([z.string(), z.number(), z.boolean()]);
const xmlValueSchema: z.ZodType<XmlValue> = z.lazy(() => xmlChoicesSchema);
const xmlChoicesSchema = z
	.union([xmlScalarSchema, z.record(z.string(), xmlValueSchema)])
	.meta({
		id: "XmlValue",
		title: "XML element",
		description:
			'What an element holds: its text, or an object with "@name" for an attribute, "#text" for its text and any other key for an element in it',
	});

const xmlTaskSchema = z
	.object({
		...patchBase,
		kind: z.literal("xml"),
		file: fileField,
		set: z
			.array(
				z
					.object({
						path: xmlPathSchema,
						value: xmlScalarSchema.meta({
							description:
								"The text to put there. Numbers, true and false are written as text.",
						}),
					})
					.meta({
						id: "XmlSetEdit",
						title: "Set in XML",
						description:
							"Puts a text in an element or attribute. Elements missing on the way are added. An element with others in it can't be set.",
					}),
			)
			.optional()
			.meta({ description: "Texts to put in place, in order" }),
		add: z
			.array(
				z
					.object({
						path: xmlPathSchema
							.refine(
								(path) =>
									path.length > 1 &&
									typeof path.at(-1) === "string" &&
									!String(path.at(-1)).startsWith("@"),
								{ message: "add needs the path of an element in another one" },
							)
							.meta({
								description:
									"The new element's path, its own name last. No number or attribute at the end.",
							}),
						value: xmlValueSchema,
					})
					.meta({
						id: "XmlAddEdit",
						title: "Add to XML",
						description:
							"Adds an element after the others of its name, unless one of them has all of value already",
					}),
			)
			.optional()
			.meta({
				description:
					"Elements to add to a list, in order, each only once: for lists the player's own entries are in",
			}),
		remove: z.array(xmlPathSchema).optional().meta({
			description:
				"Elements or attributes to remove, in order. One that isn't there is skipped.",
		}),
		replace: z.array(replacementSchema).optional().meta({
			description:
				"Applied in order to every text and attribute value in the file, each to the result of the one before",
		}),
		optional: optionalField,
		create: z.boolean().optional().meta({
			description:
				"Create the file, and the folders on the way, when it isn't there, then make the changes in it",
		}),
	})
	.refine((task) => hasConfigEdits(task) || !!task.add?.length, {
		message: "An XML patch needs set, add, remove or replace",
	})
	.meta({
		id: "XmlPatch",
		title: "XML file patch",
		description:
			"Edits an XML file. Only what changes is rewritten: comments, order and formatting stay. Runs in this order: replace, set, add, then remove. The file is read again after each change and has to hold what was asked; otherwise it is left as it was and the patch fails.",
		examples: [
			{
				type: "patch",
				kind: "xml",
				file: "portable/settings.xml",
				create: true,
				set: [{ path: ["content", "check_update"], value: false }],
				add: [{ path: ["content", "GamePaths", "Entry"], value: "{gamesDir}" }],
			},
		],
		// For editors: at least one of them
		anyOf: [
			{ required: ["set"] },
			{ required: ["add"] },
			{ required: ["remove"] },
			{ required: ["replace"] },
		],
	});

const sha256Schema = z
	.string()
	.regex(/^(sha256:)?[0-9a-fA-F]{64}$/)
	.meta({ examples: [`sha256:${"0".repeat(64)}`] });

const deltaTaskSchema = z
	.object({
		...patchBase,
		kind: z.literal("delta"),
		file: relativePathSchema.meta({
			description:
				"The file to turn into another version of it, by its path from the instance directory",
		}),
		diff: relativePathSchema.meta({
			description:
				"The patch file, in bsdiff's format (it starts with BSDIFF40), by its path from the instance directory: one a download before this task brought",
			examples: ["patches/game.bsdiff"],
		}),
		source: sha256Schema.optional().meta({
			description:
				"SHA-256 hash of the file the patch was made for. Another file fails the patch and stays as it is. Strongly advised: without it, a patch applied to another version of the file breaks it.",
		}),
		result: sha256Schema.optional().meta({
			description:
				"SHA-256 hash of the patched file. A file that has it already is left alone, and a patch that makes anything else fails.",
		}),
		optional: optionalField,
	})
	.meta({
		id: "DeltaPatch",
		title: "Binary difference",
		description:
			"Turns a game file into another version of it with a bsdiff patch, which is far smaller than the file",
		examples: [
			{
				type: "patch",
				kind: "delta",
				file: "Game_Data/Managed/Assembly-CSharp.dll",
				diff: "patches/assembly.bsdiff",
				source: `sha256:${"0".repeat(64)}`,
				result: `sha256:${"1".repeat(64)}`,
			},
		],
	});
type DeltaTask = z.infer<typeof deltaTaskSchema>;

const transferFields = {
	from: z
		.string()
		.min(1)
		.meta({
			description:
				'What to take, as in a remove list: a file by its path from the instance directory, a folder with everything in it (the path ends in "/"), or "regex:" and a pattern tested against each file\'s path with "/" slashes. Upper and lower case are the same, but in a pattern.',
			examples: ["mods/loader.dll", "extras/", "regex:^logs/.*[.]log$"],
		}),
	to: relativePathSchema.meta({
		description:
			'Where it goes: a folder when it ends in "/", else the new path of a single file. A folder\'s files keep their places inside it, and those of a pattern their whole path, unless flatten is set.',
		examples: ["BepInEx/plugins/", "winhttp.dll"],
	}),
	flatten: z.boolean().optional().meta({
		description:
			"true puts the files of a folder or a pattern right into to, without the folders they are in. Two files of one name fail the patch.",
	}),
	overwrite: z.boolean().optional().meta({
		description:
			"false leaves a file that is already there, and the one that would replace it, as they are. A file the player keeps (keep) is never replaced.",
	}),
	optional: z.boolean().optional().meta({
		description:
			"Skip the step when the file or folder isn't there. Without it, one that is missing fails the patch, unless it was moved already. A pattern may match nothing.",
	}),
};

const fileStepSchema = z
	.discriminatedUnion("op", [
		z.object({ op: z.literal("copy"), ...transferFields }).meta({
			title: "Copy",
		}),
		z.object({ op: z.literal("move"), ...transferFields }).meta({
			title: "Move or rename",
		}),
		z
			.object({
				op: z.literal("delete"),
				files: z
					.array(z.string().min(1))
					.min(1)
					.meta({
						description:
							'The files to delete, as in a remove list: paths from the instance directory, folders (ending in "/") or "regex:" patterns. One that isn\'t there is skipped, and so is one the player keeps.',
						examples: [["intro.mp4", "Movies/", "regex:[.]log$"]],
					}),
			})
			.meta({ title: "Delete" }),
		z
			.object({
				op: z.literal("folder"),
				path: relativePathSchema.meta({
					description: "The folder to create, with those on the way",
					examples: ["saves"],
				}),
			})
			.meta({ title: "Create a folder" }),
	])
	.meta({
		id: "FileStep",
		title: "File step",
		description:
			"One file operation: copy, move or delete files, or create a folder",
	});
type FileStep = z.infer<typeof fileStepSchema>;

const filesTaskSchema = z
	.object({
		...patchBase,
		kind: z.literal("files"),
		steps: z.array(fileStepSchema).min(1).meta({
			description: "What to do, in order",
		}),
	})
	.meta({
		id: "FilesPatch",
		title: "File operations",
		description:
			"Copies, moves and deletes files of the instance and creates folders in it. Links are left alone, and so are the files the player keeps (keep).",
		examples: [
			{
				type: "patch",
				kind: "files",
				steps: [
					{ op: "move", from: "loader/", to: "BepInEx/plugins/" },
					{ op: "delete", files: ["intro.mp4"] },
				],
			},
		],
	});

const SHELLS = ["cmd", "powershell", "sh", "bash"] as const;

const scriptTaskSchema = z
	.object({
		...patchBase,
		kind: z.literal("script"),
		shell: z.enum(SHELLS).meta({
			description:
				"What runs the script. cmd (a .bat script) and powershell run only on Windows, sh and bash only on Linux; elsewhere the script is skipped, so give one for each system it should run on. That is the system the launcher runs on, not the variant: Linux playing the Windows variant through Proton runs the sh and bash ones.",
		}),
		run: z
			.string()
			.min(1)
			.optional()
			.meta({
				description:
					"The script itself (a .bat script for cmd). Give either this or file.",
				examples: ["@echo off\r\necho Setting up\r\nmkdir saves"],
			}),
		file: relativePathSchema.optional().meta({
			description:
				"A script file in the instance directory, such as one this download or an earlier one brought, by its path from the instance directory. A cmd script must end in .bat or .cmd, a powershell one in .ps1. Give either this or run.",
			examples: ["tools/setup.bat"],
		}),
		args: z
			.array(z.string())
			.optional()
			.meta({
				description: "Arguments passed to the script",
				examples: [["--quiet"]],
			}),
	})
	.refine(
		(script) => (script.run === undefined) !== (script.file === undefined),
		{
			message: "A script needs either run or file",
		},
	)
	.meta({
		id: "ScriptPatch",
		title: "Script",
		description:
			"Runs a script on the user's computer, in the instance directory (its path is also in the LAUNCHER_INSTANCE_DIR environment variable). It runs with the user's rights, so the launcher shows it and asks before it first runs, and again whenever it changes; the user sees its output while it runs and can stop it. A script that exits with a code other than 0 fails the patch.",
		// For editors: run or file, not both
		oneOf: [{ required: ["run"] }, { required: ["file"] }],
	});
type ScriptTask = z.infer<typeof scriptTaskSchema>;

// A folder below the instance directory, never the directory itself: it can
// be deleted
const isSubfolder = (path: string) =>
	isSafeRelativePath(path) &&
	!path.includes(":") &&
	path.split(/[\\/]/).some((part) => !/^[. ]*$/.test(part));

const programTaskSchema = z
	.object({
		...patchBase,
		kind: z.literal("program"),
		file: z
			.string()
			.refine(isSafeRelativePath, {
				message: "Path must be relative to the instance directory",
			})
			.regex(/[.]([eE][xX][eE]|[bB][aA][tT]|[cC][mM][dD])$/, {
				message: "A program must end in .exe, .bat or .cmd",
			})
			.optional()
			.meta({
				description:
					"The .exe, .bat or .cmd file to run, by its path from the instance directory. When not set, the launcher looks for one in the instance directory and the user picks or confirms what it found: for downloads that name their installer differently each time.",
				examples: ["setup.exe"],
			}),
		folder: z
			.string()
			.refine(isSubfolder, {
				message: "Must be a folder inside the instance directory",
			})
			.optional()
			.meta({
				description:
					"The folder in the instance directory that holds only the installer, such as the path of the download before this task. Without file, the launcher looks for the program only there, not in the whole instance directory. Pick a name the game doesn't use, so neither overwrites the other's files.",
				examples: ["_launcher-setup/"],
			}),
		cleanup: z.boolean().optional().meta({
			description:
				"Delete the folder with everything in it once the program finished without an error. Files the player keeps (keep) stay. Needs folder.",
		}),
		args: z
			.array(z.string())
			.optional()
			.meta({
				description:
					"Arguments passed to the program. {installDir} in one becomes the instance directory's full path.",
				examples: [["/DIR={installDir}"]],
			}),
		optional: z.boolean().optional().meta({
			description:
				"Skip the task when there is no such file, or none is found. Without it, that fails the patch.",
		}),
	})
	.refine((task) => !task.cleanup || task.folder !== undefined, {
		message: "cleanup needs folder",
	})
	.meta({
		id: "ProgramPatch",
		title: "Program",
		description:
			"Runs a program or batch file of the instance in a window of its own, such as an installer, and waits for it to close. It runs with the user's rights, or an administrator's when it asks Windows for them, so the launcher asks before every run. Only on Windows; elsewhere the task is skipped. An exit code other than 0 fails the patch, except 3010 and 1641, with which installers ask for a restart.",
		examples: [
			{
				type: "patch",
				kind: "program",
				file: "setup.exe",
				args: ["/DIR={installDir}"],
			},
			{
				type: "patch",
				kind: "program",
				folder: "_launcher-setup/",
				cleanup: true,
			},
		],
		dependentRequired: { cleanup: ["folder"] },
	});
type ProgramTask = z.infer<typeof programTaskSchema>;

const PATCH_KINDS = new Set([
	"metadata",
	"assembly",
	"text",
	...CONFIG_KINDS,
	"xml",
	"delta",
	"files",
	"script",
	"program",
]);

/** Whether a task is a patch of a kind this launcher knows. */
const isKnownKind = (task: { type: string; kind?: unknown }) =>
	task.type === "patch" &&
	typeof task.kind === "string" &&
	PATCH_KINDS.has(task.kind);

// A task this launcher doesn't know (a type or kind added in a later
// version). It fails the patch it belongs to, asking for an update, rather
// than the whole registry.
const unknownTaskSchema = z
	.looseObject({ type: z.string(), kind: z.string().optional() })
	.refine((task) => !isKnownKind(task))
	.meta({ internal: true });

const knownTaskSchema = z.discriminatedUnion("kind", [
	binaryTaskSchema,
	textTaskSchema,
	configTaskSchema,
	xmlTaskSchema,
	deltaTaskSchema,
	filesTaskSchema,
	scriptTaskSchema,
	programTaskSchema,
]);
type KnownTask = z.infer<typeof knownTaskSchema>;
type ConfigTask = z.infer<typeof configTaskSchema>;
type XmlTask = z.infer<typeof xmlTaskSchema>;

const patchTaskSchema = z.union([knownTaskSchema, unknownTaskSchema]).meta({
	id: "PatchTask",
	title: "Patch task",
	description:
		'One step of a patch, marked "type": "patch", with its kind: replacing text in game files ("kind": "metadata" or "assembly"), editing a text, JSON, YAML, KeyValues, INI or XML file ("kind": "text", "json", "yaml", "keyvalues", "ini" or "xml"), applying a binary difference ("kind": "delta"), copying, moving and deleting files ("kind": "files"), running a script ("kind": "script") or running a program such as an installer ("kind": "program")',
});
type PatchTask = z.infer<typeof patchTaskSchema>;

/** Whether this launcher knows how to run a task. */
const isKnownTask = (task: PatchTask): task is KnownTask => isKnownKind(task);

/**
 * The tasks that run for a variant: those without os, and those for it. A
 * task this launcher doesn't know is read the same way.
 */
const tasksFor = <T extends PatchTask>(tasks: T[], os: string): T[] =>
	tasks.filter((task) => {
		const list: unknown = task.os;
		return !Array.isArray(list) || !list.length || list.includes(os);
	});

const patchSchema = z
	.object({
		id: z.string().meta({
			description:
				"Unique within the app; instances list it in their patches to use it",
		}),
		name: z
			.string()
			.optional()
			.meta({
				description: "Shown while the patch runs",
				examples: ["Server list"],
			}),
		description: z.string().optional(),
		when: z.enum(["install", "launch"]).default("install").meta({
			description:
				"When the patch runs. install: after the instance's own files are downloaded (installing, verifying, and updating them). launch: before every launch, once the instance and its mods are up to date.",
		}),
		instances: instanceListSchema.meta({
			description:
				"The versions of the instances that use it. Every instance when not set.",
		}),
		os: osListSchema.optional().meta({
			description:
				"The variants it applies to, like a download's os. Every one when not set.",
		}),
		tasks: z.array(patchTaskSchema).min(1).meta({
			description:
				"What the patch does, in order. A task that fails stops the patch, and the install or launch with it. Tasks for other variants are skipped.",
		}),
	})
	.meta({
		id: "Patch",
		title: "Patch",
		description:
			"Changes the launcher makes to an instance's files, defined per app: text, values and bytes changed in game files, files moved or deleted, and scripts and programs run",
	});
type PatchDetails = z.infer<typeof patchSchema>;

export type {
	ConfigTask,
	DeltaTask,
	FileStep,
	JsonValue,
	KnownTask,
	PatchDetails,
	PatchTask,
	ProgramTask,
	Replacement,
	ScriptTask,
	XmlTask,
};
export {
	CONFIG_KINDS,
	isKnownKind,
	isKnownTask,
	jsonValueSchema,
	knownTaskSchema,
	patchSchema,
	patchTaskSchema,
	tasksFor,
	valuePathSchema,
};
