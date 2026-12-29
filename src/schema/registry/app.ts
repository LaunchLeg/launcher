import { z } from "zod";
import {
	folderIdSchema,
	groupSchema,
	platformSchema,
	tagsSchema,
} from "./common.ts";
import { launchArgsSchema, launchSchema, presetSchema } from "./launch.ts";
import { modSourcesSchema } from "./modSources.ts";
import { keepSchema, modSchema } from "./mods.ts";
import { noticeSchema } from "./notice.ts";
import { patchSchema } from "./patches.ts";
import { savesSchema } from "./saves.ts";
import { tasksSchema } from "./tasks.ts";

// Instances, apps and the registry itself. See ../registry.ts.

const TEXT_FORMAT =
	'Blank lines part paragraphs, lines starting with "- " are a list, **text** is bold, and [text](https://...) or a plain https:// address is a link. Anything else is shown as written: no HTML, no pictures.';

const renamedFromSchema = (what: string, kept: string) =>
	z
		.array(z.string().min(1))
		.optional()
		.meta({
			description: `The ${what}s it had before. A player who has it under one of them keeps ${kept}. Keep the old ${what}s listed here for good, and never give one to something else.`,
		});

const instanceSchema = z
	.object({
		version: folderIdSchema.meta({
			description:
				"Identifies the instance within the app, in its address and on disk, and is shown as its version: a version number, a build id or a channel like beta. Keep it once released.",
			examples: ["13.5.1", "beta"],
		}),
		renamedFrom: renamedFromSchema(
			"version",
			"the installed files, their settings and the play time",
		),
		// The version the registry gives it now, while the launcher knows it by
		// one it had before (see lib/library/renamed)
		shownAs: z.string().optional().meta({ internal: true }),
		name: z
			.string()
			.optional()
			.meta({
				description: "Shown as its title. The app's name when not set.",
				examples: ["Refracted Reality"],
			}),
		description: z
			.string()
			.optional()
			.meta({
				description: `Shown under its title on its page, in place of the app's. ${TEXT_FORMAT}`,
			}),
		notice: noticeSchema.optional().meta({
			description:
				"Shown on this instance's page, such as that it gets no more fixes",
		}),
		assets: z
			.object({
				background: z.string().optional().meta({
					description: "Replaces the app's behind this instance's page",
				}),
			})
			.optional(),
		hidden: z.boolean().default(false).optional().meta({
			description:
				"Left out of the instance list, unless it is the one open. Still reachable through a link.",
		}),
		size: z
			.number()
			.optional()
			.meta({
				description:
					"What the installed instance takes on disk, in bytes, once everything is downloaded and unpacked. Shown before installing, in place of the sizes worked out from the downloads (a download's own size is what it transfers).",
				examples: [4294967296],
			}),
		launch: launchSchema.optional().meta({
			description:
				"Adds to the app's launch for this instance: its executable replaces the app's for the systems it names, its arguments and variables come after the app's, and its steam replaces the app's field by field",
		}),
		saves: savesSchema.meta({
			description:
				"Where this instance keeps its saves, in place of the app's list",
		}),
		tasks: tasksSchema.meta({
			description:
				"What installing it does, in order: the files to download, and choices between them, such as where to download from. Each variant gets the tasks without os and the ones for it. Its variants are the systems its downloads are for.",
		}),
	})
	.meta({
		id: "Instance",
		title: "Instance",
		description:
			"A version of the app the user can install and play, on its own",
	});
type InstanceDetails = z.infer<typeof instanceSchema>;

const assetDescription =
	"A path the launcher serves, like /<brand>/assets/<app>/<file>, or an https:// address (downloaded and kept while the game is installed)";

const newsSchema = z
	.object({
		title: z.string().meta({ examples: ["Version 1.1 is out"] }),
		date: z.iso.date().meta({
			description: "The day it was published, as YYYY-MM-DD: newest first",
			examples: ["2026-12-23"],
		}),
		text: z
			.string()
			.optional()
			.meta({
				description: `What it says. Line breaks are kept. ${TEXT_FORMAT}`,
			}),
		url: z.httpUrl().optional().meta({
			description: "Where to read more, opened in the browser",
		}),
		version: z
			.string()
			.optional()
			.meta({
				description:
					"The version of the instance it is about, for a list of changes. Shown next to the date.",
				examples: ["13.5.1"],
			}),
	})
	.meta({
		id: "News",
		title: "News",
		description: "An announcement or a list of changes",
	});
type NewsItem = z.infer<typeof newsSchema>;

const appSchema = z
	.object({
		id: folderIdSchema.meta({
			description:
				"Unique across every registry the user has; prefix it with the registry's id. Used in addresses and folder names, so keep it once released.",
			examples: ["example.game"],
		}),
		renamedFrom: renamedFromSchema(
			"id",
			"the installed files, saves, settings and play time",
		),
		name: z.string(),
		description: z
			.string()
			.optional()
			.meta({
				description: `Shown under its title on its instances' pages, unless the instance has its own. ${TEXT_FORMAT}`,
			}),
		developer: z
			.string()
			.trim()
			.min(1)
			.optional()
			.meta({
				description: "Who made the game, shown on its page",
				examples: ["Example Studio"],
			}),
		releasedAt: z.iso
			.date()
			.optional()
			.meta({
				description:
					"The day the game first came out, as YYYY-MM-DD: shown on its page, and Browse sorts by it",
				examples: ["2024-05-17"],
			}),
		notice: noticeSchema.optional().meta({
			description:
				"Shown on the pages of all its instances, above an instance's own",
		}),
		platform: platformSchema.optional(),
		steamAppId: z
			.number()
			.int()
			.positive()
			.optional()
			.catch(undefined)
			.meta({
				description:
					"The game's app id on Steam, to recognise it by: games with the same one and the same platform in several registries show as one, whatever they are called, and games with different ones never do. Only needed when launch.steam.appId is not set or is another app, such as 480 (Spacewar): that one counts when this is not set. Nothing about launching depends on it.",
				examples: [730],
			}),
		tags: tagsSchema.optional(),
		assets: z.object({
			logo: z.string().meta({
				description: `Square icon. ${assetDescription}`,
			}),
			background: z.string().meta({
				description: `Behind the instance page. ${assetDescription}`,
			}),
			card: z.string().meta({
				description: `Tile in the app list. ${assetDescription}`,
			}),
			icon: z
				.string()
				.optional()
				.meta({
					description: `The program's square icon, shown in Discord activity and on desktop and Start menu shortcuts (logo stands in on shortcuts when it is missing). Discord fetches it itself, so use an https:// address to a PNG, JPEG or WebP of 512 to 1024 px; without one, logo is used when it is an https:// address. ${assetDescription}`,
				}),
		}),
		links: z
			.object({
				website: z.httpUrl().optional().meta({
					description: "Opened from the instance page",
				}),
				discord: z.httpUrl().optional().meta({
					description: "Invite opened from the instance page",
				}),
			})
			.optional(),
		screenshots: z
			.array(z.string())
			.optional()
			.meta({
				description:
					"Pictures of the game, shown on its page, in this order. Each is a path the launcher serves, like /<brand>/assets/<app>/<file>, or an https:// address. They are loaded when the page shows them and never kept.",
				examples: [["https://example.com/shot-1.webp"]],
			}),
		news: z.array(newsSchema).optional().meta({
			description:
				"Announcements and lists of changes, shown on the game's page. A new one is marked until the player opens them.",
		}),
		singleInstance: z.boolean().optional().meta({
			description:
				"Only one of the app's instances installed at a time, such as a game whose versions share a save folder or a server. Installing another one removes the installed one first, after the user agrees; the files in the app's keep go along to the new one.",
		}),
		launch: launchSchema.optional().meta({
			description:
				"How the game starts. Arguments the user sets come after the app's and the instance's, unless the user chooses to replace them.",
		}),
		presetGroups: z.array(groupSchema).optional().meta({
			description:
				"Headings the presets are listed under. A preset in an exclusive group is picked instead of the others in it.",
		}),
		presets: z.array(presetSchema).optional().meta({
			description:
				"Startup presets the user picks from per instance, such as a windowed or a safe mode. Several can be picked; a preset adds its arguments and variables rather than replacing the others.",
		}),
		modGroups: z.array(groupSchema).optional().meta({
			description:
				"Headings the mods settings list the app's mods under, in this order; mods without a group come last, under Other. In an exclusive group only one mod is on at a time, such as the game clients to pick from, and a required one needs one of its mods before the instance can be played.",
		}),
		mods: z.array(modSchema).optional(),
		modSources: modSourcesSchema,
		patches: z.array(patchSchema).optional().meta({
			description:
				"Changes made to instances' files after they download or before they launch. Each runs for the instances it lists, or every instance when it lists none.",
		}),
		keep: keepSchema,
		saves: savesSchema.meta({
			description:
				"Where the game keeps its saves, so the launcher can back them up and restore them: files and folders in the instance directory or in the user's known folders. Backups are made before an update and before uninstalling, and when the user asks.",
			examples: [[{ base: "documents", path: "My Games/Example" }]],
		}),
		instances: z.array(instanceSchema),
	})
	.meta({ id: "App", title: "App", description: "A game or program" });
type AppDetails = z.infer<typeof appSchema>;

const toolSchema = z
	.object({
		id: folderIdSchema.meta({
			description:
				"Unique across every registry the user has, apps included; prefix it with the registry's id. Used in addresses and folder names, so keep it once released.",
			examples: ["example.eden"],
		}),
		name: z.string(),
		description: z.string().optional().meta({
			description: "What it is for, on its page and in the list of tools",
		}),
		platforms: z
			.array(platformSchema)
			.optional()
			.meta({
				description:
					"The platforms whose games it opens, matched against a game's platform",
				examples: [["switch"]],
			}),
		assets: z.object({
			logo: z.string().meta({
				description: `Square icon. ${assetDescription}`,
			}),
			card: z
				.string()
				.optional()
				.meta({
					description: `Tile in the tool list; the logo when not set. ${assetDescription}`,
				}),
			background: z
				.string()
				.optional()
				.meta({
					description: `Behind its page; the logo when not set. ${assetDescription}`,
				}),
			icon: z
				.string()
				.optional()
				.meta({
					description: `The program's square icon, as an app's. ${assetDescription}`,
				}),
		}),
		links: appSchema.shape.links,
		launch: launchSchema.optional().meta({
			description:
				"How the program starts, as an app's launch (without file and tool)",
		}),
		presetGroups: z.array(groupSchema).optional().meta({
			description: "Headings its presets are listed under, as an app's",
		}),
		presets: z.array(presetSchema).optional().meta({
			description:
				"Startup presets the user picks from in the tool's settings, as an app's. They count for every game it opens too, and picking one downloads nothing.",
		}),
		run: z
			.object({
				args: launchArgsSchema.meta({
					description:
						"Split into arguments first, then each one filled in: {file} is the game's file (its full path), {gameDir} the game's folder, {installDir} the tool's folder and {gamesDir} its games folder. {args} on its own is the game's startup arguments, as separate arguments; without it they come last.",
					examples: [["-f", "-g", "{file}"]],
				}),
			})
			.optional()
			.meta({
				description:
					"How it opens a game's file, after its own launch arguments and the user's. Without it, it opens no games.",
			}),
		gamesFolder: z.enum(["required", "any"]).optional().meta({
			description:
				"Where its games may be. required (the default): always in its games folder, for a tool that finds games, updates or DLC only in the folders its settings name. any: there unless the user picks another folder for a game, for a tool that needs nothing but the file it opens.",
		}),
		keep: keepSchema.meta({
			description:
				"Files that are the player's once they are there, such as an emulator's settings and saves: updates leave them as they are. See an app's keep.",
		}),
		tasks: tasksSchema.meta({
			description:
				'What installing it does, in order, as an instance\'s tasks. It is updated in place, never removed for a new version. In patch values, {gamesDir} is the folder its games go into, with "/" slashes.',
		}),
	})
	.meta({
		id: "Tool",
		title: "Tool",
		description:
			"A program installed once and shared by games, such as an emulator",
	});
type ToolDetails = z.infer<typeof toolSchema>;

// A game or tool that was left out of what was read (see ./read.ts)
const skippedSchema = z.object({
	tool: z.boolean().optional(),
	// Its place in the registry's list
	index: z.number(),
	id: z.string().optional(),
	name: z.string().optional(),
	// The first thing wrong with it, and where
	detail: z.string(),
	// The copy read before is used in its place
	kept: z.boolean().optional(),
});
type SkippedEntry = z.infer<typeof skippedSchema>;

const registrySchema = z
	.object({
		id: z.string().meta({
			description:
				"Unique among registries; adding a registry with the same id replaces the one the user has",
			examples: ["example"],
		}),
		// Where it was fetched from
		url: z.string().optional().meta({ internal: true }),
		// The JSON file on disk it was read from, for one the user picked
		// (lib/data/registry readRegistryFile); unset for fetched ones
		path: z.string().optional().meta({ internal: true }),
		// The games and tools that don't fit the format
		skipped: z.array(skippedSchema).optional().meta({ internal: true }),
		name: z.string(),
		description: z.string(),
		notices: z.array(noticeSchema).optional().meta({
			description:
				"Announcements about the whole registry, such as a download server that is down until the evening. Shown in Browse, on its games' pages and next to it in the settings. The player can dismiss one; a changed text shows again.",
		}),
		apps: z.array(appSchema),
		tools: z.array(toolSchema).optional().meta({
			description:
				"Programs installed once and shared by games, such as emulators. Listed apart from the games.",
		}),
	})
	.meta({
		title: "Launcher registry",
		description:
			"A list of apps the launcher can install and start, fetched from an http:// or https:// address or read from a JSON file the user picks",
	});
type RegistryDetails = z.infer<typeof registrySchema>;

export type {
	AppDetails,
	InstanceDetails,
	NewsItem,
	RegistryDetails,
	SkippedEntry,
	ToolDetails,
};
export { appSchema, instanceSchema, registrySchema, toolSchema };
