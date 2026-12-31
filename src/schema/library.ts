import { z } from "zod";
import {
	type ModProfile,
	modProfileDataSchema,
	modProfileSchema,
} from "#schema/modProfile.js";
import {
	checksumValueSchema,
	instanceSchema,
	isSafeRelativePath,
	OS_VALUES,
	STEAM_RUNTIMES,
} from "#schema/registry.js";

// How the user's startup arguments meet the ones before them: added after
// them, or in their place
const argsModeSchema = z.enum(["append", "replace"]);
type ArgsMode = z.infer<typeof argsModeSchema>;

const installStatusSchema = z.enum(["incomplete", "installed"]);
type InstallStatus = z.infer<typeof installStatusSchema>;

// What happens when newer files of a game are out: they download on their own,
// they are only shown, or nothing
const updatePolicySchema = z.enum(["auto", "notify", "never"]);
type UpdatePolicy = z.infer<typeof updatePolicySchema>;

const USER_PRESET_PREFIX = "user:";
const LOCAL_MOD_PREFIX = "local:";

// Where the files of a package from a mod site go, worked out when it is added
// (see lib/mods/sites/layout)
const modLayoutSchema = z.object({
	// The package, which the folder of its own is named after
	name: z.string(),
	// Its whole contents go into the game's folder, as a mod loader's do: from
	// this folder of the package ("" for all of it)
	root: z.string().optional(),
	// Its whole contents go into a folder of its own in here
	folder: z.string().optional(),
	// Which folder of the game each file goes to
	rules: z
		.array(
			z.object({
				route: z.string(),
				extensions: z.array(z.string()),
				// In a folder named after the package, there with the package's own
				// folders, right in the route, or right in it and the player's
				// from then on
				place: z.enum(["own", "own-tree", "shared", "player"]),
				default: z.boolean(),
			}),
		)
		.default([]),
});
type ModLayout = z.infer<typeof modLayoutSchema>;

// A mod the user added: files from their computer or the web, kept in the
// launcher's own folder (see mods::local) and copied into the
// instance's while it is on
const localModSchema = z.object({
	// "local:<uuid>", so it never takes a registry mod's id
	id: z.string().startsWith(LOCAL_MOD_PREFIX),
	name: z.string(),
	source: z.object({
		kind: z.enum(["file", "folder", "zip", "url"]),
		// Where it was taken from, to show; the copy is what is used
		path: z.string().optional(),
		url: z.string().optional(),
		// The name a download that isn't unpacked is kept under
		file: z.string().refine(isSafeRelativePath).optional().catch(undefined),
	}),
	// The mod site it came from, to find its updates
	origin: z
		.object({
			site: z.string(),
			// The mod on the site, and which release of it
			id: z.string(),
			version: z.string(),
			// The release as shown
			label: z.string().optional(),
		})
		.optional()
		.catch(undefined),
	layout: modLayoutSchema.optional(),
	// The folder in the instance it goes into, from the instance's folder.
	// Not set: the instance's folder itself.
	target: z.string().optional(),
	// The files it put in the instance's folder, by path from there: what
	// turning it off removes
	files: z.array(z.string()).default([]),
	enabled: z.boolean().default(false),
	addedAt: z.string().optional(),
});
type LocalMod = z.infer<typeof localModSchema>;

// What a mod was when the user agreed to it, as hashes: the version and
// options picked, what its tasks were, and which files its addresses gave
// ("" when a server didn't say; not set when that was not asked)
const agreedModSchema = z.object({
	picks: z.string(),
	tasks: z.string(),
	files: z.string().optional(),
});
type AgreedMod = z.infer<typeof agreedModSchema>;

// A mod as it was when the game last worked (see lib/mods/worked)
const workedModSchema = z.object({
	name: z.string(),
	version: z.string().optional(),
	// Stands for the checksums of its files, when they were known
	files: z.string().optional(),
});
type WorkedMod = z.infer<typeof workedModSchema>;

// What an instance needs to be played once its registry stops listing it. Not
// how it is installed: its links bring other files by then, or none. Nor its
// images, which are kept only while they are listed.
const instanceSnapshotSchema = instanceSchema.omit({
	assets: true,
	hidden: true,
	notice: true,
	renamedFrom: true,
	tasks: true,
});
type InstanceSnapshot = z.infer<typeof instanceSnapshotSchema>;

const libraryEntrySchema = z.object({
	// Identity
	appId: z.string(),
	instanceId: z.string(),
	// The registry it was installed from: when several list an app with this
	// id, this one's is the game (see lib/library/owners). Not set: an entry
	// from an older release, which gets the one it opens now.
	registryId: z.string().optional().catch(undefined),

	// A game the player added from this computer (see lib/library/own): no
	// registry has it, and its files are the player's own, never deleted
	own: z
		.object({
			// The file it starts, from installPath
			file: z.string().refine(isSafeRelativePath),
			// Its picture, in the entry's folder
			cover: z.string().optional(),
		})
		.optional(),

	// Names as its registry last gave them. Older entries also kept the
	// registry's downloads here; that field is dropped when read.
	appName: z.string(),
	instanceName: z.string().optional(),
	// The variant that was installed. Pinned here so an install never changes
	// system when the registry gains another variant. Entries from before
	// variants existed have none and are Windows installs.
	os: z.enum(OS_VALUES).optional().catch(undefined),
	// The options picked in the instance's choices, by choice id (see
	// lib/instance/choices): where its files came from, say. A choice not
	// here, or an option the registry dropped, goes to its default. Picks
	// from before choices (`alternative`) are dropped when read.
	choices: z.record(z.string(), z.string()).optional().catch(undefined),
	// The file the game starts, from installPath, for an app whose registry
	// names none (see lib/instance/executable): the one found in the files or
	// the one the user picked. Looked for again once it is gone, and dropped
	// with the folder, variant or choices it was found in.
	executable: z.string().refine(isSafeRelativePath).optional().catch(undefined),
	// The file it started when a registry last listed its version, to start it
	// without one (see lib/library/unlisted)
	startFile: z.string().refine(isSafeRelativePath).optional().catch(undefined),
	// The instance as its registry last listed it, for when it no longer does
	// (see lib/library/unlisted)
	snapshot: instanceSnapshotSchema.optional().catch(undefined),
	// Set while this version comes over the files of one its registry no
	// longer lists, in that one's folder (see lib/instance/upgrade)
	replaces: z
		.object({
			// The replaced version's entry, put back when this one can't come
			entry: z.record(z.string(), z.unknown()),
			// What stays as it is in the folder, besides the registry's `keep`
			keep: z.array(z.string()),
			// Files changed since: the replaced version can't be put back
			changed: z.boolean().optional(),
		})
		.optional()
		.catch(undefined),
	// The tool the user picked to open the game's file, when several can
	// (see lib/tools/core gameTool)
	tool: z.string().optional().catch(undefined),

	// User-configurable settings
	installPath: z.string(),
	// The Proton build (its folder) picked for this instance. Launching fails
	// when it is gone rather than quietly using another version.
	protonTool: z.string().optional().catch(undefined),
	// What an older release's free-text field held. It was never used, so it
	// only counts when it matches a build that was found.
	protonVersion: z.string().optional(),
	// The prefix folder the Windows variant runs in through Proton, `~` for
	// the home folder. Not set: `.proton` next to the game.
	protonPrefix: z.string().optional().catch(undefined),
	// Proton's debug log, written next to the launch logs
	protonLog: z.boolean().optional().catch(undefined),
	// A command the game runs through on Linux, like `gamemoderun mangohud`
	wrapper: z.string().optional().catch(undefined),
	// The Steam Linux Runtime the native Linux variant runs in, in place of
	// the registry's ("none" runs it directly). Not set: the registry's.
	steamRuntime: z.enum(STEAM_RUNTIMES).optional().catch(undefined),
	launchArgs: z.string().optional().catch(undefined),
	// Whether launchArgs add to the app's arguments or replace them. Not set:
	// replace when launchArgs is set (how it worked before), else append.
	argsMode: argsModeSchema.optional().catch(undefined),
	// What the first releases kept: the id of the one picked preset. Only
	// read, when launchPresets is not set; writes clear it.
	launchPreset: z.string().optional().catch(undefined),
	// The ids of the startup presets picked for this instance, registry ones
	// and the user's own. Not set: the registry's default presets; empty: none.
	// Ids the registry no longer offers are kept, and count as not picked.
	launchPresets: z.array(z.string()).optional().catch(undefined),
	// Environment variables for the launched game, one NAME=value per line
	env: z.string().optional().catch(undefined),
	hidden: z.boolean().optional().catch(undefined),
	// Not set: as the launcher's settings say
	updates: updatePolicySchema.optional().catch(undefined),
	// The user's choice per mod ID: true = enabled, false = disabled. A mod
	// that is not listed follows its registry default. A plain list of enabled
	// IDs (the first format) is still accepted.
	mods: z
		.preprocess(
			(value) =>
				Array.isArray(value)
					? Object.fromEntries(value.map((id) => [id, true]))
					: value,
			z.record(z.string(), z.boolean()),
		)
		.optional()
		.catch(undefined),
	// The version picked per mod ID. One the registry no longer offers counts
	// as not picked, and is kept.
	modVersions: z.record(z.string(), z.string()).optional().catch(undefined),
	// The options picked in each mod's choices, by mod ID and choice id (see
	// lib/mods/parts). One the registry no longer offers counts as not
	// picked, and is kept: the default is used. Picks from before choices
	// (`modAlternatives`) are dropped when read.
	modChoices: z
		.record(z.string(), z.record(z.string(), z.string()))
		.optional()
		.catch(undefined),
	// The values the user set per mod ID and setting ID. A setting that is not
	// here follows its registry default, and a config file it targets keeps
	// its own value. Values for settings the registry dropped are kept.
	modSettings: z
		.record(
			z.string(),
			z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
		)
		.optional()
		.catch(undefined),
	// The order the mods' files go in the folder in, by mod ID, the user's own
	// included: the last one with a file wins. Not set: the registry's order
	// (see lib/mods/order).
	modOrder: z.array(z.string()).optional().catch(undefined),
	// The mods as they were before all of them were turned off at once, to
	// turn back on
	modsBefore: modProfileDataSchema.optional().catch(undefined),
	// The mods it was used with when it last ran for a while, by id: when it
	// doesn't start, those that changed since are named. Not set: it never did,
	// or not since releases that keep it.
	workedMods: z.record(z.string(), workedModSchema).optional().catch(undefined),
	// Mods the user added to this instance themselves. One that does not fit
	// is dropped on its own.
	localMods: z
		.array(z.unknown())
		.transform((items) =>
			items.flatMap((item) => {
				const parsed = localModSchema.safeParse(item);
				return parsed.success ? [parsed.data] : [];
			}),
		)
		.optional()
		.catch(undefined),

	// The checksum each HTTPS download was installed with, by downloadKey():
	// the part the backend checked (see download::checksum). Says which version
	// is installed, not what is on disk, so it is dropped whenever the files
	// may have changed under it (verify, another folder, a mod turned off).
	checksums: z
		.record(z.string(), checksumValueSchema)
		.optional()
		.catch(undefined),

	// Hashes of the scripts the user agreed to run for this instance (see
	// patches::script::prepare_script). A script whose hash is not here is
	// shown and asked about before it runs.
	approvedScripts: z.array(z.string()).optional().catch(undefined),

	// The mods the user agreed to, by id: a launch mod that is not here, or
	// that changed since, may be asked about before the game starts (see
	// lib/mods/launchConsent). Not set: it was not launched since releases
	// that keep it.
	agreedMods: z.record(z.string(), agreedModSchema).optional().catch(undefined),

	// Where the instance's own files stand. "incomplete" from when a download
	// that brings them begins (or a folder without the game was listed) until
	// they and the install patches all came; "installed" from then on. Only
	// "installed", with the game's file on disk, counts as installed, so a
	// file a stopped download left half written never does. An instance whose
	// executable comes with a mod is "installed" before the mod is there.
	// Not set: an entry from an older release that was never launched; its
	// files on disk decide, and once found it is kept as "installed" (see
	// lib/data/migrate).
	status: installStatusSchema.optional().catch(undefined),

	// The folder was missing or empty when the first download into it began:
	// until that finished, all that is in it came from the launcher, and
	// cancelling may offer to delete it (see lib/instance/unfinished)
	createdFolder: z.boolean().optional().catch(undefined),

	// Set while the instance's install patches haven't all run since its files
	// last came (one failed, was declined or cancelled): the next launch
	// brings the files again and runs them first
	patchesPending: z.boolean().optional().catch(undefined),
	// Kept files (see keep in the registry) a patch run changed once, as
	// "<patch id>|<path>", the path from the folder in lower case with "/"
	// slashes: that run's tasks on them stay off while they are there (see
	// lib/instance/keep)
	keptPatched: z.array(z.string()).optional().catch(undefined),
	// A tool's: the games folder its patches last put in for {gamesDir}, with
	// "/" slashes. Another folder now writes the files naming it again.
	gamesDir: z.string().optional().catch(undefined),

	// Metadata. A field above or here that does not fit is dropped instead of
	// making the whole entry unreadable; only the identity, the app's name and
	// the folder must be there.
	addedAt: z.string().catch(() => new Date(0).toISOString()),
	lastLaunchedAt: z.string().optional().catch(undefined),
});

type LibraryEntry = z.infer<typeof libraryEntrySchema>;

// A startup preset the user saved, offered on every instance of the app
const userPresetSchema = z.object({
	// "user:<uuid>", so it never takes a registry preset's id
	id: z.string().startsWith(USER_PRESET_PREFIX),
	name: z.string(),
	description: z.string().optional(),
	args: z.string().optional(),
	// One NAME=value per line, like the instance's env
	env: z.string().optional(),
});
type UserPreset = z.infer<typeof userPresetSchema>;

// How much a version of a game was played. Kept with the app (see
// AppSettings.playtime), so it outlives uninstalling the version.
const playRecordSchema = z.object({
	// Seconds its process was seen running
	seconds: z.number().nonnegative().catch(0),
	// Times it was started from the launcher
	launches: z.number().int().nonnegative().catch(0),
	// When it was last started, or seen running
	lastAt: z.string().optional().catch(undefined),
	// Seconds played on each day, by the player's date ("2026-12-23"). Counted
	// since releases that have it, so they may add up to less than `seconds`.
	days: z
		.record(z.string(), z.number().nonnegative())
		.optional()
		.catch(undefined),
});

// App-wide settings, shared by every instance of an app.
// Stored as library/<appId>/settings.json next to the instance entries. A
// field that does not fit is dropped rather than the whole file.
const appSettingsSchema = z.object({
	launchArgs: z.string().optional().catch(undefined),
	// Whether launchArgs add to the registry's arguments or replace them; see
	// the entry's argsMode
	argsMode: argsModeSchema.optional().catch(undefined),
	// Environment variables for every instance, one NAME=value per line
	env: z.string().optional().catch(undefined),
	defaultInstallPath: z.string().optional().catch(undefined),
	// A tool's: the folder new games it opens go into, see toolGamesDir
	gamesPath: z.string().optional().catch(undefined),
	// How much each version was played, by instance id. Kept after the
	// version is uninstalled, and counted in the game's total.
	playtime: z.record(z.string(), playRecordSchema).optional().catch(undefined),
	// Older releases counted over all versions at once. Moved into the
	// version played last once one is in the library (see lib/data/migrate);
	// until then counted in the game's total.
	played: playRecordSchema.optional().catch(undefined),
	// The folder with the game's saves, for a game whose registry names none
	savesFolder: z.string().optional().catch(undefined),
	// The only files to back up of it (see lib/instance/savesChoice); all of
	// them when not set, or while none is chosen
	savesFiles: z.array(z.string()).optional().catch(undefined),
	// The newest of the game's news the player has seen (see lib/library/news)
	newsSeen: z.string().optional().catch(undefined),
	// How the player shows the game: its name, pictures (files next to this
	// one) and a note on its page. See lib/library/look.
	customName: z.string().optional().catch(undefined),
	customCover: z.string().optional().catch(undefined),
	customBackground: z.string().optional().catch(undefined),
	note: z.string().optional().catch(undefined),
	// Back the saves up before an update, a verify and an uninstall (unless
	// turned off), and after each time it was played
	backupOnChange: z.boolean().optional().catch(undefined),
	backupOnExit: z.boolean().optional().catch(undefined),
	// How many backups of a version are kept; see lib/instance/saves
	backupKeep: z.number().int().positive().optional().catch(undefined),
	// Startup presets the user saved, offered on every instance. One that
	// does not fit is dropped on its own.
	userPresets: z
		.array(z.unknown())
		.transform((items) =>
			items.flatMap((item) => {
				const parsed = userPresetSchema.safeParse(item);
				return parsed.success ? [parsed.data] : [];
			}),
		)
		.optional()
		.catch(undefined),
	// Mod selections the user saved, for any version. One that does not fit is
	// dropped on its own.
	modProfiles: z
		.array(z.unknown())
		.transform((items) =>
			items.flatMap((item): ModProfile[] => {
				const parsed = modProfileSchema.safeParse(item);
				return parsed.success ? [parsed.data] : [];
			}),
		)
		.optional()
		.catch(undefined),
});

type PlayRecord = z.infer<typeof playRecordSchema>;
type AppSettings = z.infer<typeof appSettingsSchema>;

export type {
	AgreedMod,
	AppSettings,
	ArgsMode,
	InstallStatus,
	InstanceSnapshot,
	LibraryEntry,
	LocalMod,
	ModLayout,
	PlayRecord,
	UpdatePolicy,
	UserPreset,
	WorkedMod,
};
export {
	appSettingsSchema,
	LOCAL_MOD_PREFIX,
	libraryEntrySchema,
	localModSchema,
	playRecordSchema,
	USER_PRESET_PREFIX,
	updatePolicySchema,
	userPresetSchema,
};
