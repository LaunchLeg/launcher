import { z } from "zod";
import { instanceListSchema, relativePathSchema } from "./common.ts";

// Sites players can add mods from. See ../registry.ts.

const sourceFields = {
	instances: instanceListSchema.meta({
		description:
			"The versions of the instances it is for. Every instance when not set.",
	}),
};

const folderSchema = relativePathSchema.optional();

const thunderstoreSourceSchema = z
	.object({
		type: z.literal("thunderstore"),
		community: z
			.string()
			.regex(/^[a-z0-9-]+$/)
			.optional()
			.meta({
				description:
					"The game's name in its Thunderstore address, thunderstore.io/c/<community>. Found by the game's Steam app id when not set.",
				examples: ["lethal-company"],
			}),
		steamAppId: z
			.int()
			.positive()
			.optional()
			.meta({
				description:
					"The Steam app id to find the game on Thunderstore by, when community isn't set. The apps the instance downloads from or runs as when not set. 480 (Spacewar), which some games run as, is never looked for.",
				examples: [1966720],
			}),
		bundled: z
			.array(z.string())
			.optional()
			.meta({
				description:
					"Packages the game or one of the registry's own mods already brings, as team-name without a version. They are not added when a mod needs them.",
				examples: [["BepInEx-BepInExPack"]],
			}),
		folder: folderSchema.meta({
			description:
				"Puts every package whole in a folder of its own in here. Without it, Thunderstore's rules for the game say where files go, which covers BepInEx, MelonLoader and Unreal's shimloader; games with another loader need it.",
			examples: ["Mods"],
		}),
		...sourceFields,
	})
	.meta({ id: "ThunderstoreSource", title: "Thunderstore" });

const gameBananaSourceSchema = z
	.object({
		type: z.literal("gamebanana"),
		game: z
			.int()
			.positive()
			.meta({
				description:
					"The game's number in its GameBanana address, gamebanana.com/games/<number>",
				examples: [6498],
			}),
		folder: folderSchema.meta({
			description:
				"The folder in the instance directory mods are unpacked into. The instance directory when not set.",
			examples: ["mods"],
		}),
		stripRoot: z.boolean().optional().meta({
			description: "Drop an archive's single top-level folder",
		}),
		...sourceFields,
	})
	.meta({ id: "GameBananaSource", title: "GameBanana" });

const modrinthSourceSchema = z
	.object({
		type: z.literal("modrinth"),
		loader: z
			.string()
			.optional()
			.meta({
				description: "Only mods for this loader",
				examples: ["fabric"],
			}),
		gameVersion: z
			.string()
			.optional()
			.meta({
				description: "Only mods for this version of the game",
				examples: ["1.21.1"],
			}),
		folder: folderSchema.meta({
			description:
				"The folder in the instance directory mods go into. mods when not set.",
			examples: ["mods"],
		}),
		...sourceFields,
	})
	.meta({ id: "ModrinthSource", title: "Modrinth" });

const SOURCE_TYPES = new Set(["thunderstore", "gamebanana", "modrinth"]);

// A site this launcher doesn't know is not offered
const unknownSourceSchema = z
	.looseObject({
		type: z.string().refine((type) => !SOURCE_TYPES.has(type)),
		instances: instanceListSchema,
	})
	.meta({ internal: true });

const knownSourceSchema = z.discriminatedUnion("type", [
	thunderstoreSourceSchema,
	gameBananaSourceSchema,
	modrinthSourceSchema,
]);
type ModSource = z.infer<typeof knownSourceSchema>;
type ModSourceType = ModSource["type"];

const modSourcesSchema = z
	.array(z.union([knownSourceSchema, unknownSourceSchema]))
	.optional()
	.meta({
		description:
			'Sites players can look for more mods on: Thunderstore ("type": "thunderstore"), GameBanana ("gamebanana") or Modrinth ("modrinth"). What they add is listed with their custom mods, so it needs a launcher that allows those.',
	});

/** Whether this launcher can look for mods on a site. */
const isKnownSource = (source: { type: string }): source is ModSource =>
	SOURCE_TYPES.has(source.type);

export type { ModSource, ModSourceType };
export { isKnownSource, modSourcesSchema };
