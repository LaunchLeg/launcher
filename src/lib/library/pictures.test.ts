import { describe, expect, it } from "vitest";
import { smallPicture } from "#lib/library/pictures.js";

const STEAM = "https://shared.akamai.steamstatic.com/store_item_assets/steam";
const GRID = "https://cdn2.steamgriddb.com";

describe("smallPicture", () => {
	it("knows the small copies of Steam and SteamGridDB", () => {
		for (const [large, small] of [
			[
				`${STEAM}/apps/1/ss_ab12.jpg?t=5`,
				`${STEAM}/apps/1/ss_ab12.600x338.jpg?t=5`,
			],
			[
				`${STEAM}/apps/1/cd/ss_ab12.jpg`,
				`${STEAM}/apps/1/cd/ss_ab12.600x338.jpg`,
			],
			[
				`${STEAM}/apps/1/ss_ab12.1920x1080.jpg`,
				`${STEAM}/apps/1/ss_ab12.600x338.jpg`,
			],
			[`${GRID}/grid/ab12.png`, `${GRID}/thumb/ab12.jpg`],
			[`${GRID}/hero/ab12.png`, `${GRID}/hero_thumb/ab12.jpg`],
			[`${GRID}/logo/ab12.png`, `${GRID}/logo_thumb/ab12.png`],
		])
			expect(smallPicture(large)).toBe(small);
	});

	it("leaves every other picture as it is", () => {
		for (const address of [
			`${STEAM}/apps/1/header.jpg`,
			`${STEAM}/apps/1/0000008853.jpg`,
			`${GRID}/thumb/ab12.jpg`,
			"https://steamstatic.com.example/a/ss_ab12.jpg",
			"/launchleg/assets/game/shot.webp",
		])
			expect(smallPicture(address)).toBe(address);
	});
});
