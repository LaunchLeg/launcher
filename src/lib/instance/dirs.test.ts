import { describe, expect, it, vi } from "vitest";
import type { LibraryEntry } from "#schema/library.js";

vi.mock("@tauri-apps/api/path", () => ({
	join: vi.fn(async (...parts: string[]) => parts.join("/")),
}));
vi.mock("#lib/settings/preferences.js", () => ({
	getStorage: vi.fn(async () => "/s"),
}));
vi.mock("#lib/core/errors.js", () => ({
	invokeCommand: vi.fn(),
	LauncherError: Error,
}));

const { appInstallDir, instanceInstallDir, toolGamesDir } = await import(
	"#lib/instance/dirs.js"
);

describe("install folders", () => {
	it("put a tool's games into its Games folder, next to it", async () => {
		expect(await toolGamesDir("r.eden")).toBe("/s/r.eden/Games");
		expect(
			await toolGamesDir("r.eden", { defaultInstallPath: "/d/eden" }),
		).toBe("/d/eden/Games");
		expect(await toolGamesDir("r.eden", { gamesPath: "/g" })).toBe("/g");
		expect(
			await instanceInstallDir(
				"r.game",
				"1.0",
				undefined,
				undefined,
				undefined,
				{ dir: "/s/r.eden/Games", required: true },
			),
		).toBe("/s/r.eden/Games/r.game/1.0");
	});

	it("take the user's choice for a game, but not where its tool requires its games folder", async () => {
		const settings = { defaultInstallPath: "/mine" };
		expect(await appInstallDir("r.game", settings)).toBe("/mine");
		expect(await instanceInstallDir("r.game", "1.0", settings)).toBe(
			"/mine/1.0",
		);
		const games = { dir: "/g", required: true };
		expect(await appInstallDir("r.game", settings, null, games)).toBe(
			"/g/r.game",
		);
		const any = { dir: "/g", required: false };
		expect(await appInstallDir("r.game", settings, null, any)).toBe("/mine");
		expect(await appInstallDir("r.game", undefined, null, any)).toBe(
			"/g/r.game",
		);
		expect(await appInstallDir("r.game")).toBe("/s/r.game");
	});

	it("leave an installed game where it is", async () => {
		const entry = { installPath: "/old/game" } as LibraryEntry;
		expect(
			await instanceInstallDir("r.game", "1.0", undefined, entry, null, {
				dir: "/g",
				required: true,
			}),
		).toBe("/old/game");
	});
});
