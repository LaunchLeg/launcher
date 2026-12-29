import { z } from "zod";

// Systems, Steam Linux Runtime kinds and safe relative paths: the pieces the rest of the format is built from. See ../registry.ts.

// Systems a registry can provide files and an executable for: those the
// launcher is built for. Registries may name others, like macos, which are read
// and offered to nobody.
const OS_VALUES = ["windows", "linux"] as const;
type Os = (typeof OS_VALUES)[number];

// Steam Linux Runtime generations a native Linux game can ask to run in
const STEAM_RUNTIMES = [
	"none",
	"scout",
	"soldier",
	"sniper",
	"steamrt4",
] as const;
type SteamRuntime = (typeof STEAM_RUNTIMES)[number];

// A name this launcher does not know is ignored (no runtime) rather than
// failing the registry
const steamRuntimeSchema = z
	.enum(STEAM_RUNTIMES)
	.optional()
	.catch(undefined)
	.meta({
		id: "SteamRuntime",
		title: "Steam Linux Runtime",
		description:
			"The Steam Linux Runtime the native Linux variant runs in: scout (1.0, which most older native games such as CS:GO are built for), soldier (2.0), sniper (3.0) or steamrt4 (4.0). none, or not set, runs it directly. The Windows variant gets its runtime from Proton. The user can change it per instance.",
		examples: ["scout"],
	});

// The Steam app a game runs as. A game that has one talks to the running
// Steam client, as when Steam starts it.
const steamAppIdSchema = z
	.number()
	.int()
	.positive()
	.optional()
	.catch(undefined)
	.meta({
		id: "SteamAppId",
		title: "Steam app id",
		description:
			"The Steam app the game runs as, for a game that needs the Steam client running (Steamworks): sets SteamAppId and SteamGameId, as Steam does. On Linux it also runs Proton directly instead of through umu-launcher while Steam is installed, since umu cuts Proton off from the Steam client. Leave it out for a game that does not use Steam.",
		examples: [730],
	});

// One system or a list of them. Names are kept as written (lower-cased), so a
// system this launcher does not know is ignored instead of failing the registry.
// Editors suggest these (examples on the transformed list are dropped)
const osNameSchema = z.string().meta({ examples: [...OS_VALUES] });

const osListSchema = z
	.union([osNameSchema, z.array(osNameSchema)])
	.transform((value) =>
		(Array.isArray(value) ? value : [value]).map((os) =>
			os.trim().toLowerCase(),
		),
	)
	.meta({
		id: "OsList",
		title: "Systems",
		description: `One system or a list of them: ${OS_VALUES.join(", ")}. Names are not case-sensitive; one this launcher doesn't know is ignored.`,
	});

// Registries are third-party data, so a download may only ever write inside
// the instance directory: relative, no drive/UNC prefix, no ".." segments.
const isSafeRelativePath = (path: string): boolean =>
	path.trim().length > 0 &&
	!/^([\\/]|\w:)/.test(path) &&
	!path.split(/[\\/]/).some((segment) => segment.trim() === "..");

// Ids that name a folder the launcher keeps a game or its data in: never a
// path, nor the folder itself or the one above it
const FOLDER_ID =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: no name has them
	/^(?![\s.]*$)(?![A-Za-z]:)[^\\/\u0000-\u001f]+$/;
const folderIdSchema = z.string().regex(FOLDER_ID, {
	message: "Must name a folder: no slashes, and not only dots",
});

const relativePathSchema = z
	.string()
	.refine(isSafeRelativePath, {
		message: "Path must be relative to the instance directory",
	})
	.meta({
		id: "RelativePath",
		title: "Path in the instance directory",
		description:
			'A path relative to the instance directory, with either slash. No leading slash or drive, and no ".." segments: nothing is ever written outside the instance directory.',
		// isSafeRelativePath, for editors
		pattern:
			"^(?![\\\\/]|\\w:)(?!(?:.*[\\\\/])?\\s*\\.\\.\\s*(?:[\\\\/]|$)).*\\S",
		examples: ["bin", "BepInEx/plugins/"],
	});

// The file to start: a plain string is the Windows one, a map names one per
// system. Read as a map (keys lower-cased), which parses again the same.
const executableSchema = z
	.union([
		z.string().meta({ examples: ["Game.exe", "bin/game.exe"] }),
		z.record(z.string(), z.string()).meta({
			propertyNames: { examples: [...OS_VALUES] },
			examples: [{ windows: "game.exe", linux: "game.x86_64" }],
		}),
	])
	.transform(
		(value): Record<string, string> =>
			typeof value === "string"
				? { windows: value }
				: Object.fromEntries(
						Object.entries(value).map(([os, file]) => [
							os.trim().toLowerCase(),
							file,
						]),
					),
	)
	.meta({ id: "Executable", title: "Executable" });

// The instances a mod or a patch is for, by version. Not set: every one.
const instanceListSchema = z
	.array(z.string())
	.optional()
	.meta({
		description:
			"The versions of the instances it is for. Every instance when not set.",
		examples: [["13.5.1", "13.4.0c"]],
	});

/** Whether a mod or a patch is for an instance. */
const forInstance =
	(instance: { version: string }) =>
	(item: { instances?: string[] }): boolean =>
		!item.instances || item.instances.includes(instance.version);

// A heading presets or mods are listed under; in an exclusive one, only
// one of them is picked
const groupSchema = z
	.object({
		id: z.string().meta({
			description: "Named by the group of the presets or mods in it",
			examples: ["display", "client"],
		}),
		name: z.string().meta({ examples: ["Display mode", "Game client"] }),
		description: z.string().optional(),
		exclusive: z.boolean().default(false).meta({
			description:
				"Only one of its presets or mods can be on at a time, so picking one unpicks the others. Not set: any number.",
		}),
		required: z.boolean().optional().meta({
			description:
				"Mod groups only, and only exclusive ones: one of its mods has to be on, and its files installed, before the instance can be played. The user picks it when installing; the group's default mod is picked first. Its mods download with the instance, whatever their when.",
		}),
	})
	.refine((group) => !group.required || group.exclusive, {
		message: "A required group has to be exclusive",
		path: ["required"],
	})
	.meta({
		id: "Group",
		title: "Group",
		description:
			"A heading the app's presets or mods are listed under, in the order of the list. In an exclusive group only one of them is on at a time.",
	});
type Group = z.infer<typeof groupSchema>;

// Tags the launcher knows: suggested in editors and translated. Any other
// tag is shown as it is written.
const APP_TAGS = [
	"singleplayer",
	"multiplayer",
	"online",
	"coop",
	"lan",
	"vr",
	"controller",
	"server",
	// Kinds of games, as most registries write them
	"action",
	"adventure",
	"rpg",
	"strategy",
	"simulation",
	"shooter",
	"horror",
	"survival",
	"puzzle",
	"platformer",
	"racing",
	"sports",
	"fighting",
	"arcade",
	"stealth",
	"visual novel",
	"roguelike",
	"roguelite",
	"casual",
	"indie",
	"classic",
	"open world",
	"sandbox",
	"exploration",
	"building",
	"crafting",
	"management",
	"fantasy",
	"sci-fi",
	"anime",
	"first-person",
	"third-person",
	"story rich",
	"atmospheric",
	"realistic",
	"relaxing",
	"funny",
	"action rpg",
	"action roguelike",
	"jrpg",
	"hack and slash",
	"turn-based",
	"tactical",
	"card game",
	"city builder",
	"base building",
	"tower defense",
	"dungeon crawler",
	"life sim",
	"dating sim",
	"walking simulator",
	"survival horror",
	"psychological horror",
	"post-apocalyptic",
	"zombies",
	"mystery",
	"comedy",
	"music",
	"party",
	"driving",
	"physics",
	"isometric",
	"top-down",
	"2d",
	"3d",
	"pixel graphics",
] as const;

// Other ways registries write the known tags, so a game several of them list
// has each once
const TAG_ALIASES: Record<string, (typeof APP_TAGS)[number]> = {
	"co-op": "coop",
	"indie game": "indie",
	"role-playing game": "rpg",
	"science fiction": "sci-fi",
	shooters: "shooter",
	platform: "platformer",
	"rogue-like": "roguelike",
	"rogue-lite": "roguelite",
	"single-player": "singleplayer",
	"turn based": "turn-based",
};

// Tags compare whatever their case; a repeated one is dropped, the first
// spelling kept
const tagsSchema = z
	.array(z.union([z.enum(APP_TAGS), z.string().trim().min(1)]))
	.transform((tags) =>
		tags
			.map((tag): string => TAG_ALIASES[tag.toLowerCase()] ?? tag)
			.filter(
				(tag, index, named) =>
					named.findIndex(
						(other) => other.toLowerCase() === tag.toLowerCase(),
					) === index,
			),
	)
	.meta({
		description:
			"What kind of game it is, shown on its page and filtered by in Browse. Use a known tag where one fits; any other is shown as written. Tags only describe the game: nothing about installing or launching it depends on them.",
		examples: [["online", "multiplayer"]],
	});

// Platforms the launcher knows: suggested in editors, with names. Any other
// value is shown as it is written.
const PLATFORMS = [
	"switch",
	"3ds",
	"nds",
	"wiiu",
	"wii",
	"gamecube",
	"n64",
	"snes",
	"nes",
	"gba",
	"gb",
	"ps1",
	"ps2",
	"ps3",
	"ps4",
	"ps5",
	"psp",
	"psvita",
	"xbox",
	"xbox360",
	"dos",
] as const;

const platformSchema = z
	.union([z.enum(PLATFORMS), z.string().trim().min(1)])
	.meta({
		description:
			"The console or system the game was made for, when it isn't a PC game: shown on its card and page and filtered by in Browse and the library. Compared whatever its case. A game with a platform is shown apart from one of the same name without it, or with another.",
		examples: ["switch", "ps2"],
	});

export type { Group, Os, SteamRuntime };
export {
	APP_TAGS,
	executableSchema,
	folderIdSchema,
	forInstance,
	groupSchema,
	instanceListSchema,
	isSafeRelativePath,
	OS_VALUES,
	osListSchema,
	PLATFORMS,
	platformSchema,
	relativePathSchema,
	STEAM_RUNTIMES,
	steamAppIdSchema,
	steamRuntimeSchema,
	tagsSchema,
};
