import { z } from "zod";
import { parseShelf } from "#lib/library/shelf.js";
import { playRecordSchema, userPresetSchema } from "#schema/library.js";
import { hasControls, modProfileSchema } from "#schema/modProfile.js";

/*
 * What the launcher knows of the player, in a file to take to another
 * computer: see lib/data/transfer. A file is untrusted, so it holds nothing
 * that acts by itself: no scripts or paths. The player's presets do carry
 * launch arguments and variables, which count only once one is picked.
 */

const DATA_FORMAT = "launcher-data";
const DATA_VERSION = 1;

// Of what the player calls a game, and of their note on it
const NAME_LENGTH = 100;
const NOTE_LENGTH = 1000;

/** Whether an app's id can name its folder in the library, and only that. */
const isFolderName = (id: string): boolean =>
	id.length > 0 &&
	id.length <= 200 &&
	!hasControls(id) &&
	!/[\\/:*?"<>|]/.test(id) &&
	!/[. ]$/.test(id);

const PICTURE_TYPES = [
	"png",
	"jpg",
	"jpeg",
	"webp",
	"gif",
	"avif",
	"bmp",
] as const;

/** A picture inside the file. */
const pictureSchema = z.object({
	type: z.enum(PICTURE_TYPES),
	data: z.base64().max(15_000_000),
});
type Picture = z.infer<typeof pictureSchema>;

const gameDataSchema = z.object({
	// What its registry calls it: only for the cloud's panel to show
	name: z.string().optional().catch(undefined),
	playtime: z.record(z.string(), playRecordSchema).optional(),
	// An older release's record, over all versions
	played: playRecordSchema.optional(),
	userPresets: z.array(userPresetSchema).optional(),
	modProfiles: z.array(modProfileSchema).optional(),
	backupOnChange: z.boolean().optional(),
	backupOnExit: z.boolean().optional(),
	backupKeep: z.number().int().positive().optional(),
	customName: z.string().max(NAME_LENGTH).optional(),
	note: z.string().max(NOTE_LENGTH).optional(),
	cover: pictureSchema.optional(),
	background: pictureSchema.optional(),
});
type GameData = z.infer<typeof gameDataSchema>;

const launcherDataSchema = z.object({
	format: z.literal(DATA_FORMAT),
	version: z.literal(DATA_VERSION),
	// See TRANSFERRED in lib/settings/preferences
	settings: z
		.record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
		.default({}),
	registries: z
		.array(
			z.object({
				name: z.string(),
				url: z.url({ protocol: /^https$/ }),
			}),
		)
		.default([]),
	shelf: z.unknown().transform(parseShelf),
	games: z.record(z.string().refine(isFolderName), gameDataSchema).default({}),
});
type LauncherData = z.infer<typeof launcherDataSchema>;

export type { GameData, LauncherData, Picture };
export {
	DATA_FORMAT,
	DATA_VERSION,
	launcherDataSchema,
	NAME_LENGTH,
	NOTE_LENGTH,
	PICTURE_TYPES,
	pictureSchema,
};
