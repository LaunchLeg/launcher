import { describe, expect, it } from "vitest";
import {
	effectiveArgsMode,
	joinArgs,
	pickedPresetIds,
	presetSections,
	presetsFor,
	registryArgs,
	selectedPresets,
	togglePreset,
	tokenizeArgs,
} from "#lib/launch/options.js";
import type { LibraryEntry, UserPreset } from "#schema/library.js";
import type { Group, PresetDetails } from "#schema/registry.js";

describe("tokenizeArgs", () => {
	it("splits on spaces and keeps quoted parts together", () => {
		expect(tokenizeArgs('-a  "two words" b"c d"e')).toEqual([
			"-a",
			"two words",
			"bc de",
		]);
		expect(tokenizeArgs("   ")).toEqual([]);
	});
});

describe("registryArgs", () => {
	it("takes the entries for every system and the variant, in order", () => {
		expect(
			registryArgs(
				[
					{ value: "-a {installDir}/x" },
					{ value: "-win", os: ["windows"] },
					{ value: "-lin", os: ["linux"] },
				],
				"linux",
				"/my games/g",
			),
		).toEqual(["-a", "/my games/g/x", "-lin"]);
		expect(registryArgs(undefined, "linux", "/g")).toEqual([]);
	});
});

const presets = [
	{ id: "fast", name: "Fast", args: [{ value: "-fast" }] },
	{
		id: "lan",
		name: "LAN",
		args: [{ value: "-lan {installDir}" }],
		os: ["linux"],
	},
	{ id: "lan", name: "LAN again", args: [{ value: "-other" }] },
	{ id: "dx", name: "DX", args: [{ value: "-dx" }], os: ["windows"] },
] as PresetDetails[];

describe("presets", () => {
	it("offers each id once, the first for the variant", () => {
		expect(presetsFor({ presets }, "linux").map((p) => p.name)).toEqual([
			"Fast",
			"LAN",
		]);
		expect(presetsFor({ presets }, "windows").map((p) => p.name)).toEqual([
			"Fast",
			"LAN again",
			"DX",
		]);
		expect(presetsFor({ presets }, undefined)).toEqual([]);
	});

	it("forgets a pick the registry no longer offers", () => {
		expect(selectedPresets({ presets }, [], "linux", ["dx"])).toEqual([]);
	});
});

describe("pickedPresetIds", () => {
	it("reads the list, else the one id the first releases kept", () => {
		const entry = (fields: Partial<LibraryEntry>) => fields as LibraryEntry;
		expect(pickedPresetIds(entry({ launchPresets: ["a"] }))).toEqual(["a"]);
		expect(pickedPresetIds(entry({ launchPreset: "b" }))).toEqual(["b"]);
		expect(
			pickedPresetIds(entry({ launchPreset: "b", launchPresets: [] })),
		).toEqual([]);
		expect(pickedPresetIds(entry({}))).toBeUndefined();
	});
});

describe("selectedPresets", () => {
	const groups = [
		{ id: "display", name: "Display", exclusive: true },
		{ id: "extras", name: "Extras", exclusive: false },
	] as Group[];
	const app = {
		presetGroups: groups,
		presets: [
			{
				id: "win",
				name: "Windowed",
				args: [{ value: "-w" }],
				group: "display",
			},
			{
				id: "full",
				name: "Full",
				args: [{ value: "-f" }],
				group: "display",
				default: true,
			},
			{ id: "fps", name: "FPS", args: [{ value: "-fps" }], group: "extras" },
			{
				id: "log",
				name: "Log",
				args: [{ value: "-log" }],
				group: "extras",
				default: true,
			},
		] as PresetDetails[],
	};
	const mine = [{ id: "user:1", name: "Mine", args: "-mine" }] as UserPreset[];
	const names = (list: { name: string }[]) => list.map((p) => p.name);

	it("uses the defaults until the user picks", () => {
		expect(names(selectedPresets(app, mine, "windows", undefined))).toEqual([
			"Full",
			"Log",
		]);
		expect(selectedPresets(app, mine, "windows", [])).toEqual([]);
	});

	it("keeps one per exclusive group, registry ones before the user's", () => {
		expect(
			names(
				selectedPresets(app, mine, "windows", [
					"user:1",
					"full",
					"win",
					"fps",
					"log",
				]),
			),
		).toEqual(["Windowed", "FPS", "Log", "Mine"]);
	});

	it("lists them under their groups, then the rest, without empty ones", () => {
		const plain = { id: "x", name: "X", group: "gone" } as PresetDetails;
		const sections = (presets: PresetDetails[]) =>
			presetSections({ ...app, presets }, "windows").map(
				({ group, presets }) => [group?.id, presets.map(({ id }) => id)],
			);
		expect(sections([plain, ...app.presets])).toEqual([
			["display", ["win", "full"]],
			["extras", ["fps", "log"]],
			[undefined, ["x"]],
		]);
		expect(sections([app.presets[2]])).toEqual([["extras", ["fps"]]]);
	});

	it("unpicks the others in an exclusive group", () => {
		expect(togglePreset(app, "windows", ["full", "fps"], "win", true)).toEqual([
			"fps",
			"win",
		]);
		expect(togglePreset(app, "windows", ["fps"], "log", true)).toEqual([
			"fps",
			"log",
		]);
		expect(togglePreset(app, "windows", ["fps", "log"], "fps", false)).toEqual([
			"log",
		]);
	});
});

describe("arguments", () => {
	it("joins tokens back so they split the same", () => {
		const tokens = ["-a", "two words", "", "x"];
		expect(joinArgs(tokens)).toBe('-a "two words" "" x');
		expect(tokenizeArgs(joinArgs(tokens))).toEqual(tokens);
	});

	it("treats stored arguments without a mode as replacing", () => {
		expect(effectiveArgsMode("-x", undefined)).toBe("replace");
		expect(effectiveArgsMode("  ", undefined)).toBe("append");
		expect(effectiveArgsMode("-x", "append")).toBe("append");
	});
});
