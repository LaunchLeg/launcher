import { describe, expect, it, vi } from "vitest";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails } from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("#lib/instance/dirs.js", () => ({ uninstallInstance: vi.fn() }));
vi.mock("#lib/system/shortcuts.js", () => ({ removeShortcuts: vi.fn() }));

const { backsUpOnChange, savesRequest } = await import(
	"#lib/instance/saves.js"
);

const app = {
	id: "game",
	name: "Game",
	launch: { executable: { windows: "bin/Game.exe", linux: "game" } },
	saves: [
		{ base: "documents", path: "Game", os: ["windows"] },
		{ base: "config", path: "game", os: ["linux"] },
		{ base: "desktop", path: "x" },
		{ path: "saves" },
	],
	instances: [
		{ version: "1.0" },
		{ version: "2.0", saves: [{ base: "home", path: ".game" }] },
		{ version: "3.0", saves: [] },
	],
} as unknown as AppDetails;

const entry = (instanceId: string, os = "windows") =>
	({
		appId: "game",
		instanceId,
		installPath: "/games/game",
		os,
	}) as LibraryEntry;

describe("savesRequest", () => {
	it("has the installed files' locations, without unknown bases", () => {
		expect(savesRequest(app, entry("1.0"), {})).toMatchObject({
			installDir: "/games/game",
			executable: "bin/Game.exe",
			variant: "windows",
			saves: [
				{ base: "documents", path: "Game" },
				{ base: "install", path: "saves" },
			],
		});
		expect(savesRequest(app, entry("1.0", "linux"), {})?.saves[0]).toEqual({
			base: "config",
			path: "game",
		});
	});

	it("takes an instance's own list, over the player's folder", () => {
		const request = savesRequest(app, entry("2.0"), { savesFolder: "/mine" });
		expect(request?.saves).toEqual([{ base: "home", path: ".game" }]);
		expect(request?.folder).toBeUndefined();
	});

	it("takes the player's folder when the registry has none", () => {
		expect(savesRequest(app, entry("3.0"), {})).toBeUndefined();
		expect(
			savesRequest(app, entry("3.0"), { savesFolder: "/mine" }),
		).toMatchObject({ saves: [], folder: "/mine" });
		const chosen = { savesFolder: "/mine", savesFiles: ["/a.sav"] };
		expect(savesRequest(app, entry("3.0"), chosen)?.files).toEqual(["/a.sav"]);
		expect(savesRequest(app, entry("2.0"), chosen)?.files).toBeUndefined();
	});
});

it("backs up before changes unless turned off", () => {
	expect(backsUpOnChange({})).toBe(true);
	expect(backsUpOnChange({ backupOnChange: false })).toBe(false);
});
