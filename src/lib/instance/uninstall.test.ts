import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails } from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
// The real one reads the preferences store, which needs the app
vi.mock("#lib/instance/dirs.js", async () => {
	const { invoke } = await import("@tauri-apps/api/core");
	return {
		uninstallInstance: (
			installDir: string,
			executable: string,
			{
				force = false,
				keep = [],
				appId,
			}: { force?: boolean; keep?: string[]; appId?: string } = {},
		) =>
			invoke("uninstall_instance", {
				installDir,
				executable,
				force,
				keep,
				appId,
			}),
	};
});
vi.mock("#lib/system/shortcuts.js", () => ({
	removeShortcuts: vi.fn(async () => {}),
}));

const { invoke } = await import("@tauri-apps/api/core");
const { removeShortcuts } = await import("#lib/system/shortcuts.js");
const { replacedEntries, switchVersion, uninstallEntry } = await import(
	"#lib/instance/uninstall.js"
);
type SwitchDeps = import("#lib/instance/uninstall.js").SwitchDeps;

const app = {
	id: "game",
	name: "Game",
	singleInstance: true,
	keep: ["saves/"],
	launch: { executable: { windows: "Game.exe" } },
	instances: [{ version: "1.0" }, { version: "2.0" }],
} as unknown as AppDetails;

const entry = (instanceId: string, installPath: string, appId = "game") =>
	({ appId, instanceId, installPath, os: "windows" }) as LibraryEntry;

const old = entry("1.0", "C:/Games/game/1.0");
const other = entry("1.0", "C:/Games/other", "other");
const entries = [old, other];

beforeEach(() => {
	vi.mocked(invoke).mockReset();
	vi.mocked(invoke).mockResolvedValue(true);
	vi.mocked(removeShortcuts).mockClear();
});

describe("replacedEntries", () => {
	it("lists the app's other installed instances with singleInstance", () => {
		expect(replacedEntries(app, entries, "2.0")).toEqual([old]);
		expect(replacedEntries(app, entries, "1.0")).toEqual([]);
		expect(
			replacedEntries({ ...app, singleInstance: false }, entries, "2.0"),
		).toEqual([]);
	});
});

describe("uninstallEntry", () => {
	it("deletes the folder, but none holding another entry's, and forgets it", async () => {
		const removeEntry = vi.fn(async () => {});
		await uninstallEntry(app, old, { entries, removeEntry });
		expect(invoke).toHaveBeenCalledWith("uninstall_instance", {
			installDir: "C:/Games/game/1.0",
			executable: "Game.exe",
			force: false,
			keep: ["C:/Games/other"],
			appId: "game",
		});
		expect(removeEntry).toHaveBeenCalledWith("game", "1.0");
		expect(removeShortcuts).toHaveBeenCalled();
	});

	it("changes nothing when the folder is refused", async () => {
		vi.mocked(invoke).mockRejectedValue("errors.launcher.uninstall_not_game");
		const removeEntry = vi.fn(async () => {});
		await expect(
			uninstallEntry(app, old, { entries, removeEntry }),
		).rejects.toBeDefined();
		expect(removeEntry).not.toHaveBeenCalled();
	});
});

describe("switchVersion", () => {
	const deps = (more: Partial<SwitchDeps> = {}): SwitchDeps => ({
		entries,
		removeEntry: vi.fn(async () => {}),
		busy: () => false,
		blockedByRunningGame: vi.fn(async () => false),
		carry: vi.fn(async () => ["saves/1.sav"]),
		hasGame: vi.fn(async () => true),
		...more,
	});

	it("carries the kept files, then uninstalls the old version", async () => {
		const using = deps();
		await expect(
			switchVersion(app, [old], "C:/Games/game/2.0", using),
		).resolves.toEqual(["saves/1.sav"]);
		expect(using.carry).toHaveBeenCalledWith(
			"C:/Games/game/1.0",
			"C:/Games/game/2.0",
			["saves/"],
		);
		expect(invoke).toHaveBeenCalledWith("uninstall_instance", {
			installDir: "C:/Games/game/1.0",
			executable: "Game.exe",
			force: false,
			keep: ["C:/Games/other", "C:/Games/game/2.0"],
			appId: "game",
		});
		expect(using.removeEntry).toHaveBeenCalledWith("game", "1.0");
	});

	it("deletes nothing when the saves can't be backed up", async () => {
		const using = deps({ backupSaves: vi.fn(async () => Promise.reject("x")) });
		await expect(
			switchVersion(app, [old], "C:/Games/game/2.0", using),
		).rejects.toBe("x");
		expect(using.carry).not.toHaveBeenCalled();
		expect(invoke).not.toHaveBeenCalled();
	});

	it("deletes nothing when the files can't be carried", async () => {
		const using = deps({ carry: vi.fn(async () => Promise.reject("x")) });
		await expect(
			switchVersion(app, [old], "C:/Games/game/2.0", using),
		).rejects.toBe("x");
		expect(invoke).not.toHaveBeenCalled();
	});

	it("stops before anything for a running game, a busy folder or the same folder", async () => {
		const running = deps({ blockedByRunningGame: vi.fn(async () => true) });
		await expect(
			switchVersion(app, [old], "C:/Games/game/2.0", running),
		).resolves.toBeUndefined();
		await expect(
			switchVersion(
				app,
				[old],
				"C:/Games/game/2.0",
				deps({ hasGame: vi.fn(async () => false) }),
			),
		).rejects.toMatchObject({
			key: "errors.launcher.switch_not_game",
			params: { version: "1.0" },
		});
		await expect(
			switchVersion(
				app,
				[old],
				"C:/Games/game/2.0",
				deps({ busy: () => true }),
			),
		).rejects.toMatchObject({ key: "errors.launcher.switch_busy" });
		await expect(
			switchVersion(app, [old], "c:\\games\\game\\1.0\\new", deps()),
		).rejects.toMatchObject({ key: "errors.launcher.switch_same_folder" });
		expect(invoke).not.toHaveBeenCalled();
		expect(running.carry).not.toHaveBeenCalled();
	});
});
