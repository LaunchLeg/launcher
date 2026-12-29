import { describe, expect, it } from "vitest";
import {
	allKept,
	instanceAssetKey,
	registryWithKeptAssets,
	wantedAssets,
} from "#lib/data/registryAssets.js";
import { registrySchema } from "#schema/registry.js";

const registry = registrySchema.parse({
	id: "r",
	name: "R",
	description: "R",
	apps: [
		{
			id: "game.a",
			name: "A",
			assets: {
				logo: "https://cdn.example/a/logo.png",
				card: "/brand/assets/game.a/card.webp",
				background: "https://cdn.example/a/bg.png",
			},
			instances: [
				{
					version: "1.0",
					assets: { background: "https://cdn.example/a/1.png" },
					tasks: [],
				},
				{
					version: "2.0",
					assets: { background: "https://cdn.example/a/2.png" },
					tasks: [],
				},
			],
		},
		{
			id: "game.b",
			name: "B",
			assets: {
				logo: "https://cdn.example/b/logo.png",
				card: "https://cdn.example/b/card.png",
				background: "https://cdn.example/b/bg.png",
			},
			instances: [{ version: "1", tasks: [] }],
		},
	],
});

describe("registry images", () => {
	it("are kept only for installed games and instances", () => {
		const wanted = wantedAssets(
			registry,
			new Map([["game.a", new Set(["2.0"])]]),
		);
		expect(wanted).toEqual([
			{ appId: "game.a", key: "logo", url: "https://cdn.example/a/logo.png" },
			{
				appId: "game.a",
				key: "background",
				url: "https://cdn.example/a/bg.png",
			},
			{
				appId: "game.a",
				key: instanceAssetKey("2.0", "background"),
				url: "https://cdn.example/a/2.png",
			},
		]);
		expect(instanceAssetKey("2.0", "background")).toBe(
			"instance_2_2e_0_background",
		);
	});

	it("are none when nothing is installed", () => {
		expect(wantedAssets(registry, new Map())).toEqual([]);
		expect(wantedAssets(registry, new Map([["game.b", new Set()]]))).toEqual(
			[],
		);
	});

	it("are left out when their address isn't https, and the others are kept", () => {
		const mixed = structuredClone(registry);
		mixed.apps[1].assets.card = "http://cdn.example/b/card.png";
		const wanted = wantedAssets(mixed, new Map([["game.b", new Set(["1"])]]));
		expect(wanted.map(({ key }) => key)).toEqual(["logo", "background"]);
		expect(allKept(wanted, { "game.b": { logo: "asset://logo" } })).toBe(false);
		expect(
			allKept(wanted, {
				"game.b": { logo: "asset://logo", background: "asset://bg" },
			}),
		).toBe(true);
	});

	it("show from their kept files where there are some", () => {
		const shown = registryWithKeptAssets(registry, {
			"game.a": {
				logo: "asset://logo",
				[instanceAssetKey("1.0", "background")]: "asset://1",
			},
		});
		const [a, b] = shown.apps;
		expect(a?.assets.logo).toBe("asset://logo");
		expect(a?.assets.background).toBe("https://cdn.example/a/bg.png");
		expect(a?.instances[0]?.assets?.background).toBe("asset://1");
		expect(a?.instances[1]?.assets?.background).toBe(
			"https://cdn.example/a/2.png",
		);
		expect(b).toBe(registry.apps[1]);
		// The registry itself keeps the addresses
		expect(registry.apps[0]?.assets.logo).toBe(
			"https://cdn.example/a/logo.png",
		);
	});
});
