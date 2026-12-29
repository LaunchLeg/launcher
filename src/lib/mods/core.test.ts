import { beforeEach, describe, expect, it, vi } from "vitest";
import { cancelledError } from "#lib/download/cancel.js";
import {
	availableMods,
	candidateExecutables,
	conflictsWith,
	dependentsOf,
	enabledMods,
	installMods,
	instanceExecutable,
	isModEnabled,
	type ModRules,
	modDownloads,
	pickModVersion,
	removeModFiles,
	requirementsOf,
	resolveMods,
	sortByRequirements,
	toggleMod,
	unmetGroups,
} from "#lib/mods/core.js";
import { isPatchStep, type JobInput } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const { invoke } = await import("@tauri-apps/api/core");

import type {
	AppDetails,
	InstanceDetails,
	ModDetails,
	ModRef,
} from "#schema/registry.js";

// As the registry reads it: requires and conflicts may name a mod by id
type Refs = { requires?: (string | ModRef)[]; conflicts?: (string | ModRef)[] };
const asRefs = (refs: (string | ModRef)[] | undefined) =>
	refs?.map((ref) => (typeof ref === "string" ? { mod: ref } : ref));
const mod = (
	id: string,
	extra: Omit<Partial<ModDetails>, keyof Refs> & Refs = {},
): ModDetails => ({
	id,
	name: id.toUpperCase(),
	when: "install",
	tasks: [],
	...extra,
	requires: asRefs(extra.requires),
	conflicts: asRefs(extra.conflicts),
});
const ids = (mods: ModDetails[]) => mods.map((m) => m.id);

// loader <- plugin <- addon; other conflicts with loader
const loader = mod("loader");
const plugin = mod("plugin", { requires: ["loader"] });
const addon = mod("addon", { requires: ["plugin"] });
const other = mod("other", { conflicts: ["loader"] });
const all = [addon, plugin, loader, other];
// The rules between `mods`, each at the version `versions` names (else its
// default, else its first)
const rulesOf = (
	mods: ModDetails[],
	exclusive: string[] = [],
	required: string[] = [],
	versions: Record<string, string> = {},
): ModRules => ({
	mods,
	exclusive: new Set(exclusive),
	required: new Set(required),
	os: "windows",
	versionOf: (mod) =>
		versions[mod.id] ??
		(mod.versions?.find((v) => v.default) ?? mod.versions?.[0])?.id,
});
const plain = rulesOf(all);

describe("requirements", () => {
	it("follows requirements through other mods", () => {
		expect(ids(requirementsOf(addon, all))).toEqual(["plugin", "loader"]);
		expect(ids(dependentsOf(loader, all))).toEqual(["addon", "plugin"]);
	});

	it("survives cycles, self references and unknown ids", () => {
		const a = mod("a", { requires: ["b", "a", "missing"] });
		const b = mod("b", { requires: ["a"] });
		expect(ids(requirementsOf(a, [a, b]))).toEqual(["b"]);
		expect(ids(sortByRequirements([a, b]))).toEqual(["b", "a"]);
	});

	it("orders each mod after the ones it needs", () => {
		expect(ids(sortByRequirements(all))).toEqual([
			"loader",
			"plugin",
			"addon",
			"other",
		]);
	});

	it("reads a conflict from either side, never with itself", () => {
		expect(conflictsWith(plain, loader, other)).toBe(true);
		expect(conflictsWith(plain, other, loader)).toBe(true);
		expect(
			conflictsWith(plain, other, mod("other", { conflicts: ["other"] })),
		).toBe(false);
	});

	it("rules out the others of an exclusive group only", () => {
		const a = mod("a", { group: "g" });
		const b = mod("b", { group: "g" });
		expect(conflictsWith(rulesOf([a, b], ["g"]), a, b)).toBe(true);
		expect(conflictsWith(rulesOf([a, b]), a, b)).toBe(false);
	});
});

describe("resolveMods", () => {
	it("drops a mod whose requirement is off, and its dependents", () => {
		const on = new Set(["addon", "plugin"]);
		expect(resolveMods(plain, (m) => on.has(m.id))).toEqual([]);
	});

	it("lets a chosen mod win a conflict over a default one", () => {
		const on = () => true;
		// other was chosen by the user: loader loses, and so do its dependents
		expect(ids(resolveMods(plain, on, (m) => m.id === "other"))).toEqual([
			"other",
		]);
		// Nothing chosen: the one listed first wins
		expect(ids(resolveMods(rulesOf([loader, other, plugin]), on))).toEqual([
			"loader",
			"plugin",
		]);
	});

	it("keeps a mod whose only rival lost to another", () => {
		const a = mod("a", { conflicts: ["b"] });
		const b = mod("b", { conflicts: ["c"] });
		expect(ids(resolveMods(rulesOf([a, b, mod("c")]), () => true))).toEqual([
			"a",
			"c",
		]);
	});
});

describe("versions in requires and conflicts", () => {
	const versions = (...list: string[]) =>
		list.map((id) => ({ id, name: id, default: id === "1" }));
	const update = mod("update", { versions: versions("1", "2", "3") });
	const dlc = mod("dlc", {
		requires: [{ mod: "update", versions: ["2", "3"] }],
	});
	const old = mod("old", { requires: [{ mod: "update", versions: ["1"] }] });
	const rival = mod("rival", {
		conflicts: [{ mod: "update", versions: ["3"] }],
	});
	const mods = [update, dlc, old, rival];
	const at = (version: string) => rulesOf(mods, [], [], { update: version });
	const wanting =
		(...on: string[]) =>
		(m: ModDetails) =>
			on.includes(m.id);

	it("turns the required mod on at a version it accepts", () => {
		// The default (1) isn't accepted: the first one offered that is
		expect(toggleMod(at("1"), dlc, true, wanting())).toEqual({
			changes: { dlc: true, update: true },
			versions: { update: "2" },
			blockers: [],
		});
		// One accepted stays
		expect(toggleMod(at("3"), dlc, true, wanting()).versions).toEqual({});
	});

	it("is used only with the required mod at an accepted version", () => {
		const on = () => true;
		expect(ids(resolveMods(at("1"), wanting("update", "dlc")))).toEqual([
			"update",
		]);
		expect(ids(resolveMods(at("2"), wanting("update", "dlc")))).toEqual([
			"update",
			"dlc",
		]);
		// rival rules out 3 only
		expect(ids(resolveMods(at("2"), on))).not.toContain("old");
		expect(conflictsWith(at("2"), rival, update)).toBe(false);
		expect(conflictsWith(at("3"), rival, update)).toBe(true);
	});

	it("turns off what needs another version, and refuses one a mod rules out", () => {
		const wanted = wanting("update", "dlc", "rival");
		expect(pickModVersion(at("2"), update, "1", wanted)).toEqual({
			changes: { dlc: false },
			versions: { update: "1" },
			blockers: [],
		});
		const blocked = pickModVersion(at("2"), update, "3", wanted);
		expect(ids(blocked.blockers)).toEqual(["rival"]);
		expect(blocked.versions).toEqual({});
		// A mod that is off just gets the pick
		expect(pickModVersion(at("2"), update, "3", wanting()).changes).toEqual({});
	});

	it("can't turn on two mods that need versions apart", () => {
		// old needs 1 while dlc, wanted, needs 2 or 3
		expect(
			ids(toggleMod(at("2"), old, true, wanting("update", "dlc")).blockers),
		).toEqual(["dlc"]);
		const both = mod("both", { requires: ["dlc", "old"] });
		expect(
			ids(toggleMod(rulesOf([...mods, both]), both, true, wanting()).blockers),
		).toEqual(["dlc", "old"]);
	});

	it("leaves out a mod none of whose required versions is offered", () => {
		const app = {
			mods: [
				update,
				mod("future", { requires: [{ mod: "update", versions: ["9"] }] }),
			],
		} as unknown as AppDetails;
		expect(
			ids(availableMods(app, { version: "1" } as InstanceDetails, "windows")),
		).toEqual(["update"]);
	});
});

describe("isModEnabled", () => {
	it("prefers the stored choice over the registry default", () => {
		const entry = { mods: { loader: false } } as unknown as LibraryEntry;
		expect(isModEnabled(mod("loader", { default: true }), entry)).toBe(false);
		expect(isModEnabled(mod("x", { default: true }), undefined)).toBe(true);
		expect(isModEnabled(mod("x"), undefined)).toBe(false);
	});
});

describe("toggleMod", () => {
	it("turns on what a mod needs, unless something conflicts", () => {
		expect(toggleMod(plain, addon, true, () => false)).toEqual({
			changes: { addon: true, plugin: true, loader: true },
			versions: {},
			blockers: [],
		});
		const wanted = (m: ModDetails) => m.id === "other";
		const blocked = toggleMod(plain, addon, true, wanted);
		expect(blocked.changes).toEqual({});
		expect(ids(blocked.blockers)).toEqual(["other"]);
	});

	it("turns off the wanted mods that need it", () => {
		const wanted = (m: ModDetails) => m.id !== "other";
		expect(toggleMod(plain, loader, false, wanted).changes).toEqual({
			loader: false,
			addon: false,
			plugin: false,
		});
	});
});

describe("availableMods", () => {
	it("offers the instance's mods with files for the variant", () => {
		const winOnly = mod("win", {
			tasks: [
				{
					type: "download",
					source: "https",
					url: "https://x/a.zip",
					os: ["windows"],
				},
			] as unknown as ModDetails["tasks"],
		});
		const app = {
			mods: [
				mod("listed", { instances: ["1", "2"] }),
				mod("unlisted", { instances: ["2"] }),
				mod("g"),
				winOnly,
			],
		} as unknown as AppDetails;
		const instance = { version: "1" } as unknown as InstanceDetails;
		expect(ids(availableMods(app, instance, "linux"))).toEqual(["listed", "g"]);
		expect(ids(availableMods(app, instance, "windows"))).toEqual([
			"listed",
			"g",
			"win",
		]);
	});

	it("leaves out a mod that needs one the instance does not get", () => {
		const app = {
			mods: [
				mod("needs", { requires: ["hidden"] }),
				mod("hidden", { instances: ["2"] }),
			],
		} as unknown as AppDetails;
		const instance = { version: "1" } as InstanceDetails;
		expect(availableMods(app, instance, "linux")).toEqual([]);
	});
});

describe("installMods", () => {
	const file = (id: string) =>
		[
			{ type: "download", source: "https", url: `https://x/${id}.zip` },
		] as unknown as ModDetails["tasks"];

	// Records choices in a plain entry; `fail` and `cancel` name mods whose
	// downloads reject that way
	const harness = (
		{ fail = [], cancel = [] }: { fail?: string[]; cancel?: string[] },
		entry: LibraryEntry = { mods: {} } as unknown as LibraryEntry,
	) => {
		const order: string[] = [];
		const deps = {
			appId: "app",
			enqueue: async (steps: JobInput[]) => {
				const id = steps[0]?.modId ?? "";
				order.push(id);
				if (fail.includes(id)) throw new Error("failed");
				if (cancel.includes(id)) throw cancelledError();
			},
			getEntry: () => entry,
			setModChoice: async (modId: string, on: boolean) => {
				entry.mods = { ...(entry.mods ?? {}), [modId]: on };
			},
		};
		return { deps, entry, order };
	};

	it("records a mod as on once its files arrived, the ones it needs first", async () => {
		const base = mod("base", { tasks: file("base") });
		const ext = mod("ext", { requires: ["base"], tasks: file("ext") });
		const { deps, entry, order } = harness({});
		await installMods([ext, base], "1", "/g", "windows", deps);
		expect(order).toEqual(["base", "ext"]);
		expect(entry.mods).toEqual({ base: true, ext: true });
	});

	it("records a failed mod as off, and the mods that need it", async () => {
		const base = mod("base", { default: true, tasks: file("base") });
		const ext = mod("ext", {
			default: true,
			requires: ["base"],
			tasks: file("ext"),
		});
		const { deps, entry } = harness({ fail: ["base"] });
		await installMods([base, ext], "1", "/g", "windows", deps);
		expect(entry.mods).toEqual({ base: false, ext: false });
	});

	it("leaves the choice alone when cancelled", async () => {
		const base = mod("base", { default: true, tasks: file("base") });
		const ext = mod("ext", { requires: ["base"], tasks: file("ext") });
		const { deps, entry } = harness({ cancel: ["base"] });
		await installMods([base, ext], "1", "/g", "windows", deps);
		expect(entry.mods).toEqual({});
	});

	it("queues a mod's tasks in their places among its files, and a failed task turns it off", async () => {
		const tasks = mod("tasks", {
			default: true,
			tasks: [
				...file("tasks"),
				{
					type: "patch",
					kind: "files",
					steps: [{ op: "folder", path: "saves" }],
				},
				...file("more"),
				{
					type: "patch",
					kind: "files",
					steps: [{ op: "folder", path: "saves" }],
				},
			],
		} as Partial<ModDetails>);
		const { deps, entry } = harness({});
		const queued: JobInput[][] = [];
		const failing = {
			...deps,
			enqueue: async (steps: JobInput[]) => {
				queued.push(steps);
				throw new Error("task failed");
			},
		};
		await installMods([tasks], "1", "/g", "windows", failing);
		expect(
			queued[0]?.map((step) =>
				isPatchStep(step)
					? [step.patch.id, step.patch.when, step.modId]
					: [(step.download as { url: string }).url, step.modId],
			),
		).toEqual([
			["https://x/tasks.zip", "tasks"],
			["mod:tasks", "launch", "tasks"],
			["https://x/more.zip", "tasks"],
			["mod:tasks:2", "launch", "tasks"],
		]);
		expect(entry.mods).toEqual({ tasks: false });
	});

	it("keeps following the default when it already reads right", async () => {
		const base = mod("base", { default: true, tasks: file("base") });
		const { deps, entry } = harness({});
		await installMods([base], "1", "/g", "windows", deps);
		expect(entry.mods).toEqual({});
	});
});

describe("modDownloads", () => {
	it("queues the files of each mod's picked option", () => {
		const option = (id: string, url: string) => ({
			id,
			name: id,
			tasks: [{ type: "download", source: "https", url }],
		});
		const mirrored = mod("m", {
			tasks: [
				{
					type: "choice",
					id: "source",
					name: "Source",
					options: [
						option("github", "https://a/m.zip"),
						option("mirror", "https://b/m.zip"),
					],
				},
			] as unknown as ModDetails["tasks"],
		});
		const queued = (entry?: Partial<LibraryEntry>) =>
			modDownloads([mirrored], entry, "1", "/g", "windows").map((d) => [
				d.modId,
				(d.download as { url: string }).url,
			]);
		expect(queued()).toEqual([["m", "https://a/m.zip"]]);
		expect(queued({ modChoices: { m: { source: "mirror" } } })).toEqual([
			["m", "https://b/m.zip"],
		]);
	});
});

describe("removeModFiles", () => {
	beforeEach(() => vi.mocked(invoke).mockReset());

	it("asks the backend to remove the listed files", async () => {
		vi.mocked(invoke).mockResolvedValue(3);
		const loaderMod = mod("loader", { remove: ["BepInEx/", "winhttp.dll"] });
		await expect(removeModFiles(loaderMod.remove, "/g")).resolves.toBe(3);
		expect(invoke).toHaveBeenCalledWith("remove_files", {
			dir: "/g",
			patterns: ["BepInEx/", "winhttp.dll"],
		});
	});

	it("keeps the files the player keeps", async () => {
		vi.mocked(invoke).mockResolvedValue(1);
		await removeModFiles(["BepInEx/"], "/g", ["BepInEx/config/"]);
		expect(invoke).toHaveBeenCalledWith("remove_files", {
			dir: "/g",
			patterns: ["BepInEx/"],
			keep: ["BepInEx/config/"],
		});
	});

	it("removes nothing when the mod lists nothing", async () => {
		await expect(removeModFiles(mod("x").remove, "/g")).resolves.toBe(0);
		expect(invoke).not.toHaveBeenCalled();
	});
});

describe("mod groups", () => {
	const clientA = mod("a", {
		group: "client",
		default: true,
		launch: { executable: { windows: "A.exe" } },
	});
	const clientB = mod("b", {
		group: "client",
		launch: { executable: { windows: "B.exe", linux: "b.x86_64" } },
	});
	const addonB = mod("addon", { requires: ["b"] });
	const app = {
		launch: { executable: { windows: "Game.exe" } },
		modGroups: [
			{ id: "client", name: "Client", exclusive: true, required: true },
		],
		mods: [clientA, clientB, addonB],
	} as unknown as AppDetails;
	const [a, b, addon] = app.mods ?? [];
	const instance = {} as InstanceDetails;
	const entryOf = (mods: Record<string, boolean>) =>
		({ mods }) as unknown as LibraryEntry;

	it("switches within a group instead of blocking", () => {
		const wanted = (m: ModDetails) => m.id === "b" || m.id === "addon";
		const rules = rulesOf(app.mods ?? [], ["client"]);
		expect(toggleMod(rules, a, true, wanted)).toEqual({
			changes: { b: false, addon: false, a: true },
			versions: {},
			blockers: [],
		});
	});

	it("keeps the last mod of a required group on", () => {
		const wanted = (m: ModDetails) => m.id === "a";
		const mods = app.mods ?? [];
		expect(
			toggleMod(rulesOf(mods, ["client"], ["client"]), a, false, wanted),
		).toEqual({ changes: {}, versions: {}, blockers: [], required: "client" });
		expect(
			toggleMod(rulesOf(mods, ["client"]), a, false, wanted).changes,
		).toEqual({ a: false });
	});

	it("finds unmet groups and the executable a used mod brings", () => {
		expect(unmetGroups(app, instance, undefined, "windows")).toEqual([]);
		expect(instanceExecutable(app, instance, undefined, "windows")).toBe(
			"A.exe",
		);
		const picked = entryOf({ b: true });
		expect(instanceExecutable(app, instance, picked, "windows")).toBe("B.exe");
		const none = entryOf({ a: false });
		expect(
			unmetGroups(app, instance, none, "windows").map((g) => g.id),
		).toEqual(["client"]);
		expect(instanceExecutable(app, instance, none, "windows")).toBe("Game.exe");
		expect(candidateExecutables(app, instance, "windows")).toEqual([
			"Game.exe",
			"A.exe",
			"B.exe",
		]);
		expect(addon).toBeDefined();
		expect(b).toBeDefined();
	});

	it("starts a picked preset's executable over the app's, under a mod's", () => {
		const withPresets = {
			...app,
			presetGroups: [{ id: "build", name: "Build", exclusive: true }],
			presets: [
				{ id: "main", name: "Main", group: "build", args: [] },
				{
					id: "net",
					name: "Netplay",
					group: "build",
					default: true,
					executable: { windows: "Net.exe" },
				},
			],
		} as unknown as AppDetails;
		const starts = (entry: object, from = withPresets) =>
			instanceExecutable(
				from,
				instance,
				{ mods: { a: false }, ...entry } as unknown as LibraryEntry,
				"windows",
			);
		// The default until the player picks
		expect(starts({})).toBe("Net.exe");
		expect(starts({ launchPresets: ["main"] })).toBe("Game.exe");
		expect(starts({ launchPresets: ["net"] })).toBe("Net.exe");
		expect(starts({ mods: { b: true } })).toBe("B.exe");
		// What a tool opens stays the game's file
		const opened = { ...withPresets, launch: { file: "game.nsp" } };
		expect(starts({}, opened as AppDetails)).toBe("game.nsp");
	});

	it("starts the remembered file only when the registry names none", () => {
		const found = {
			os: "windows",
			executable: "bin/Found.exe",
			mods: { a: false },
		} as unknown as LibraryEntry;
		// The registry's wins over what was found
		expect(instanceExecutable(app, instance, found, "windows")).toBe(
			"Game.exe",
		);
		const unnamed = { ...app, launch: undefined } as AppDetails;
		expect(instanceExecutable(unnamed, instance, found, "windows")).toBe(
			"bin/Found.exe",
		);
		// It was found for the entry's variant only
		expect(
			instanceExecutable(unnamed, instance, found, "linux"),
		).toBeUndefined();
		// A mod's executable still replaces it
		expect(
			instanceExecutable(
				unnamed,
				instance,
				{ ...found, mods: { b: true } },
				"windows",
			),
		).toBe("B.exe");
	});

	it("starts a mod version's executable over the mod's and an instance's over the app's", () => {
		const versioned = mod("v", {
			launch: { executable: { windows: "Mod.exe" } },
			versions: [
				{ id: "1", name: "1" },
				{ id: "2", name: "2", launch: { executable: { windows: "Mod2.exe" } } },
			],
		} as Partial<ModDetails>);
		const withVersions = { ...app, mods: [versioned] } as AppDetails;
		const own = {
			launch: { executable: { windows: "Beta.exe" } },
		} as unknown as InstanceDetails;
		const on = (version: string) =>
			({
				mods: { v: true },
				modVersions: { v: version },
			}) as unknown as LibraryEntry;
		expect(instanceExecutable(withVersions, instance, on("2"), "windows")).toBe(
			"Mod2.exe",
		);
		expect(instanceExecutable(withVersions, instance, on("1"), "windows")).toBe(
			"Mod.exe",
		);
		expect(
			instanceExecutable(
				withVersions,
				own,
				{ mods: {} } as LibraryEntry,
				"windows",
			),
		).toBe("Beta.exe");
	});

	it("installs a required group's mods with the instance, whatever their when", () => {
		const launchClient = { ...a, when: "launch" } as ModDetails;
		const withLaunch = { ...app, mods: [launchClient] } as AppDetails;
		expect(
			ids(enabledMods(withLaunch, instance, undefined, "windows", "install")),
		).toEqual(["a"]);
	});
});
