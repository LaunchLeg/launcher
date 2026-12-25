import { describe, expect, it } from "vitest";
import { instanceSteps } from "#lib/instance/choices.js";
import {
	argv,
	envRecord,
	resolveLaunchOptions,
	userLaunchInputs,
} from "#lib/launch/resolve.js";
import {
	candidateExecutables,
	enabledMods,
	instanceExecutable,
	modDownloads,
	modLaunches,
	modRules,
	modSettingsRun,
	modSteps,
	pickModVersion,
	toggleMod,
	unmetGroups,
} from "#lib/mods/core.js";
import { modChoices, modVersion, settingTasks } from "#lib/mods/parts.js";
import { isPatchStep } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import { registrySchema } from "#schema/registry.js";

// docs/examples/mods-test-registry.json, as the launcher reads it: what the
// docs show has to do what they say
const sources = import.meta.glob<string>(
	"../../../docs/examples/mods-test-registry.json",
	{ query: "?raw", import: "default", eager: true },
);
const registry = registrySchema.parse(
	JSON.parse(Object.values(sources)[0] ?? "{}"),
);
const app = registry.apps[0];
const instance = app.instances[0];
const entryOf = (more: Partial<LibraryEntry> = {}) =>
	({
		appId: app.id,
		instanceId: instance.version,
		appName: app.name,
		os: "windows",
		installPath: "/g",
		...more,
	}) as LibraryEntry;

describe("the example registry", () => {
	it("starts the client of the required group that is on", () => {
		expect(candidateExecutables(app, instance, "windows")).toEqual([
			"Game.exe",
			"ClientA.exe",
			"ClientB.exe",
		]);
		const entry = entryOf();
		expect(instanceExecutable(app, instance, entry, "windows")).toBe(
			"ClientA.exe",
		);
		expect(unmetGroups(app, instance, entry, "windows")).toEqual([]);

		const b = entryOf({ mods: { "client-b": true, "client-a": false } });
		expect(instanceExecutable(app, instance, b, "windows")).toBe("ClientB.exe");
		const none = entryOf({ mods: { "client-a": false } });
		expect(
			unmetGroups(app, instance, none, "windows").map((g) => g.id),
		).toEqual(["client"]);
	});

	it("switches clients rather than turning the last one off", () => {
		const mods = enabledMods(app, instance, entryOf(), "windows");
		const [a, b] = ["client-a", "client-b"].map(
			(id) => app.mods?.find((m) => m.id === id) ?? expect.fail(id),
		);
		const rules = modRules(app, instance, "windows", () => undefined);
		const wanted = (mod: { id: string }) => mods.some((m) => m.id === mod.id);
		expect(toggleMod(rules, a, false, wanted).required).toBeDefined();
		const on = toggleMod(rules, b, true, wanted);
		expect(on.changes).toEqual({ "client-b": true, "client-a": false });
	});

	it("picks the version the HUD needs, and turns it off on going back", () => {
		const [tweaks, hud] = ["tweaks", "tweaks-hud"].map(
			(id) => app.mods?.find((m) => m.id === id) ?? expect.fail(id),
		);
		const entry = entryOf({
			mods: { tweaks: true },
			modVersions: { tweaks: "1" },
		});
		const rules = modRules(
			app,
			instance,
			"windows",
			(mod) => modVersion(mod, entry, "windows")?.id,
		);
		const wanted = (mod: { id: string }) => mod.id === "tweaks";
		expect(toggleMod(rules, hud, true, wanted)).toEqual({
			changes: { "tweaks-hud": true },
			versions: { tweaks: "2" },
			blockers: [],
		});
		const on = (mod: { id: string }) =>
			mod.id === "tweaks" || mod.id === "tweaks-hud";
		const atTwo = modRules(app, instance, "windows", () => "2");
		expect(pickModVersion(atTwo, tweaks, "1", on).changes).toEqual({
			"tweaks-hud": false,
		});
	});

	it("launches with the default preset, the version and the settings", () => {
		const entry = entryOf({
			mods: { tweaks: true },
			modSettings: { tweaks: { mode: "pretty", vsync: true, fps: 120 } },
		});
		const resolved = resolveLaunchOptions({
			app,
			instance,
			os: "windows",
			installDir: "/g",
			mods: modLaunches(
				enabledMods(app, instance, entry, "windows"),
				entry,
				"windows",
				"/g",
			),
			user: userLaunchInputs({}, entry),
		});
		expect(argv(resolved)).toEqual([
			"-console",
			"-low",
			"-mode",
			"pretty",
			"-shaders",
		]);
		expect(envRecord(resolved)).toMatchObject({
			TEST_REGISTRY: "1",
			QUALITY: "low",
			TWEAKS_VERSION: "2",
			VSYNC: "1",
		});

		// Version 1 brings its own arguments instead
		const v1 = { ...entry, modVersions: { tweaks: "1" } };
		const withV1 = resolveLaunchOptions({
			app,
			instance,
			os: "windows",
			installDir: "/g",
			mods: modLaunches(
				enabledMods(app, instance, v1, "windows"),
				v1,
				"windows",
				"/g",
			),
		});
		expect(argv(withV1)).toContain("-tweaks1");
		expect(envRecord(withV1).TWEAKS_VERSION).toBeUndefined();
	});

	it("writes only the settings the user set to config files", () => {
		const tweaks = app.mods?.find((m) => m.id === "tweaks") ?? expect.fail();
		expect(settingTasks(tweaks, entryOf(), "windows")).toEqual([]);
		const entry = entryOf({ modSettings: { tweaks: { fps: 120 } } });
		expect(settingTasks(tweaks, entry, "windows")).toEqual([
			{
				type: "patch",
				kind: "ini",
				file: "cfg/game.ini",
				set: [{ path: ["Video", "FPS"], value: 120 }],
				create: true,
			},
		]);
		expect(modSettingsRun(tweaks, entry, "windows")?.id).toBe(
			"mod:tweaks:settings",
		);
	});

	it("offers the tweaks' second source with version 2.0 only", () => {
		const tweaks = app.mods?.find((m) => m.id === "tweaks") ?? expect.fail();
		const offered = (entry: LibraryEntry) =>
			modChoices(tweaks, modVersion(tweaks, entry, "windows"), "windows")
				.find((c) => c.id === "source")
				?.options.map((o) => o.id);
		const urls = (entry: LibraryEntry) =>
			modDownloads([tweaks], entry, instance.version, "/g", "windows").map(
				(d) => (d.download as { url: string }).url,
			);
		expect(offered(entryOf())).toEqual(["raw", "github"]);
		expect(urls(entryOf())).toEqual([
			"https://raw.githubusercontent.com/github/gitignore/main/Rust.gitignore",
		]);
		const github = entryOf({ modChoices: { tweaks: { source: "github" } } });
		expect(urls(github)).toEqual([
			"https://github.com/github/gitignore/raw/main/Rust.gitignore",
		]);
		// Version 1.0 is only on one, whatever was picked
		const one = entryOf({
			modVersions: { tweaks: "1" },
			modChoices: { tweaks: { source: "github" } },
		});
		expect(offered(one)).toEqual(["raw"]);
		expect(urls(one)).toEqual([
			"https://raw.githubusercontent.com/github/gitignore/main/Node.gitignore",
		]);
	});

	it("runs the instance's patch task between its two files", () => {
		const steps = instanceSteps(
			app,
			instance,
			{
				appId: app.id,
				instanceId: instance.version,
				installDir: "/g",
				os: "windows",
			},
			undefined,
		);
		expect(
			steps.map((step) =>
				isPatchStep(step)
					? [step.patch.id, step.patch.when]
					: [(step.download as { path?: string }).path],
			),
		).toEqual([["base/readme.txt"], ["task:1", "install"], ["base/linux.txt"]]);
	});

	it("runs the tweaks' version task before the mod's, after their files", () => {
		const tweaks = app.mods?.find((m) => m.id === "tweaks") ?? expect.fail();
		const steps = modSteps([tweaks], undefined, {
			appId: app.id,
			instanceId: instance.version,
			installDir: "/g",
			os: "windows",
		});
		expect(
			steps.map((step) =>
				isPatchStep(step)
					? step.patch.tasks.map((t) => (t as { set?: unknown }).set)
					: (step.download as { path?: string }).path,
			),
		).toEqual([
			"tweaks/v2.txt",
			[[{ path: ["v2"], value: true }], [{ path: ["enabled"], value: true }]],
		]);
	});
});
