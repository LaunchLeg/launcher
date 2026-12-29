import { expect, it } from "vitest";
import { LauncherError } from "#lib/core/errors.js";
import { MAX_ERRORS, noteError, recentErrors } from "#lib/core/recentErrors.js";
import { gameLog } from "#lib/system/logs.js";
import { reportDetails } from "#lib/system/problemReport.js";
import type { LibraryEntry } from "#schema/library.js";
import type { RegistryDetails } from "#schema/registry.js";

const registry = {
	id: "r",
	name: "Mine",
	url: "https://games.example.com/private-path/r.json?key=1",
	apps: [
		{
			id: "a",
			name: "A",
			launch: { executable: "a.exe" },
			instances: [{ version: "1", tasks: [] }],
		},
	],
} as unknown as RegistryDetails;
const entry = (appId: string) =>
	({
		appId,
		instanceId: "1",
		appName: appId.toUpperCase(),
		os: "windows",
		installPath: `C:\\Games\\${appId}`,
		launchArgs: "-join secret-server",
		env: "MY_KEY=hunter2\n\nDEBUG=1",
	}) as LibraryEntry;

it("reports the games, but not what the player typed or whole addresses", () => {
	const details = reportDetails({
		language: "pl",
		settings: { language: "pl" },
		registries: [registry],
		entries: [entry("a"), entry("gone")],
		appSettings: {},
		downloads: [],
		errors: [],
	});
	expect(details.registries).toEqual([
		{ id: "r", name: "Mine", site: "games.example.com", games: 1 },
	]);
	expect(details.games[0]).toMatchObject({
		game: "A",
		registry: "Mine",
		listed: true,
		ownArguments: true,
		ownVariables: ["MY_KEY", "DEBUG"],
		mods: [],
	});
	expect(details.games[1]).toMatchObject({ game: "GONE", listed: false });
	expect(JSON.stringify(details)).not.toMatch(/hunter2|secret|private-path/);
});

it("keeps only the newest errors", () => {
	for (let at = 0; at <= MAX_ERRORS; at++)
		noteError(new LauncherError("errors.unknown", `error ${at}`));
	expect(recentErrors()).toHaveLength(MAX_ERRORS);
	expect(recentErrors()[0]?.message).toBe("error 1");
});

it("names a launch log as the backend does", () => {
	expect(gameLog("my.game", "1.0 beta/2")).toBe("my.game-1.0_beta_2.log");
	expect(gameLog("gra", "wersja ź")).toBe("gra-wersja_ź.log");
	expect(gameLog("game", "версия")).toBe("game-версия.log");
});
