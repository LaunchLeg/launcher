import { describe, expect, it } from "vitest";
import {
	choiceKey,
	localKey,
	ORDER_KEY,
	onKey,
	savedDraft,
	settingKey,
	shownSetting,
	sortChanges,
	versionKey,
} from "#lib/mods/draft.js";
import type { LibraryEntry, LocalMod } from "#schema/library.js";
import type { KnownSetting, ModDetails } from "#schema/registry.js";

const fps = {
	type: "number",
	id: "fps",
	name: "FPS",
	default: 60,
	targets: [{ type: "env", name: "FPS" }],
} as KnownSetting;
const mod = {
	id: "m",
	name: "M",
	when: "install",
	tasks: [],
	versions: [
		{ id: "1", name: "1" },
		{ id: "2", name: "2", default: true },
	],
	settings: [fps],
} as unknown as ModDetails;
const local = {
	id: "local:x",
	name: "X",
	source: { kind: "file" },
	files: [],
	enabled: true,
} as LocalMod;
const entry = {
	mods: { m: true },
	modSettings: { m: { fps: 144 } },
} as unknown as LibraryEntry;

describe("mods draft", () => {
	it("holds what is stored, by key", () => {
		expect(savedDraft([mod], [local], entry, "windows")).toEqual({
			[onKey("m")]: true,
			[versionKey("m")]: "2",
			[settingKey("m", "fps")]: 144,
			[localKey("local:x")]: true,
			[ORDER_KEY]: "m\nlocal:x",
		});
		// Unset settings are blank, so a reset to blank changes nothing
		expect(savedDraft([mod], [], undefined, "windows")).toMatchObject({
			[settingKey("m", "fps")]: "",
		});
	});

	it("shows the default for a blank value", () => {
		expect(shownSetting(fps, "")).toBe(60);
		expect(shownSetting(fps, undefined)).toBe(60);
		expect(shownSetting(fps, 90)).toBe(90);
	});

	it("sorts changes by kind, a blank setting forgetting it", () => {
		expect(
			sortChanges(
				{
					[onKey("m")]: false,
					[versionKey("m")]: "1",
					[settingKey("m", "fps")]: "",
					[settingKey("m", "other")]: true,
					[localKey("local:x")]: false,
					[onKey("gone")]: true,
				},
				[mod],
				[local],
			),
		).toEqual({
			on: [{ mod, on: false }],
			versions: [{ mod, version: "1" }],
			choices: [],
			settings: [{ mod, values: { fps: undefined, other: true } }],
			local: [{ mod: local, on: false }],
		});
	});

	it("holds the options picked in a mod's choices, and sorts a change of them", () => {
		const choice = (url: string, option: string) => ({
			type: "choice",
			id: "source",
			name: "Source",
			options: [
				{
					id: option,
					name: option,
					tasks: [{ type: "download", source: "https", url }],
				},
			],
		});
		const mirrored = {
			id: "a",
			name: "A",
			when: "install",
			tasks: [choice("https://x/a.zip", "github")],
			versions: [
				{ id: "1", name: "1" },
				{ id: "2", name: "2", tasks: [choice("https://y/a.zip", "mirror")] },
			],
		} as unknown as ModDetails;
		const saved = (entry?: Partial<LibraryEntry>) =>
			savedDraft([mirrored], [], entry as LibraryEntry, "windows")[
				choiceKey("a", "source")
			];
		// Nothing picked, or a pick the registry dropped: blank, the default
		expect(saved()).toBe("");
		expect(saved({ modChoices: { a: { source: "old" } } })).toBe("");
		// A pick the version installed doesn't offer is kept, as another
		// version picked in the draft may offer it
		expect(
			saved({
				modVersions: { a: "1" },
				modChoices: { a: { source: "mirror" } },
			}),
		).toBe("mirror");
		// A mod without choices has no key
		expect(
			Object.keys(savedDraft([mod], [], undefined, "windows")),
		).not.toContain(choiceKey("m", "source"));
		expect(
			sortChanges(
				{
					[choiceKey("a", "source")]: "mirror",
					[choiceKey("m", "source")]: "",
				},
				[mirrored, mod],
				[],
			).choices,
		).toEqual([{ mod: mirrored, choices: { source: "mirror" } }]);
	});
});
