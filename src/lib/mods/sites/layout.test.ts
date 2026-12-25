import { describe, expect, it } from "vitest";
import { placeFiles } from "#lib/mods/sites/layout.js";
import type { ModLayout } from "#schema/library.js";

const rule = (
	route: string,
	place: ModLayout["rules"][number]["place"],
	extensions: string[] = [],
	isDefault = false,
) => ({ route, place, extensions, default: isDefault });

// As Thunderstore has them for most games
const BEPINEX = [
	rule("BepInEx/plugins", "own", [".dll"], true),
	rule("BepInEx/core", "own"),
	rule("BepInEx/patchers", "own"),
	rule("BepInEx/monomod", "own", [".mm.dll"]),
	rule("BepInEx/config", "player"),
];

const placed = (files: string[], layout: ModLayout) =>
	Object.fromEntries(
		placeFiles(files, layout).map(({ from, to, once }) => [
			from,
			once ? `${to} (once)` : to,
		]),
	);

describe("where a package's files go", () => {
	it("goes by the folder a file is in, then by its extension", () => {
		expect(
			placed(
				[
					"BepInEx/plugins/Sub/Big.dll",
					"Plugins/other.txt",
					"loose/Small.dll",
					"Patch.mm.dll",
					"config/big.cfg",
					"assets.bundle",
					"icon.png",
				],
				{ name: "A-Big", rules: BEPINEX },
			),
		).toEqual({
			"BepInEx/plugins/Sub/Big.dll": "BepInEx/plugins/A-Big/Sub/Big.dll",
			"Plugins/other.txt": "BepInEx/plugins/A-Big/other.txt",
			"loose/Small.dll": "BepInEx/plugins/A-Big/Small.dll",
			"Patch.mm.dll": "BepInEx/monomod/A-Big/Patch.mm.dll",
			"config/big.cfg": "BepInEx/config/big.cfg (once)",
			"assets.bundle": "BepInEx/plugins/A-Big/assets.bundle",
			"icon.png": "BepInEx/plugins/A-Big/icon.png",
		});
	});

	it("keeps the folders of a package where the loader looks into them", () => {
		expect(
			placed(["Sub/Mod.dll", "UserData/x/a.json"], {
				name: "A-Mod",
				rules: [rule("Mods", "own-tree", [], true), rule("UserData", "own")],
			}),
		).toEqual({
			"Sub/Mod.dll": "Mods/A-Mod/Sub/Mod.dll",
			"UserData/x/a.json": "UserData/A-Mod/x/a.json",
		});
	});

	it("leaves out what only describes the package in a shared folder", () => {
		expect(
			placed(["Mod.dll", "README.md", "icon.png"], {
				name: "A-Mod",
				rules: [rule("Mods", "shared", [".dll"], true)],
			}),
		).toEqual({ "Mod.dll": "Mods/Mod.dll" });
	});

	it("puts a loader's folder in the game's, settings only once", () => {
		expect(
			placed(
				[
					"BepInExPack/winhttp.dll",
					"BepInExPack/BepInEx/config/BepInEx.cfg",
					"README.md",
				],
				{ name: "BepInEx-BepInExPack", root: "BepInExPack", rules: BEPINEX },
			),
		).toEqual({
			"BepInExPack/winhttp.dll": "winhttp.dll",
			"BepInExPack/BepInEx/config/BepInEx.cfg":
				"BepInEx/config/BepInEx.cfg (once)",
		});
		expect(
			placed(["version.dll", "icon.png"], { name: "L", root: "", rules: [] }),
		).toEqual({ "version.dll": "version.dll" });
	});

	it("puts a package whole in the folder the registry names", () => {
		expect(
			placed(["a/b.lua"], { name: "A-Mod", folder: "Mods", rules: [] }),
		).toEqual({ "a/b.lua": "Mods/A-Mod/a/b.lua" });
	});
});
