import { describe, expect, it } from "vitest";
import { migrateEntry, migratePlayed } from "#lib/data/migrate.js";
import type { LibraryEntry } from "#schema/library.js";

describe("migrateEntry", () => {
	it("turns baseInstalled into a status", () => {
		expect(migrateEntry({ appId: "a", baseInstalled: true })).toEqual({
			value: { appId: "a", status: "installed" },
			changed: true,
		});
		expect(migrateEntry({ appId: "a", baseInstalled: false })).toEqual({
			value: { appId: "a" },
			changed: true,
		});
	});

	it("takes a launched entry from before baseInstalled as installed", () => {
		expect(migrateEntry({ appId: "a", lastLaunchedAt: "2026" }).value).toEqual({
			appId: "a",
			lastLaunchedAt: "2026",
			status: "installed",
		});
	});

	it("leaves an entry it can't tell about, and a current one, as it is", () => {
		const unsure = { appId: "a" };
		expect(migrateEntry(unsure)).toEqual({ value: unsure, changed: false });
		const current = { appId: "a", status: "incomplete", lastLaunchedAt: "x" };
		expect(migrateEntry(current)).toEqual({ value: current, changed: false });
	});

	it("is the same when run again", () => {
		const once = migrateEntry({ appId: "a", baseInstalled: true }).value;
		expect(migrateEntry(once).changed).toBe(false);
	});
});

describe("migratePlayed", () => {
	const entry = (instanceId: string, over: Partial<LibraryEntry> = {}) =>
		({
			appId: "a",
			instanceId,
			addedAt: "2026-01-01",
			...over,
		}) as LibraryEntry;
	const played = { seconds: 100, launches: 2, lastAt: "2026-12-01" };

	it("moves the app-wide record into the version launched last", () => {
		expect(
			migratePlayed({ played, launchArgs: "-x" }, [
				entry("1", { lastLaunchedAt: "2026-11-01" }),
				entry("2", { lastLaunchedAt: "2026-12-01" }),
			]),
		).toEqual({ launchArgs: "-x", playtime: { "2": played } });
	});

	it("adds it to what that version has", () => {
		expect(
			migratePlayed(
				{
					played,
					playtime: { "1": { seconds: 5, launches: 1, lastAt: "2026-12-05" } },
				},
				[entry("1")],
			),
		).toEqual({
			playtime: { "1": { seconds: 105, launches: 3, lastAt: "2026-12-05" } },
		});
	});

	it("waits for a version to give it to", () => {
		expect(migratePlayed({ played }, [])).toBeUndefined();
		expect(migratePlayed({}, [entry("1")])).toBeUndefined();
	});
});
