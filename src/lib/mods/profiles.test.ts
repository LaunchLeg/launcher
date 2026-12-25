import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const { modRules } = await import("#lib/mods/core.js");
const {
	allOffDraft,
	currentSelection,
	newProfile,
	profileCode,
	profileDraft,
	profileFile,
	readProfile,
} = await import("#lib/mods/profiles.js");

import type { LibraryEntry, LocalMod } from "#schema/library.js";
import type { ModProfileData } from "#schema/modProfile.js";
import type {
	AppDetails,
	InstanceDetails,
	ModDetails,
} from "#schema/registry.js";

const task = (url: string) => ({ type: "download", source: "https", url });
const mod = (id: string, more: object = {}): ModDetails =>
	({
		when: "install",
		id,
		name: id.toUpperCase(),
		tasks: [task(`https://x.test/${id}.dll`)],
		...more,
	}) as unknown as ModDetails;

const versioned = mod("v", {
	versions: [
		{ id: "1", name: "1", default: true },
		{ id: "2", name: "2" },
	],
	settings: [
		{
			id: "fps",
			name: "FPS",
			type: "number",
			min: 30,
			max: 240,
			default: 60,
			targets: [{ type: "env", name: "FPS" }],
		},
	],
});

const entryWith = (more: Partial<LibraryEntry> = {}) =>
	({ appId: "g", instanceId: "1", installPath: "/g", ...more }) as LibraryEntry;

const local = (more: Partial<LocalMod> = {}): LocalMod => ({
	id: "local:1",
	name: "Mine",
	source: { kind: "zip", path: "C:/Users/me/secret/mine.zip" },
	files: ["Mods/mine.dll"],
	enabled: true,
	addedAt: "2026-01-01T00:00:00.000Z",
	...more,
});

const use = (
	data: ModProfileData,
	mods: ModDetails[],
	entry = entryWith(),
	localMods: LocalMod[] = [],
	app: Partial<AppDetails> = {},
	instance: Partial<InstanceDetails> = {},
) =>
	profileDraft(data, {
		mods,
		localMods,
		entry,
		os: "windows",
		rules: modRules(
			{ mods, ...app } as AppDetails,
			instance as InstanceDetails,
			"windows",
			() => undefined,
			mods,
		),
	});

describe("sharing a mod profile", () => {
	const data = currentSelection(
		[mod("a"), versioned],
		[
			local(),
			local({
				id: "local:2",
				name: "Web",
				source: { kind: "url", url: "https://x.test/w.zip" },
			}),
			local({
				id: "local:3",
				name: "Private",
				source: { kind: "url", url: "https://me:pw@x.test/w.zip" },
			}),
		],
		entryWith({
			mods: { a: true, v: true },
			modVersions: { v: "2" },
			modSettings: { v: { fps: 120 } },
			modOrder: ["v", "a"],
		}),
		"windows",
	);
	const profile = newProfile("  Fast  ", data);

	it("holds the selection, but no paths, files or passwords", () => {
		expect(data).toEqual({
			mods: {
				a: { on: true },
				v: { on: true, version: "2", settings: { fps: 120 } },
			},
			order: ["v", "a"],
			custom: [
				{ name: "Mine", on: true },
				{ name: "Web", on: true, url: "https://x.test/w.zip" },
				{ name: "Private", on: true },
			],
		});
		expect(profileFile("g", profile)).not.toMatch(/secret|mine\.dll|pw/);
	});

	it("comes back from a file and a code", async () => {
		for (const text of [
			profileFile("g", profile),
			`\uFEFF${profileFile("g", profile)}`,
			await profileCode("g", profile),
			`  ${(await profileCode("g", profile)).replace(/(.{40})/g, "$1\n")} `,
		]) {
			const read = await readProfile("g", text);
			expect(read.name).toBe("Fast");
			expect(read.data).toEqual(data);
			expect(read.id).not.toBe(profile.id);
		}
		expect(await profileCode("g", profile)).toMatch(/^MODS1-[\w-]+$/);
	});

	it("refuses another game's", async () => {
		await expect(
			readProfile("other", profileFile("g", profile)),
		).rejects.toMatchObject({ key: "errors.mod_profile.other_game" });
	});

	it("refuses what isn't one", async () => {
		const good = JSON.parse(profileFile("g", profile));
		const code = await profileCode("g", profile);
		const bad = [
			"",
			"hello",
			"[]",
			"MODS1-",
			"MODS1-****",
			code.slice(0, -12),
			...[
				{ ...good, format: "other" },
				{ ...good, version: 2 },
				{ ...good, name: "" },
				{ ...good, name: "two\nlines" },
				{ ...good, name: "x".repeat(101) },
				{ ...good, mods: [] },
				{ ...good, mods: { a: { on: "yes" } } },
				{ ...good, mods: { a: { on: true, settings: { s: { a: 1 } } } } },
				{ ...good, custom: [{ name: "x", on: true, url: "http://x.test" }] },
				{ ...good, custom: [{ name: "x", on: true, url: "file:///c:/x" }] },
				{ ...good, custom: [{ name: "x", on: true, url: "https://a@x.test" }] },
				{ ...good, order: ["x".repeat(300)] },
				{ ...good, order: ["a\nb"] },
			].map((value) => JSON.stringify(value)),
		];
		for (const text of bad)
			await expect(readProfile("g", text), text).rejects.toMatchObject({
				key: "errors.mod_profile.invalid",
			});
	});

	it("doesn't unpack a code without end", async () => {
		const packed = new Uint8Array(
			await new Response(
				new Blob([" ".repeat(20 * 1024 * 1024)])
					.stream()
					.pipeThrough(new CompressionStream("deflate-raw")),
			).arrayBuffer(),
		);
		const code = btoa(
			Array.from(packed, (byte) => String.fromCharCode(byte)).join(""),
		);
		await expect(readProfile("g", `MODS1-${code}`)).rejects.toMatchObject({
			key: "errors.mod_profile.invalid",
		});
	});

	it("keeps only what a custom mod's entry may say", async () => {
		const read = await readProfile(
			"g",
			JSON.stringify({
				...JSON.parse(profileFile("g", profile)),
				custom: [{ name: "x", on: true, path: "C:/x", files: ["y"] }],
				run: "calc.exe",
			}),
		);
		expect(read.data.custom).toEqual([{ name: "x", on: true }]);
		expect(read.data).not.toHaveProperty("run");
	});
});

describe("using a mod profile", () => {
	it("fills the draft and leaves mods it doesn't name", () => {
		const { draft, issues } = use(
			{
				mods: {
					a: { on: false },
					v: { on: true, version: "2", settings: { fps: 90 } },
				},
				order: ["v", "a"],
			},
			[mod("a"), versioned, mod("z")],
			entryWith({ mods: { a: true, z: true } }),
		);
		expect(draft).toEqual({
			"on:a": false,
			"on:v": true,
			"version:v": "2",
			"set:v/fps": 90,
			"order:": "v\na\nz",
		});
		expect(issues).toEqual([]);
	});

	it("lists what isn't offered and never uses a value that doesn't fit", () => {
		for (const fps of [1000, "90; calc", true]) {
			const { draft, issues } = use(
				{
					mods: {
						gone: { on: true },
						off: { on: false },
						v: { on: true, version: "9", settings: { fps, other: 1 } },
					},
				},
				[versioned],
			);
			expect(draft).not.toHaveProperty("on:gone");
			expect(draft).not.toHaveProperty("version:v");
			expect(draft).not.toHaveProperty("set:v/other");
			expect(draft["set:v/fps"]).toBe("");
			expect(issues.map((issue) => issue.kind)).toEqual([
				"missing",
				"version",
				"setting",
			]);
		}
	});

	it("keeps to conflicts, needs and required groups", () => {
		const conflicting = [mod("a", { conflicts: [{ mod: "b" }] }), mod("b")];
		const both = use(
			{ mods: { a: { on: true }, b: { on: true } } },
			conflicting,
		);
		expect([both.draft["on:a"], both.draft["on:b"]].filter(Boolean)).toEqual([
			true,
		]);
		expect(both.issues).toHaveLength(1);

		const needs = use({ mods: { a: { on: true }, b: { on: false } } }, [
			mod("a", { requires: [{ mod: "b" }] }),
			mod("b"),
		]);
		expect(needs.draft["on:a"]).toBe(false);
		expect(needs.issues).toEqual([{ kind: "unusable", name: "A" }]);
	});

	it("finds custom mods by address or name and lists the others", () => {
		const { draft, issues } = use(
			{
				mods: {},
				custom: [
					{ name: "Renamed", on: false, url: "https://x.test/w.zip" },
					{ name: "Mine", on: true },
					{ name: "Theirs", on: true, url: "https://y.test/t.zip" },
				],
			},
			[],
			entryWith(),
			[
				local({ enabled: false }),
				local({
					id: "local:2",
					name: "Web",
					source: { kind: "url", url: "https://x.test/w.zip" },
				}),
			],
		);
		expect(draft).toMatchObject({
			"local:local:1": true,
			"local:local:2": false,
		});
		expect(issues).toEqual([
			{ kind: "custom", name: "Theirs", url: "https://y.test/t.zip" },
		]);
	});
});

describe("turning all mods off", () => {
	const mods = [
		mod("a"),
		mod("loader", { group: "client" }),
		mod("base"),
		mod("other", { group: "client" }),
		mod("dlc", { type: "dlc" }),
		mod("dlcFix", { type: "dlc", requires: [{ mod: "a" }] }),
	];
	const loader = mods[1];
	loader.requires = [{ mod: "base" }];
	const rules = (required: string[]) => ({
		...modRules(
			{ mods } as unknown as AppDetails,
			{} as InstanceDetails,
			"windows",
			() => undefined,
			mods,
		),
		required: new Set(required),
	});
	const entry = entryWith({ mods: { a: true, loader: true, base: true } });

	it("leaves DLC that needs none of them", () => {
		expect(
			Object.keys(allOffDraft(mods, [local()], entry, rules([]))).sort(),
		).toEqual([
			"local:local:1",
			"on:a",
			"on:base",
			"on:dlcFix",
			"on:loader",
			"on:other",
		]);
	});

	it("leaves the mod a required group needs, and what that needs", () => {
		const off = allOffDraft(mods, [], entry, rules(["client"]));
		expect(off).not.toHaveProperty("on:loader");
		expect(off).not.toHaveProperty("on:base");
		expect(off["on:a"]).toBe(false);
	});
});
