/*
 * The hours downloads may run in ("Download only between"): local times of
 * the day, which may cross midnight. Pure, so it can be tried with any time.
 */

/** Local times as "HH:MM", as a time field gives them. */
interface DownloadHours {
	from: string;
	to: string;
}

const DAY = 24 * 60;

/** Minutes since midnight of an "HH:MM"; undefined when it is not one. */
const minutesOf = (time: string): number | undefined => {
	const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
	return match ? Number(match[1]) * 60 + Number(match[2]) : undefined;
};

const isTime = (time: unknown): time is string =>
	typeof time === "string" && minutesOf(time) !== undefined;

/**
 * Whether downloads may run at `now`: from the first time on, until the
 * second. The same time twice is the whole day, and so are hours that can't
 * be read: a download never waits for a time that never comes.
 */
const isOpen = ({ from, to }: DownloadHours, now: Date): boolean => {
	const start = minutesOf(from);
	const end = minutesOf(to);
	if (start === undefined || end === undefined || start === end) return true;
	const at = now.getHours() * 60 + now.getMinutes();
	return start < end ? at >= start && at < end : at >= start || at < end;
};

/** Milliseconds from `now` until isOpen changes; undefined when it never does. */
const untilChange = (hours: DownloadHours, now: Date): number | undefined => {
	const start = minutesOf(hours.from);
	const end = minutesOf(hours.to);
	if (start === undefined || end === undefined || start === end)
		return undefined;
	const next = isOpen(hours, now) ? end : start;
	const at = now.getHours() * 60 + now.getMinutes();
	const minutes = (next - at + DAY) % DAY || DAY;
	return minutes * 60_000 - now.getSeconds() * 1000 - now.getMilliseconds();
};

export type { DownloadHours };
export { isOpen, isTime, minutesOf, untilChange };
