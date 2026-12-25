import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EnqueueOptions } from "#lib/download/queue.js";
import type { InstallDeps } from "#lib/instance/install.js";
import type { UpgradeDeps } from "#lib/instance/upgrade.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails, InstanceDetails } from "#schema/registry.js";

const invoke = vi.fn(async (_command: string, _args?: unknown) => null);
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: vi.fn() }));
vi.mock("@tauri-apps/plugin-os", () => ({
	platform: () => "windows",
	locale: async () => "en",
}));
vi.mock("#lib/settings/preferences.js", () => ({}));

const { cancelledError } = await import("#lib/download/cancel.js");
const { LauncherError } = await import("#lib/core/errors.js");
const { installUpgrade } = await import("#lib/instance/install.js");
const { beginUpgrade, newerVersion, upgradeKeep, upgradeOptions } =
	await import("#lib/instance/upgrade.js");
const { delistedInstances, rememberedChange, withDelisted } = await import(
	"#lib/library/unlisted.js"
);

const instance = (
	version: string,
	change: Partial<InstanceDetails> = {},
): InstanceDetails =>
	({
		version,
		name: `Game ${version}`,
		tasks: [
			{ type: "download", source: "https", url: `https://x.test/${version}` },
		],
		...change,
	}) as InstanceDetails;

const listed = (...instances: InstanceDetails[]): AppDetails =>
	({
		id: "game",
		name: "Game",
		assets: {},
		launch: { executable: { windows: "Game.exe" } },
		instances,
	}) as unknown as AppDetails;

const entryOf = (
	instanceId: string,
	change: Partial<LibraryEntry> = {},
): LibraryEntry => ({
	appId: "game",
	instanceId,
	appName: "Game",
	instanceName: `Game ${instanceId}`,
	os: "windows",
	installPath: `C:\\Games\\game\\${instanceId}`,
	status: "installed",
	addedAt: "2026-01-01T00:00:00.000Z",
	...change,
});

/** The registry's app with what the library has besides, as pages see it. */
const seen = (app: AppDetails, entries: LibraryEntry[]) => {
	const delisted = delistedInstances(new Map([[app.id, app]]), entries);
	return {
		app: withDelisted([app], delisted)[0] as AppDetails,
		isUnlisted: (appId: string, version: string) =>
			delisted.some((d) => d.appId === appId && d.instance.version === version),
	};
};

const optionsFor = (app: AppDetails, entries: LibraryEntry[], at = 0) => {
	const { app: shown, isUnlisted } = seen(app, entries);
	return upgradeOptions(
		shown,
		entries[at] as LibraryEntry,
		entries,
		isUnlisted,
	).map(({ version }) => version);
};

beforeEach(() => {
	invoke.mockClear();
	invoke.mockImplementation(async () => null);
});

describe("a version its game no longer lists", () => {
	it("goes on as it was last listed, behind the listed ones", () => {
		const before = listed(
			instance("1", { launch: { args: "-old" } as never, saves: [] }),
		);
		const entry = entryOf("1");
		const remembered = { ...entry, ...rememberedChange([before], entry) };
		expect(rememberedChange([before], remembered)).toBeUndefined();

		// The app names another file for the version that came since
		const now = listed(instance("2"));
		now.launch = { executable: { windows: "New.exe" } } as never;
		const { app } = seen(now, [remembered]);
		expect(app.instances.map(({ version }) => version)).toEqual(["2", "1"]);
		expect(app.instances[1]).toMatchObject({
			name: "Game 1",
			tasks: [],
			launch: { args: "-old", executable: { windows: "Game.exe" } },
		});
	});

	it("starts the file remembered without a snapshot", () => {
		const { app } = seen(listed(instance("2")), [
			entryOf("1", { startFile: "bin/Old.exe" }),
		]);
		expect(app.instances[1]).toMatchObject({
			version: "1",
			launch: { executable: { windows: "bin/Old.exe" } },
		});
	});

	it("is none that is listed, another app's or the player's own", () => {
		const { app } = seen(listed(instance("2")), [
			entryOf("2"),
			entryOf("1", { appId: "other" }),
			entryOf("own", { own: { file: "a.exe" } }),
		]);
		expect(app.instances).toHaveLength(1);
	});
});

describe("what can replace it", () => {
	it("is the current version", () => {
		expect(optionsFor(listed(instance("2")), [entryOf("1")])).toEqual(["2"]);
	});

	it("is nothing when none is listed, or it is listed itself", () => {
		expect(optionsFor(listed(), [entryOf("1")])).toEqual([]);
		expect(
			optionsFor(listed(instance("2", { hidden: true })), [entryOf("1")]),
		).toEqual([]);
		expect(
			optionsFor(listed(instance("2"), instance("1")), [entryOf("1")]),
		).toEqual([]);
	});

	it("is any of several, in the registry's order", () => {
		const app = listed(instance("4"), instance("3"), instance("2"));
		expect(optionsFor(app, [entryOf("1")])).toEqual(["4", "3", "2"]);
		// One in the library has files of its own, a delisted one has none
		expect(optionsFor(app, [entryOf("1"), entryOf("3"), entryOf("0")])).toEqual(
			["4", "2"],
		);
	});

	it("is for the same system", () => {
		const linux = instance("2", {
			launch: { executable: { linux: "game" } },
			tasks: [
				{
					type: "download",
					source: "https",
					url: "https://x.test/2",
					os: ["linux"],
				},
			],
		} as never);
		expect(optionsFor(listed(linux), [entryOf("1")])).toEqual([]);
	});
});

describe("a newer version", () => {
	const newer = (app: AppDetails, entries: LibraryEntry[]) => {
		const { app: shown, isUnlisted } = seen(app, entries);
		return newerVersion(shown, entries, isUnlisted)?.version;
	};
	const app = listed(instance("3"), instance("2"));

	it("is the first listed one when only others are installed", () => {
		expect(newer(app, [entryOf("2")])).toBe("3");
		expect(newer(app, [entryOf("1")])).toBe("3");
	});

	it("is none with the first installed, or nothing", () => {
		expect(newer(app, [entryOf("2"), entryOf("3")])).toBeUndefined();
		expect(newer(app, [])).toBeUndefined();
		expect(newer(app, [entryOf("2", { status: "incomplete" })])).toBe(
			undefined,
		);
		expect(newer(listed(), [entryOf("1")])).toBeUndefined();
	});
});

describe("what stays in the folder", () => {
	const kept = (patterns: string[], path: string) =>
		patterns.some((pattern) =>
			pattern.startsWith("regex:(?i)")
				? new RegExp(pattern.slice("regex:(?i)".length), "i").test(path)
				: path.startsWith(pattern),
		);

	it("is the user folder and both versions' saves in it", () => {
		const saves = (path: string, base?: string) => [{ path, base }] as never;
		const app = listed(
			instance("2", { saves: saves("Saves/*.sav") }),
			instance("1", { saves: saves("data\\profile (1)") }),
		);
		const next = app.instances[0] as InstanceDetails;
		const patterns = upgradeKeep(
			app,
			entryOf("1"),
			next,
			"C:/Games/game/1/My Saves",
		);
		for (const path of [
			"user/a/b.txt",
			"saves/one.sav",
			"data/profile (1)/x/y",
			"My Saves/z",
		])
			expect(kept(patterns, path), path).toBe(true);
		for (const path of ["Game.exe", "saves/one.txt", "data/profile (1)b"])
			expect(kept(patterns, path), path).toBe(false);
	});

	it("leaves out saves elsewhere", () => {
		const app = listed(
			instance("2", { saves: [{ base: "appData", path: "Game" }] as never }),
		);
		expect(
			upgradeKeep(
				app,
				entryOf("1", { installPath: "C:\\Games\\game" }),
				app.instances[0] as InstanceDetails,
				"D:\\Saves",
			),
		).toEqual(["user/"]);
	});
});

describe("going to a listed version", () => {
	const old = entryOf("1", {
		mods: { core: true },
		launchArgs: "-w",
		executable: "Game.exe",
		checksums: { a: "b" },
		keptPatched: ["task:1|a.ini", "mod:core|b.ini"],
	});

	const setup = (entries: LibraryEntry[] = [old]) => {
		let library = [...entries];
		const find = (appId: string, id: string) =>
			library.find((e) => e.appId === appId && e.instanceId === id);
		const store = {
			getEntry: find,
			addEntry: vi.fn(async (entry: LibraryEntry) => {
				if (find(entry.appId, entry.instanceId)) throw new Error("exists");
				library.push(entry);
			}),
			removeEntry: vi.fn(async (appId: string, id: string) => {
				library = library.filter(
					(e) => e.appId !== appId || e.instanceId !== id,
				);
			}),
			updateEntry: vi.fn(async (appId: string, id: string, patch: unknown) => {
				library = library.map((e) =>
					e.appId === appId && e.instanceId === id
						? { ...e, ...(typeof patch === "function" ? patch(e) : patch) }
						: e,
				);
			}),
		};
		const { app } = seen(listed(instance("2")), entries);
		const next = app.instances[0] as InstanceDetails;
		const deps: UpgradeDeps = {
			...store,
			busy: () => false,
			blockedByRunningGame: async () => false,
			backupSaves: vi.fn(async () => {}),
			cancel: vi.fn(),
			find: async () => ["user/me.txt"],
		};
		const onError = vi.fn();
		const install = (enqueue: InstallDeps["enqueue"]) =>
			installUpgrade(
				{ appId: "game", instanceId: "2", appData: app, instanceData: next },
				{ place: { installPath: old.installPath, os: "windows", choices: {} } },
				{ ...store, enqueue, keptApp: async () => undefined, onError },
			);
		return {
			begin: (change: Partial<UpgradeDeps> = {}) =>
				beginUpgrade(app, old, next, { ...deps, ...change }),
			install,
			deps,
			onError,
			library: () => library,
		};
	};
	const renames = () =>
		invoke.mock.calls.filter(([name]) => name === "rename_instance_data");
	const asSaved = (entries: LibraryEntry[]) =>
		JSON.parse(JSON.stringify(entries));

	it("takes over the folder, the settings and the mods", async () => {
		const { begin, library, deps } = setup();
		await begin();
		expect(library()).toHaveLength(1);
		expect(library()[0]).toMatchObject({
			instanceId: "2",
			instanceName: "Game 2",
			// Whatever is in the new version's own folder is left alone
			installPath: old.installPath,
			status: "incomplete",
			mods: { core: true },
			launchArgs: "-w",
			executable: undefined,
			checksums: undefined,
			keptPatched: ["mod:core|b.ini", "*|user/me.txt"],
			replaces: { entry: { instanceId: "1" }, keep: ["user/"] },
		});
		expect(deps.backupSaves).toHaveBeenCalledOnce();
		expect(renames()).toEqual([
			["rename_instance_data", { appId: "game", from: "1", to: "2" }],
		]);
	});

	it("changes nothing when it can't begin", async () => {
		const { begin, library } = setup();
		await expect(begin({ busy: () => true })).rejects.toMatchObject({
			key: "errors.launcher.switch_busy",
		});
		expect(await begin({ blockedByRunningGame: async () => true })).toBe(
			undefined,
		);
		const failing = async () => {
			throw new Error("no backup");
		};
		await expect(begin({ backupSaves: failing })).rejects.toThrow("no backup");
		expect(library()).toEqual([old]);
		expect(renames()).toEqual([]);
	});

	it("leaves a version already in the library as it is", async () => {
		const there = entryOf("2");
		const { begin, library } = setup([old, there]);
		await expect(begin()).rejects.toThrow("exists");
		expect(library()).toEqual([old, there]);
	});

	it("puts the old version back when the mods' data can't move", async () => {
		const { begin, library } = setup();
		invoke.mockRejectedValueOnce({
			key: "errors.rename_instance_data.failed",
			params: {},
		});
		await expect(begin()).rejects.toBeTruthy();
		expect(library()).toEqual([old]);
	});

	it("is installed once its files came", async () => {
		const { begin, install, library } = setup();
		await begin();
		const enqueue = vi.fn(async () => {});
		expect(await install(enqueue)).toBe(true);
		expect(enqueue).toHaveBeenCalledWith(
			[
				expect.objectContaining({
					installDir: old.installPath,
					keep: ["user/"],
				}),
			],
			expect.objectContaining({ retry: false }),
		);
		expect(library()).toHaveLength(1);
		expect(library()[0]).toMatchObject({
			instanceId: "2",
			status: "installed",
		});
		expect(library()[0]?.replaces).toBeUndefined();
	});

	it("puts the old version back when nothing could be downloaded", async () => {
		const { begin, install, library, onError } = setup();
		await begin();
		const failed = async () => {
			throw new LauncherError("errors.download.failed", "404");
		};
		expect(await install(failed)).toBe(false);
		expect(asSaved(library())).toEqual(asSaved([old]));
		expect(onError).toHaveBeenCalledWith(
			expect.objectContaining({ key: "errors.launcher.upgrade_kept" }),
		);
		expect(renames().at(-1)).toEqual([
			"rename_instance_data",
			{ appId: "game", from: "2", to: "1" },
		]);
	});

	it("puts it back without a word when cancelled", async () => {
		const { begin, install, library, onError } = setup();
		await begin();
		await install(async () => {
			throw cancelledError();
		});
		expect(asSaved(library())).toEqual(asSaved([old]));
		expect(onError).not.toHaveBeenCalled();
	});

	it("stays an install to go on with once files changed", async () => {
		const { begin, install, library } = setup();
		await begin();
		const options: (EnqueueOptions | undefined)[] = [];
		const half: InstallDeps["enqueue"] = async (_steps, given) => {
			options.push(given);
			given?.onChange?.();
			throw new LauncherError("errors.download.failed", "404");
		};
		expect(await install(half)).toBe(false);
		expect(library()).toHaveLength(1);
		expect(library()[0]).toMatchObject({
			instanceId: "2",
			status: "incomplete",
			replaces: { changed: true },
		});
		// Its failure waits for a retry from now on
		await install(half);
		expect(options.map((o) => o?.retry)).toEqual([false, true]);
	});
});
