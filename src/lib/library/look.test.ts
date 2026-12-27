import { expect, it } from "vitest";
import { customLooks, listedName, withLook } from "#lib/library/look.js";
import type { AppDetails } from "#schema/registry.js";

const app: AppDetails = {
	id: "a",
	name: "Alpha",
	assets: { logo: "/l", background: "/b", card: "/c" },
	instances: [
		{ version: "1", tasks: [], assets: { background: "/own" } },
		{ version: "2", tasks: [] },
	],
};

it("shows the player's name and pictures, and keeps the registry's name", () => {
	const looks = customLooks(
		{
			a: { customName: "Mine", customBackground: "bg.png" },
			b: { note: "Only a note" },
		},
		(appId, file) => `${appId}/${file}`,
	);
	expect(Object.keys(looks)).toEqual(["a"]);
	const shown = withLook(app, looks.a);
	expect(shown).toMatchObject({
		name: "Mine",
		assets: { logo: "/l", background: "a/bg.png", card: "/c" },
	});
	expect(shown.instances[0]?.assets?.background).toBe("a/bg.png");
	expect(shown.instances[1]?.assets).toBeUndefined();
	expect(listedName(shown)).toBe("Alpha");
	expect(withLook(app, undefined)).toBe(app);
	expect(listedName(app)).toBe("Alpha");
});
