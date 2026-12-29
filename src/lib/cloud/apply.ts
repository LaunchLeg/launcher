import { mergeRecord } from "#lib/cloud/merge.js";
import { sameValue } from "#lib/settings/draft.js";
import type { GameData, LauncherData } from "#schema/launcherData.js";
import type { AppSettings } from "#schema/library.js";

/**
 * What makes a game's settings the merged ones. `current` may have gone on
 * since `own` was read, as while playing: that stays, on top.
 */
const gameChanges = (
	current: AppSettings,
	own: GameData = {},
	merged: GameData = {},
): Partial<AppSettings> => {
	const changes: Partial<AppSettings> = {};
	const playtime = { ...current.playtime };
	for (const [version, record] of Object.entries(merged.playtime ?? {}))
		playtime[version] = mergeRecord(
			true,
			own.playtime?.[version],
			current.playtime?.[version],
			record,
		);
	if (!sameValue(playtime, current.playtime ?? {})) changes.playtime = playtime;

	const keep = <K extends keyof GameData & keyof AppSettings>(key: K) => {
		if (!sameValue(own[key], merged[key]))
			Object.assign(changes, { [key]: merged[key] });
	};
	keep("modProfiles");
	keep("backupOnChange");
	keep("backupOnExit");
	keep("backupKeep");
	keep("customName");
	keep("note");
	return changes;
};

/** What makes the settings the merged ones: undefined removes one. */
const settingChanges = (
	own: LauncherData["settings"],
	merged: LauncherData["settings"],
): Record<string, string | number | boolean | undefined> =>
	Object.fromEntries(
		[...new Set([...Object.keys(own), ...Object.keys(merged)])]
			.filter((key) => own[key] !== merged[key])
			.map((key) => [key, merged[key]]),
	);

export { gameChanges, settingChanges };
