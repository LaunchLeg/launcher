import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const { invoke } = await import("@tauri-apps/api/core");
const {
	hasModsSection,
	localModRemovePatterns,
	newLocalMod,
	reinstallLocalMods,
	usableLocalModsOf,
	withLocalMod,
	withoutLocalMod,
} = await import("#lib/mods/local.js");

import type { LibraryEntry } from "#schema/library.js";

describe("user's mods", () => {
	it("makes new mods off, with a local id and a trimmed target", () => {
		const mod = newLocalMod(" Skins ", { kind: "zip", path: "C:/s.zip" }, " ");
		expect(mod.id).toMatch(/^local:/);
		expect(mod).toMatchObject({ name: "Skins", enabled: false, files: [] });
		expect(mod.target).toBeUndefined();
	});

	it("adds, replaces and forgets mods by id", () => {
		const a = newLocalMod("A", { kind: "file" });
		const b = newLocalMod("B", { kind: "folder" });
		let entry = withLocalMod(undefined, a);
		entry = withLocalMod(entry, b);
		entry = withLocalMod(entry, { ...a, enabled: true });
		expect(entry.localMods?.map((m) => [m.name, m.enabled])).toEqual([
			["A", true],
			["B", false],
		]);
		expect(withoutLocalMod(entry, a.id).localMods?.map((m) => m.name)).toEqual([
			"B",
		]);
	});

	it("uses none of the user's mods when the brand blocks them, but keeps them", () => {
		const entry = withLocalMod(undefined, newLocalMod("A", { kind: "file" }));
		expect(usableLocalModsOf(entry, true)).toHaveLength(1);
		expect(usableLocalModsOf(entry, false)).toEqual([]);
		expect(entry.localMods).toHaveLength(1);
	});

	it("shows the Mods section for registry mods, or custom ones when allowed", () => {
		const section = (
			registryMods: number,
			inLibrary: boolean,
			customMods: boolean,
		) => hasModsSection({ registryMods, inLibrary, customMods });
		expect(section(2, false, false)).toBe(true);
		expect(section(0, true, true)).toBe(true);
		expect(section(0, true, false)).toBe(false);
		expect(section(0, false, true)).toBe(false);
	});

	it("removes exactly the files written, never as patterns", () => {
		expect(localModRemovePatterns(["regex:x", "./a/b.txt"])).toEqual([
			"./regex:x",
			"./a/b.txt",
		]);
	});

	it("copies the mods that are on again and records their files", async () => {
		const on = { ...newLocalMod("On", { kind: "file" }), enabled: true };
		const off = newLocalMod("Off", { kind: "file" });
		let entry = {
			...withLocalMod(withLocalMod(undefined, on), off),
		} as LibraryEntry;
		vi.mocked(invoke).mockResolvedValueOnce(["Mods/on.dll"]);
		await reinstallLocalMods(
			{ appId: "app", instanceId: "1" },
			"/g",
			() => entry,
			async (change) => {
				entry = { ...entry, ...change };
			},
		);
		expect(invoke).toHaveBeenCalledTimes(1);
		expect(invoke).toHaveBeenCalledWith("install_local_mod", {
			dir: "/g",
			appId: "app",
			instanceId: "1",
			localId: on.id,
			target: null,
			placed: null,
		});
		expect(entry.localMods?.find((m) => m.id === on.id)?.files).toEqual([
			"Mods/on.dll",
		]);
	});
});
