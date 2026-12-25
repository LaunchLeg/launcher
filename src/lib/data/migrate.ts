import { mergePlayed } from "#lib/library/playtime.js";
import type { AppSettings, LibraryEntry } from "#schema/library.js";

/*
 * Library files written by older releases, brought to the current format
 * when the library is read (lib/data/library). Each step looks only at what
 * is in the file, so running one again changes nothing, and the library
 * writes a file back only when a step changed it.
 */

type Raw = Record<string, unknown>;

const isRaw = (value: unknown): value is Raw =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * An instance entry as read from its file. `baseInstalled` (set once the
 * instance's files all came) became `status`; an entry from before even that,
 * that was launched, was installed then.
 */
const migrateEntry = (raw: unknown): { value: unknown; changed: boolean } => {
	if (!isRaw(raw) || !("baseInstalled" in raw || raw.status === undefined))
		return { value: raw, changed: false };
	const { baseInstalled, ...entry } = raw;
	if (
		entry.status === undefined &&
		(baseInstalled === true || typeof entry.lastLaunchedAt === "string")
	)
		entry.status = "installed";
	return {
		value: entry,
		changed: baseInstalled !== undefined || entry.status !== undefined,
	};
};

/**
 * The version an older release's app-wide play record goes to: the one
 * launched last, else the one added last.
 */
const lastPlayedEntry = (entries: LibraryEntry[]): LibraryEntry | undefined => {
	const time = (at: string | undefined) => Date.parse(at ?? "") || 0;
	return entries.reduce<LibraryEntry | undefined>(
		(best, entry) =>
			!best ||
			time(entry.lastLaunchedAt) > time(best.lastLaunchedAt) ||
			(time(entry.lastLaunchedAt) === time(best.lastLaunchedAt) &&
				time(entry.addedAt) > time(best.addedAt))
				? entry
				: best,
		undefined,
	);
};

/**
 * An app's settings with its older app-wide play record moved into the
 * version played last (see AppSettings.playtime). Undefined when there is
 * nothing to move: no such record, or no version in the library to give it
 * to yet.
 */
const migratePlayed = (
	settings: AppSettings,
	entries: LibraryEntry[],
): AppSettings | undefined => {
	const { played, ...rest } = settings;
	const target = played && lastPlayedEntry(entries);
	if (!target) return undefined;
	const playtime = { ...rest.playtime };
	const merged = mergePlayed(playtime[target.instanceId], played);
	if (merged) playtime[target.instanceId] = merged;
	return { ...rest, playtime };
};

export { lastPlayedEntry, migrateEntry, migratePlayed };
