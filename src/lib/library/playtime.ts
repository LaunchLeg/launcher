import type { AppSettings, PlayRecord } from "#schema/library.js";

/*
 * How much a game was played. The backend counts while a game runs
 * (src-tauri/src/launch/playtime.rs) and the running provider adds it up per
 * version in the app's library file (AppSettings.playtime).
 */

/** Something to add to a game's record. */
interface Played {
	// Seconds played since the last report
	seconds?: number;
	// It was started from the launcher
	launched?: boolean;
	at?: Date;
}

/** A date as the player's calendar has it: "2026-12-23". */
const dayKey = (date: Date): string =>
	[
		String(date.getFullYear()).padStart(4, "0"),
		String(date.getMonth() + 1).padStart(2, "0"),
		String(date.getDate()).padStart(2, "0"),
	].join("-");

const withPlayed = (
	record: PlayRecord | undefined,
	{ seconds = 0, launched = false, at = new Date() }: Played,
): PlayRecord => ({
	seconds: (record?.seconds ?? 0) + Math.max(0, seconds),
	launches: (record?.launches ?? 0) + (launched ? 1 : 0),
	lastAt: at.toISOString(),
	...(seconds > 0
		? { days: addDays(record?.days, { [dayKey(at)]: seconds }) }
		: record?.days && { days: record.days }),
});

type Days = NonNullable<PlayRecord["days"]>;

const addDays = (a: Days | undefined, b: Days | undefined): Days => {
	const sum = { ...a };
	for (const [day, seconds] of Object.entries(b ?? {}))
		sum[day] = (sum[day] ?? 0) + seconds;
	return sum;
};

const later = (a: string | undefined, b: string | undefined) =>
	!a ? b : !b ? a : Date.parse(b) > Date.parse(a) ? b : a;

/** Two records as one: the time and launches of both, the later date. */
const mergePlayed = (
	a: PlayRecord | undefined,
	b: PlayRecord | undefined,
): PlayRecord | undefined =>
	!a || !b
		? (a ?? b)
		: {
				seconds: a.seconds + b.seconds,
				launches: a.launches + b.launches,
				lastAt: later(a.lastAt, b.lastAt),
				...((a.days || b.days) && { days: addDays(a.days, b.days) }),
			};

/** The last `count` days up to `now`, oldest first, played or not. */
const recentDays = (
	days: Days | undefined,
	count: number,
	now = new Date(),
): { day: string; date: Date; seconds: number }[] =>
	Array.from({ length: count }, (_, index) => {
		// Noon, so a day the clock changes on is not skipped
		const date = new Date(
			now.getFullYear(),
			now.getMonth(),
			now.getDate() - (count - 1 - index),
			12,
		);
		const day = dayKey(date);
		return { day, date, seconds: days?.[day] ?? 0 };
	});

/** How much one version of the game was played. */
const instancePlayed = (
	settings: AppSettings | undefined,
	instanceId: string,
): PlayRecord | undefined => settings?.playtime?.[instanceId];

/**
 * How much the game was played over all its versions, uninstalled ones and
 * an older release's record included.
 */
const appPlayed = (settings: AppSettings | undefined): PlayRecord | undefined =>
	Object.values(settings?.playtime ?? {}).reduce<PlayRecord | undefined>(
		mergePlayed,
		settings?.played,
	);

// Below this there is nothing worth showing
const MINUTE = 60;
const HOUR = 60 * MINUTE;

/**
 * Time played in the display language: "35 min", "2.5 hr", "140 hr".
 * Undefined under a minute.
 */
const playTimeText = (
	seconds: number | undefined,
	language: string | undefined,
): string | undefined => {
	if (!seconds || seconds < MINUTE) return undefined;
	const inHours = seconds >= HOUR;
	const value = seconds / (inHours ? HOUR : MINUTE);
	return new Intl.NumberFormat(language, {
		style: "unit",
		unit: inHours ? "hour" : "minute",
		unitDisplay: "short",
		// One decimal while it says something; never rounded up
		maximumFractionDigits: inHours && value < 10 ? 1 : 0,
		roundingMode: "floor",
	} as Intl.NumberFormatOptions).format(value);
};

export type { Played };
export {
	appPlayed,
	dayKey,
	instancePlayed,
	later,
	mergePlayed,
	playTimeText,
	recentDays,
	withPlayed,
};
