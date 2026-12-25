import { describe, expect, it } from "vitest";
import {
	appPlayed,
	dayKey,
	mergePlayed,
	playTimeText,
	recentDays,
	withPlayed,
} from "#lib/library/playtime.js";

describe("withPlayed", () => {
	const at = new Date("2026-12-16T12:00:00.000Z");

	it("adds a launch and the time played to what was there", () => {
		const started = withPlayed(undefined, { launched: true, at });
		expect(started).toEqual({
			seconds: 0,
			launches: 1,
			lastAt: "2026-12-16T12:00:00.000Z",
		});
		expect(withPlayed(started, { seconds: 60, at })).toEqual({
			seconds: 60,
			launches: 1,
			lastAt: "2026-12-16T12:00:00.000Z",
			days: { [dayKey(at)]: 60 },
		});
	});

	it("counts each of the player's days apart", () => {
		const evening = new Date(2026, 11, 31, 23, 59);
		const night = new Date(2027, 0, 1, 0, 5);
		const first = withPlayed(undefined, { seconds: 30, at: evening });
		const both = withPlayed(first, { seconds: 60, at: night });
		expect(both.days).toEqual({ "2026-12-31": 30, "2027-01-01": 60 });
		// A launch alone adds no day, and loses none
		expect(withPlayed(both, { launched: true, at: night }).days).toEqual(
			both.days,
		);
		expect(mergePlayed(first, both)?.days).toEqual({
			"2026-12-31": 60,
			"2027-01-01": 60,
		});
		expect(
			recentDays(both.days, 3, night).map(({ day, seconds }) => [day, seconds]),
		).toEqual([
			["2026-12-30", 0],
			["2026-12-31", 30],
			["2027-01-01", 60],
		]);
	});
});

describe("playTimeText", () => {
	it("reads in minutes, then hours", () => {
		expect(playTimeText(undefined, "en")).toBeUndefined();
		expect(playTimeText(59, "en")).toBeUndefined();
		expect(playTimeText(35 * 60 + 59, "en")).toBe("35 min");
		expect(playTimeText(2.59 * 3600, "en")).toBe("2.5 hr");
		expect(playTimeText(140.9 * 3600, "en")).toBe("140 hr");
	});

	it("follows the display language", () => {
		expect(playTimeText(2.5 * 3600, "pl")).toMatch(/^2,5\sgodz\.$/);
	});
});

describe("appPlayed", () => {
	it("adds up every version and an older release's record", () => {
		expect(
			appPlayed({
				played: { seconds: 10, launches: 1, lastAt: "2026-11-01T00:00:00Z" },
				playtime: {
					"1": { seconds: 20, launches: 2, lastAt: "2026-12-01T00:00:00Z" },
					"2": { seconds: 30, launches: 3 },
				},
			}),
		).toEqual({ seconds: 60, launches: 6, lastAt: "2026-12-01T00:00:00Z" });
		expect(appPlayed({})).toBeUndefined();
	});
});
