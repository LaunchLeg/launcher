import { describe, expect, it } from "vitest";
import { libraryEntrySchema } from "#schema/library.js";

describe("libraryEntrySchema", () => {
	it("still reads an entry that kept the registry's downloads, and drops them", () => {
		const entry = libraryEntrySchema.parse({
			appId: "game",
			instanceId: "1.0",
			appName: "Game",
			// What older builds kept, in a format the registry no longer has
			downloads: [{ source: "steam", appId: 1, depotId: 2, manifestId: "3" }],
			installPath: "/games/game/1.0",
			launchArgs: "-windowed",
			addedAt: "2026-01-01T00:00:00.000Z",
		});
		expect(entry).not.toHaveProperty("downloads");
		expect(entry.launchArgs).toBe("-windowed");
		expect(entry.installPath).toBe("/games/game/1.0");
	});

	it("drops the picks of download alternatives, keeping the rest", () => {
		const entry = libraryEntrySchema.parse({
			appId: "game",
			instanceId: "1.0",
			appName: "Game",
			installPath: "/games/game/1.0",
			addedAt: "2026-01-01T00:00:00.000Z",
			// What builds before choices kept
			alternative: "torrent",
			modAlternatives: { tweaks: "mirror" },
			modVersions: { tweaks: "2" },
		});
		expect(entry).not.toHaveProperty("alternative");
		expect(entry).not.toHaveProperty("modAlternatives");
		expect(entry.choices).toBeUndefined();
		expect(entry.modVersions).toEqual({ tweaks: "2" });
	});

	it("reads picks that no longer have the right shape as none", () => {
		const entry = libraryEntrySchema.parse({
			appId: "game",
			instanceId: "1.0",
			appName: "Game",
			installPath: "/games/game/1.0",
			addedAt: "2026-01-01T00:00:00.000Z",
			choices: "torrent",
			modChoices: { tweaks: "mirror" },
		});
		expect(entry.choices).toBeUndefined();
		expect(entry.modChoices).toBeUndefined();
	});
});
