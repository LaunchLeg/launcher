import { beforeEach, describe, expect, it, vi } from "vitest";

const saved = new Map<string, unknown>();

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/api/path", () => ({
	homeDir: vi.fn(async () => "/home"),
	join: vi.fn(async (...parts: string[]) => parts.join("/")),
}));
vi.mock("@tauri-apps/plugin-store", () => ({
	load: vi.fn(async () => ({
		get: async (key: string) => saved.get(key),
		set: async (key: string, value: unknown) => {
			saved.set(key, value);
		},
		has: async (key: string) => saved.has(key),
		save: async () => {},
		delete: async (key: string) => saved.delete(key),
	})),
}));
vi.stubGlobal("localStorage", { getItem: () => null, removeItem: () => {} });

const { invoke } = await import("@tauri-apps/api/core");
const {
	getCheckUpdates,
	getGameStartAction,
	getRegistryRefresh,
	setGameStartAction,
	setRegistryRefresh,
} = await import("#lib/settings/preferences.js");
const { hideWhilePlaying, restoreAfterGame } = await import(
	"#lib/launch/window.js"
);

beforeEach(() => {
	saved.clear();
	vi.mocked(invoke).mockClear();
});

describe("when a game starts", () => {
	it("does nothing until changed, and when what was saved is unknown", async () => {
		expect(await getGameStartAction()).toBe("none");
		saved.set("gameStart", "close");
		expect(await getGameStartAction()).toBe("none");
		await hideWhilePlaying({ dir: "/g", executable: "game.exe" });
		expect(invoke).not.toHaveBeenCalled();
	});

	it("minimizes, or hides to the tray, as set, for the backend to watch the game", async () => {
		await setGameStartAction("minimize");
		await hideWhilePlaying({ dir: "/g", executable: "game.exe" });
		expect(invoke).toHaveBeenLastCalledWith("hide_main", {
			toTray: false,
			dir: "/g",
			executable: "game.exe",
			file: null,
		});
		await setGameStartAction("tray");
		await hideWhilePlaying({ dir: "/g", executable: "game.exe" });
		expect(invoke).toHaveBeenLastCalledWith(
			"hide_main",
			expect.objectContaining({ toTray: true }),
		);
	});
});

describe("after a game", () => {
	it("brings the window back only when it was moved, once", async () => {
		// Moved by the tests before: back first
		await restoreAfterGame();
		vi.mocked(invoke).mockClear();
		await restoreAfterGame();
		expect(invoke).not.toHaveBeenCalled();
		await setGameStartAction("minimize");
		await hideWhilePlaying({ dir: "/g", executable: "game.exe" });
		await restoreAfterGame();
		await restoreAfterGame();
		expect(
			vi.mocked(invoke).mock.calls.filter(([name]) => name === "restore_main"),
		).toHaveLength(1);
	});
});

describe("smaller launcher settings", () => {
	it("check for updates unless turned off", async () => {
		expect(await getCheckUpdates()).toBe(true);
		saved.set("checkUpdates", false);
		expect(await getCheckUpdates()).toBe(false);
	});

	it("refresh registries at the brand's interval until set", async () => {
		expect(await getRegistryRefresh()).toBeUndefined();
		await setRegistryRefresh(0);
		expect(await getRegistryRefresh()).toBe(0);
		saved.set("registryRefresh", -5);
		expect(await getRegistryRefresh()).toBeUndefined();
		await setRegistryRefresh(undefined);
		expect(saved.has("registryRefresh")).toBe(false);
	});
});
