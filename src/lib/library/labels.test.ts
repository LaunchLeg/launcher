import { describe, expect, it } from "vitest";
import {
	listPlatforms,
	pickPlatforms,
	platformName,
} from "#lib/library/platforms.js";
import { gameTags, hasTag, isKnownTag } from "#lib/library/tags.js";
import { modKind, registrySchema } from "#schema/registry.js";

describe("tags", () => {
	it("lists each tag once, known ones first in their order", () => {
		expect(
			gameTags([
				{ tags: ["Duels", "ONLINE", "coop"] },
				{ tags: ["online", "arena", "duels", "singleplayer"] },
			]),
		).toEqual(["singleplayer", "online", "coop", "arena", "Duels"]);
	});

	it("matches tags whatever their case", () => {
		expect(isKnownTag("Coop")).toBe(true);
		expect(isKnownTag("arena")).toBe(false);
		expect(hasTag([{ tags: ["Arena"] }, {}], "arena")).toBe(true);
		expect(hasTag([{}], "arena")).toBe(false);
	});

	it("drops a repeated tag in the registry and reads it back the same", () => {
		const registry = {
			id: "r",
			name: "R",
			description: "",
			apps: [
				{
					id: "r.game",
					name: "Game",
					tags: ["online", "Online", " Arena ", "arena", "Co-op", "coop"],
					assets: { logo: "l", background: "b", card: "c" },
					launch: { executable: "Game.exe" },
					instances: [{ version: "1.0", tasks: [] }],
				},
			],
		};
		const parsed = registrySchema.parse(registry);
		expect(parsed.apps[0].tags).toEqual(["online", "Arena", "coop"]);
		expect(registrySchema.parse(parsed).apps[0].tags).toEqual([
			"online",
			"Arena",
			"coop",
		]);
	});
});

describe("platforms", () => {
	it("names known platforms and lists each once, known ones first", () => {
		expect(platformName("Switch")).toBe("Nintendo Switch");
		expect(platformName("Amiga")).toBe("Amiga");
		expect(
			listPlatforms([
				{ platform: "Amiga" },
				{ platform: "ps2" },
				{},
				{ platform: "SWITCH" },
				{ platform: "amiga" },
			]),
		).toEqual(["switch", "ps2", "Amiga"]);
	});

	it("offers PC where only some games are for a console", () => {
		expect(platformName("pc")).toBe("PC");
		expect(pickPlatforms([{ platform: "ps2" }, {}])).toEqual(["pc", "ps2"]);
		expect(pickPlatforms([{ platform: "PC" }, {}])).toEqual([]);
		expect(pickPlatforms([{ platform: "ps2" }, { platform: "PS2" }])).toEqual(
			[],
		);
		expect(pickPlatforms([{ platform: "ps3" }, { platform: "ps2" }])).toEqual([
			"ps2",
			"ps3",
		]);
	});
});

describe("mod kinds", () => {
	it("count a mod without a type, or with an unknown one, as a mod", () => {
		expect(modKind({ type: "update" })).toBe("update");
		expect(modKind({ type: "dlc" })).toBe("dlc");
		expect(modKind({})).toBe("mod");
		expect(modKind({ type: "season-pass" })).toBe("mod");
	});
});
