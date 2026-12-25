import { describe, expect, it } from "vitest";
import {
	argv,
	envRecord,
	type LaunchInputs,
	resolveLaunchOptions,
} from "#lib/launch/resolve.js";
import type { Group, PresetDetails } from "#schema/registry.js";

const app = {
	launch: {
		args: [{ value: "-registry" }],
		steam: { appId: 700330 },
		env: [
			{ name: "R", value: "app" },
			{ name: "PATHS", value: "{installDir}/a" },
			{ name: "WIN", value: "1", os: ["windows"] },
		],
	},
	presetGroups: [
		{ id: "display", name: "Display", exclusive: true },
	] as Group[],
	presets: [
		{ id: "win", name: "Windowed", args: [{ value: "-w" }], group: "display" },
		{
			id: "hud",
			name: "HUD",
			env: [{ name: "PATHS", value: "{installDir}/hud", append: ":" }],
		},
	] as PresetDetails[],
};

const inputs = (more: Partial<LaunchInputs> = {}): LaunchInputs => ({
	app,
	instance: { launch: { env: [{ name: "R", value: "instance" }] } },
	os: "linux",
	installDir: "/g",
	...more,
});

describe("arguments", () => {
	it("keeps what launching did before for stored arguments", () => {
		const run = (user: LaunchInputs["user"]) =>
			argv(resolveLaunchOptions(inputs({ user })));
		expect(run({})).toEqual(["-registry"]);
		expect(run({ appArgs: "-app" })).toEqual(["-app"]);
		expect(run({ appArgs: "-app", args: "-mine" })).toEqual(["-mine"]);
		expect(run({ appArgs: "-app", args: "  " })).toEqual(["-app"]);
	});

	it("adds or replaces per layer", () => {
		const run = (user: LaunchInputs["user"]) =>
			argv(resolveLaunchOptions(inputs({ user })));
		expect(run({ args: "-mine", argsMode: "append" })).toEqual([
			"-registry",
			"-mine",
		]);
		expect(
			run({
				appArgs: "-app",
				appArgsMode: "append",
				args: "-mine",
				argsMode: "append",
			}),
		).toEqual(["-registry", "-app", "-mine"]);
		expect(run({ args: "", argsMode: "replace" })).toEqual([]);
	});

	it("puts the instance's after the app's, and replaces both with the user's", () => {
		const instance = {
			launch: { args: [{ value: "-beta" }, { value: "-w", os: ["windows"] }] },
		};
		const run = (user: LaunchInputs["user"]) =>
			resolveLaunchOptions(
				inputs({ instance: instance as LaunchInputs["instance"], user }),
			);
		const appended = run({ args: "-mine", argsMode: "append" });
		expect(argv(appended)).toEqual(["-registry", "-beta", "-mine"]);
		expect(appended.args.map((a) => a.source.kind)).toEqual([
			"app",
			"instance",
			"instance-user",
		]);
		expect(argv(run({ appArgs: "-app", appArgsMode: "replace" }))).toEqual([
			"-app",
		]);
	});

	it("puts presets, then mods, then a link's, each tagged", () => {
		const resolved = resolveLaunchOptions(
			inputs({
				user: {
					presetIds: ["win", "user:1"],
					userPresets: [{ id: "user:1", name: "Mine", args: '-x "a b"' }],
				},
				mods: [
					{
						id: "m",
						name: "M",
						parts: [
							{ args: [{ value: "-mod {installDir}" }] },
							{ part: "FPS", argv: ["-fps", "60 hz"] },
							{ args: [{ value: "-win", os: ["windows"] }] },
						],
					},
				],
				linkArgs: ["+connect"],
			}),
		);
		expect(argv(resolved)).toEqual([
			"-registry",
			"-w",
			"-x",
			"a b",
			"-mod",
			"/g",
			"-fps",
			"60 hz",
			"+connect",
		]);
		expect(resolved.args.map((a) => a.source.kind)).toEqual([
			"app",
			"preset",
			"preset",
			"preset",
			"mod",
			"mod",
			"mod",
			"mod",
			"link",
		]);
		expect(resolved.args[6]?.source).toEqual({
			kind: "mod",
			id: "m",
			name: "M",
			part: "FPS",
		});
	});
});

describe("variables", () => {
	it("takes an instance's Steam app id over the app's", () => {
		const steam = (instance: LaunchInputs["instance"]) =>
			envRecord(resolveLaunchOptions(inputs({ instance }))).SteamAppId;
		expect(steam({})).toBe("700330");
		expect(steam({ launch: { steam: { appId: 480 } } })).toBe("480");
		// A runtime alone leaves the app's id
		expect(steam({ launch: { steam: { runtime: "sniper" } } })).toBe("700330");
	});

	it("layers Steam, registry, presets, mods, then the user's", () => {
		const resolved = resolveLaunchOptions(
			inputs({
				user: {
					presetIds: ["hud", "user:1"],
					userPresets: [{ id: "user:1", name: "Mine", env: "U=preset" }],
					appEnv: "SteamAppId=1\nU=app",
					env: "R=mine",
				},
				mods: [
					{
						id: "m",
						name: "M",
						parts: [{ env: [{ name: "PATHS", value: "/m", append: ":" }] }],
					},
				],
			}),
		);
		expect(envRecord(resolved)).toEqual({
			SteamAppId: "1",
			SteamGameId: "700330",
			R: "mine",
			PATHS: "/g/a:/g/hud:/m",
			U: "app",
		});
		const r = resolved.env.find((v) => v.name === "R");
		expect(r?.sources).toEqual([{ kind: "instance-user" }]);
		expect(r?.overridden.map((o) => [o.value, o.source.kind])).toEqual([
			["app", "app"],
			["instance", "instance"],
		]);
		const paths = resolved.env.find((v) => v.name === "PATHS");
		expect(paths?.sources.map((s) => s.kind)).toEqual(["app", "preset", "mod"]);
	});

	it("skips invalid names and other variants, and Steam ids without an app id", () => {
		expect(
			envRecord(
				resolveLaunchOptions({
					app: { launch: { env: [{ name: "bad name", value: "x" }] } },
					instance: {},
					os: "linux",
					installDir: "/g",
				}),
			),
		).toEqual({});
	});

	it("treats append on an unset variable as a plain value", () => {
		expect(
			envRecord(
				resolveLaunchOptions({
					app: { launch: { env: [{ name: "A", value: "v", append: ";" }] } },
					instance: {},
					os: "windows",
					installDir: "C:\\g",
				}),
			),
		).toEqual({ A: "v" });
	});
});
