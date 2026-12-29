/*
 * The registry format. Besides checking registries when they are read, this
 * is the source of public/registry.schema.json, the JSON Schema editors check
 * registry files against (`yarn registry-schema` writes it). So:
 *   - `description`, `examples` and the like in .meta() end up in that file;
 *     write them for registry authors
 *   - `id` names a shared definition there
 *   - JSON Schema keywords in .meta() (pattern, type) only describe a rule
 *     the parser enforces some other way, for editors
 *   - `internal: true` marks what the launcher sets itself; it is left out
 *
 * The format is split by subject under ./registry/, and this file gathers
 * it. The parts import each other by relative .ts paths, not the # aliases:
 * scripts/registry-schema.mjs loads this file with Node directly, which
 * knows neither.
 */

export type {
	AppDetails,
	InstanceDetails,
	NewsItem,
	RegistryDetails,
	SkippedEntry,
	ToolDetails,
} from "./registry/app.ts";
export { instanceSchema, registrySchema } from "./registry/app.ts";
export { registryProblems, registryWarnings } from "./registry/checks.ts";
export type { Group, Os, SteamRuntime } from "./registry/common.ts";
export {
	APP_TAGS,
	forInstance,
	isSafeRelativePath,
	OS_VALUES,
	PLATFORMS,
	STEAM_RUNTIMES,
} from "./registry/common.ts";
export type {
	ActionsDownloadConfig,
	ChecksumValue,
	DownloadConfig,
	HttpsDownloadConfig,
	PageDownloadConfig,
	ReleaseAsset,
	ReleaseDownloadConfig,
	RequestDownloadConfig,
	ResolvedArtifact,
	ResolvedRelease,
	SteamDownloadConfig,
	TorrentDownloadConfig,
} from "./registry/downloads.ts";
export {
	checksumValueSchema,
	downloadConfigSchema,
	RELEASE_PROVIDERS,
} from "./registry/downloads.ts";
export type {
	ArgValue,
	EnvVar,
	LaunchDetails,
	ModLaunchDetails,
	PresetDetails,
} from "./registry/launch.ts";
export type { ModSource, ModSourceType } from "./registry/modSources.ts";
export { isKnownSource } from "./registry/modSources.ts";
export type {
	KnownSetting,
	KnownTarget,
	ModDetails,
	ModKind,
	ModRef,
	ModSetting,
	ModVersion,
	SettingGroup,
	SettingTarget,
} from "./registry/mods.ts";
export {
	isKnownSetting,
	isKnownTarget,
	MOD_KINDS,
	modKind,
} from "./registry/mods.ts";
export type { Notice } from "./registry/notice.ts";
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
} from "./registry/patches.ts";
export { CONFIG_KINDS, isKnownTask, tasksFor } from "./registry/patches.ts";
export { readRegistry, withKeptEntries } from "./registry/read.ts";
export type { SaveBase, SaveLocation } from "./registry/saves.ts";
export { isSaveBase, SAVE_BASES } from "./registry/saves.ts";
export type {
	ChoiceTask,
	OptionTask,
	Task,
	UnknownTask,
} from "./registry/tasks.ts";
export { isDownloadTask } from "./registry/tasks.ts";
