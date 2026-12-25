import { describe, expect, it, vi } from "vitest";
import type { ModRules } from "#lib/mods/core.js";
import type {
	AppDetails,
	InstanceDetails,
	ModDetails,
} from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const {
	addonDownloads,
	addonName,
	addonOn,
	mergeModOptions,
	NO_PICKS,
	offeredAddons,
	toggleAddon,
	toggleAddons,
} = await import("#lib/mods/addons.js");

const files = [
	{ type: "download", source: "https", url: "https://example.com/a.nsp" },
] as ModDetails["tasks"];
const update = {
	id: "update",
	name: "Update",
	type: "update",
	when: "install",
	tasks: [],
	versions: [
		{ id: "1.0", name: "1.0", default: true, tasks: files },
		{ id: "1.2", name: "1.2", tasks: files },
	],
} as ModDetails;
const pack = {
	id: "pack",
	name: "Pack",
	type: "dlc",
	when: "install",
	tasks: files,
	requires: [{ mod: "update", versions: ["1.2"] }],
} as ModDetails;
const loader = {
	id: "loader",
	name: "Loader",
	when: "install",
	tasks: files,
} as ModDetails;
const live = { ...pack, id: "live", when: "launch" } as ModDetails;
const mods = [update, pack, loader, live];
const app = { id: "g", name: "G", mods } as unknown as AppDetails;
const instance = { version: "1", tasks: [] } as unknown as InstanceDetails;

const rules: ModRules = {
	mods,
	exclusive: new Set(),
	required: new Set(),
	os: "windows",
	versionOf: (mod) =>
		(mod.versions?.find((v) => v.default) ?? mod.versions?.[0])?.id,
};
const off = () => false;

describe("addons", () => {
	it("offers the updates and DLC installed with the game", () => {
		expect(
			offeredAddons(app, instance, "windows").map((mod) => mod.id),
		).toEqual(["update", "pack"]);
	});

	it("checking a DLC checks its update at a version it accepts", () => {
		expect(toggleAddon(rules, NO_PICKS, pack, true, off).picks).toEqual({
			changes: { pack: true, update: true },
			versions: { update: "1.2" },
		});
	});

	it("unchecking the update unchecks the DLC that needs it", () => {
		const on = toggleAddon(rules, NO_PICKS, pack, true, off).picks;
		if (!on) throw new Error("refused");
		const picks = toggleAddon(rules, on, update, false, off).picks;
		expect(picks?.changes).toEqual({ pack: false, update: false });
		expect(picks && addonOn(picks, off)(pack)).toBe(false);
	});

	it("starts from what is on in the dialog", () => {
		const isOn = (mod: ModDetails) => mod.id === "update";
		expect(addonOn(NO_PICKS, isOn)(update)).toBe(true);
		expect(toggleAddon(rules, NO_PICKS, update, false, isOn).picks).toEqual({
			changes: { update: false },
			versions: {},
		});
	});

	it("follows the client picked in a required group", () => {
		const clientA = { ...loader, id: "a", group: "client" } as ModDetails;
		const clientB = { ...loader, id: "b", group: "client" } as ModDetails;
		const extra = {
			...pack,
			id: "extra",
			requires: [{ mod: "b" }],
		} as ModDetails;
		const grouped: ModRules = {
			...rules,
			mods: [clientA, clientB, extra],
			exclusive: new Set(["client"]),
			required: new Set(["client"]),
		};
		// A is picked in the dialog: checking the DLC picks B instead
		const picked = (mod: ModDetails) => mod.id === "a";
		const toggled = toggleAddon(grouped, NO_PICKS, extra, true, picked);
		expect(toggled.picks?.changes).toEqual({ extra: true, b: true, a: false });
		// Picking A again leaves out the DLC that needs B
		const back = toggleAddon(
			grouped,
			toggled.picks ?? NO_PICKS,
			clientA,
			true,
			picked,
		);
		expect(back.picks?.changes).toMatchObject({
			a: true,
			b: false,
			extra: false,
		});
	});

	it("is refused by a conflict, naming what stands in the way", () => {
		const rival = {
			...pack,
			id: "rival",
			requires: [],
			conflicts: [{ mod: "update" }],
		} as ModDetails;
		const withRival = { ...rules, mods: [...mods, rival] };
		const isOn = (mod: ModDetails) => mod.id === "update";
		const toggled = toggleAddon(withRival, NO_PICKS, rival, true, isOn);
		expect(toggled.picks).toBeUndefined();
		expect(toggled.blockers.map((mod) => mod.id)).toEqual(["update"]);
	});

	it("counts the downloads of the checked ones, at the versions picked", () => {
		const picks = toggleAddon(rules, NO_PICKS, pack, true, off).picks;
		if (!picks) throw new Error("refused");
		const downloads = addonDownloads(
			offeredAddons(app, instance, "windows"),
			off,
			picks,
			undefined,
			"1",
			"windows",
		);
		expect(downloads.map((d) => d.modId)).toEqual(["update", "pack"]);
		expect(
			addonDownloads(
				offeredAddons(app, instance, "windows"),
				off,
				NO_PICKS,
				undefined,
				"1",
				"windows",
			),
		).toEqual([]);
	});
});

describe("toggleAddons", () => {
	it("checks them all with what they need, and unchecks them", () => {
		const all = toggleAddons(rules, NO_PICKS, [update, pack], true, off);
		expect(all).toEqual({
			changes: { update: true, pack: true },
			versions: { update: "1.2" },
		});
		expect(
			toggleAddons(rules, all, [update, pack], false, off).changes,
		).toEqual({ update: false, pack: false });
	});

	it("keeps the one that is on of those that exclude each other", () => {
		const one = { ...pack, id: "one", group: "g", requires: [] } as ModDetails;
		const two = { ...one, id: "two" } as ModDetails;
		const exclusive = {
			...rules,
			mods: [one, two],
			exclusive: new Set(["g"]),
		};
		expect(
			toggleAddons(exclusive, NO_PICKS, [one, two], true, off).changes,
		).toEqual({ one: true });
	});

	it("gives the same picks when nothing changes", () => {
		expect(toggleAddons(rules, NO_PICKS, [pack], false, off)).toBe(NO_PICKS);
	});
});

describe("addonName", () => {
	it("leaves out the game's name, whatever its case and punctuation", () => {
		const game = "Minecraft: Xbox 360 Edition";
		expect(
			addonName("Minecraft - Xbox 360 Edition - Battle Map Pack 1", game),
		).toBe("Battle Map Pack 1");
		expect(addonName("MINECRAFT Xbox 360 Edition: Festive", game)).toBe(
			"Festive",
		);
	});

	it("keeps a name that is the game's, or goes on without a break", () => {
		expect(
			addonName("Minecraft XBOX 360 Edition", "Minecraft: Xbox 360 Edition"),
		).toBe("Minecraft XBOX 360 Edition");
		expect(addonName("Portal Stories", "Portal")).toBe("Portal Stories");
		expect(addonName("Spider-Man Suit", "Spider")).toBe("Spider-Man Suit");
		expect(addonName("Title Update", "Portal")).toBe("Title Update");
	});
});

describe("mergeModOptions", () => {
	it("keeps what was recorded when nothing was picked", () => {
		const recorded = { a: { source: "web" } };
		expect(mergeModOptions(recorded, {})).toBe(recorded);
		expect(mergeModOptions(undefined, {})).toBeUndefined();
	});

	it("puts the picks over a mod's recorded ones, keeping its others", () => {
		expect(
			mergeModOptions(
				{ a: { source: "web", lang: "en" }, b: { source: "web" } },
				{ a: { source: "torrent" }, c: { source: "steam" } },
			),
		).toEqual({
			a: { source: "torrent", lang: "en" },
			b: { source: "web" },
			c: { source: "steam" },
		});
	});
});
