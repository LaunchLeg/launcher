import { z } from "zod";
import { isSafeRelativePath, osListSchema } from "./common.ts";

// Where a game keeps its saves. See ../registry.ts.

// The folders a path can start from. Rust finds them
// (src-tauri/src/files/saves/places.rs).
const SAVE_BASES = [
	"install",
	"home",
	"documents",
	"savedGames",
	"appData",
	"localAppData",
	"localLow",
	"publicDocuments",
	"programData",
	"config",
	"data",
	"steamUserData",
] as const;
type SaveBase = (typeof SAVE_BASES)[number];

const saveSchema = z
	.object({
		base: z
			.union([z.enum(SAVE_BASES), z.string()])
			.default("install")
			.optional()
			.meta({
				description:
					"The folder the path starts from: install (the instance directory), home, documents, savedGames, appData (Roaming), localAppData, localLow, publicDocuments (C:\\Users\\Public\\Documents), programData (C:\\ProgramData), on Linux config (~/.config) and data (~/.local/share), and steamUserData (userdata/<account> in Steam's folder, of the account in use; its path starts with the game's app id). For the Windows files on Linux they are the folders in the game's Proton prefix, but steamUserData stays Steam's. One this launcher or system doesn't know is ignored.",
			}),
		path: z
			.string()
			.refine(isSafeRelativePath, {
				message: "Path must be relative to its base folder",
			})
			.meta({
				description:
					'A file or a folder (all of it) in the base folder, with either slash. "*" stands for any characters in one name and "?" for any one, such as a folder named after the player. No leading slash or drive, no "..", and never the whole base folder: outside of install, the first name is written out.',
				pattern:
					"^(?![\\\\/]|\\w:)(?!(?:.*[\\\\/])?\\s*\\.\\.\\s*(?:[\\\\/]|$)).*\\S",
				examples: ["My Games/Example", "saves/*.sav"],
			}),
		os: osListSchema.optional().meta({
			description:
				"The variants (the systems the files are for) it applies to. Every one when not set.",
		}),
	})
	.meta({ id: "SaveLocation", title: "Save location" });
type SaveLocation = z.infer<typeof saveSchema>;

const savesSchema = z.array(saveSchema).optional();

const isSaveBase = (base: string): base is SaveBase =>
	(SAVE_BASES as readonly string[]).includes(base);

/** Why Rust would refuse a path, or it would find nothing; as SaveRule. */
const savePathProblem = (save: SaveLocation): string | undefined => {
	const base = save.base ?? "install";
	if (!isSaveBase(base)) return `unknown base ${base}`;
	const names = save.path
		.split(/[\\/]/)
		.map((name) => name.trim())
		.filter((name) => name && name !== ".");
	if (names.some((name) => name.includes("**")))
		return "** doesn't reach into folders, name each with a *";
	const [first] = names;
	if (first && base === "steamUserData" && !/^\d+$/.test(first))
		return "its first name has to be the game's app id";
	if (first && base !== "install" && /[*?]/.test(first))
		return "its first name has to be written out";
	if (!first || /^[*?.]+$/.test(first)) return "takes in the whole base folder";
	return undefined;
};

export type { SaveBase, SaveLocation };
export { isSaveBase, SAVE_BASES, savePathProblem, savesSchema };
