import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryEntry } from "#schema/library.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-fs", () => ({
	exists: vi.fn(async () => true),
	readDir: vi.fn(async () => []),
}));

const { invoke } = await import("@tauri-apps/api/core");
const { exists, readDir } = await import("@tauri-apps/plugin-fs");
const { deleteUnfinished, isFreshFolder, isUnfinished } = await import(
	"#lib/instance/unfinished.js"
);

const entry = (over: Partial<LibraryEntry> = {}) =>
	({
		appId: "game",
		instanceId: "1",
		installPath: "/g",
		createdFolder: true,
		...over,
	}) as LibraryEntry;

beforeEach(() => {
	vi.mocked(invoke).mockReset();
});

describe("isUnfinished", () => {
	it("is a first install into a folder of its own", () => {
		expect(isUnfinished([entry()], "/g")).toBe(true);
		expect(isUnfinished([entry()], "/other")).toBe(false);
	});

	it("is never a folder with more than the download in it", () => {
		// Something was there before, as in an imported game's folder
		expect(isUnfinished([entry({ createdFolder: undefined })], "/g")).toBe(
			false,
		);
		// Installed or played: saves and mods may be there
		expect(isUnfinished([entry({ status: "installed" })], "/g")).toBe(false);
		expect(isUnfinished([entry({ lastLaunchedAt: "2026" })], "/g")).toBe(false);
		// Another game uses it too
		expect(isUnfinished([entry(), entry({ appId: "b" })], "/g")).toBe(false);
	});
});

describe("isFreshFolder", () => {
	it("is missing or empty, and not one that can't be read", async () => {
		expect(await isFreshFolder("/g")).toBe(true);
		vi.mocked(exists).mockResolvedValueOnce(false);
		expect(await isFreshFolder("/g")).toBe(true);
		vi.mocked(readDir).mockResolvedValueOnce([
			{ name: "a", isDirectory: false, isFile: true, isSymlink: false },
		]);
		expect(await isFreshFolder("/g")).toBe(false);
		vi.mocked(exists).mockRejectedValueOnce(new Error("not allowed"));
		expect(await isFreshFolder("/g")).toBe(false);
	});
});

describe("deleteUnfinished", () => {
	it("deletes the files, then the entry, trying a locked file again", async () => {
		const removeEntry = vi.fn(async () => {});
		vi.mocked(invoke)
			.mockRejectedValueOnce("errors.launcher.uninstall_failed")
			.mockResolvedValue(true);
		await deleteUnfinished(
			[entry(), entry({ appId: "b", installPath: "/b" })],
			"/g",
			{ getEntry: () => entry(), removeEntry },
			[0],
		);
		expect(invoke).toHaveBeenCalledTimes(2);
		expect(invoke).toHaveBeenLastCalledWith("uninstall_instance", {
			installDir: "/g",
			executable: "",
			force: true,
			keep: ["/b"],
			appId: "game",
		});
		expect(removeEntry).toHaveBeenCalledWith("game", "1");
	});

	it("leaves an install alone that finished meanwhile", async () => {
		const removeEntry = vi.fn(async () => {});
		await deleteUnfinished([entry()], "/g", {
			getEntry: () => entry({ status: "installed" }),
			removeEntry,
		});
		expect(invoke).not.toHaveBeenCalled();
		expect(removeEntry).not.toHaveBeenCalled();
	});

	it("keeps the entry when the files stay", async () => {
		const removeEntry = vi.fn(async () => {});
		vi.mocked(invoke).mockRejectedValue("errors.launcher.uninstall_protected");
		await expect(
			deleteUnfinished(
				[entry()],
				"/g",
				{ getEntry: () => entry(), removeEntry },
				[0],
			),
		).rejects.toMatchObject({ key: "errors.launcher.uninstall_protected" });
		expect(invoke).toHaveBeenCalledTimes(1);
		expect(removeEntry).not.toHaveBeenCalled();
	});
});
