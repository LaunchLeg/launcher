import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	type DownloadOptions,
	isPatchStep,
	type JobInput,
} from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type {
	AppDetails,
	InstanceDetails,
	Os,
	ToolDetails,
} from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn() }));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: vi.fn(() => "windows") }));
vi.mock("@tauri-apps/plugin-fs", () => ({ mkdir: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: vi.fn() }));
vi.mock("@tauri-apps/api/path", () => ({}));
vi.mock("#lib/launch/game.js", () => ({ launchGame: vi.fn(async () => true) }));
// It reads the preferences store, which needs a window
vi.mock("#lib/instance/dirs.js", () => ({
	toolGamesDir: vi.fn(async () => "/s/tool/Games"),
}));
vi.mock("#lib/launch/window.js", () => ({
	hideWhilePlaying: vi.fn(async () => {}),
	restoreAfterGame: vi.fn(async () => {}),
}));
vi.mock("#lib/system/presence.js", () => ({
	endGamePresence: vi.fn(async () => {}),
	showGamePresence: vi.fn(async () => {}),
}));
vi.mock("#lib/download/seeding.js", () => ({
	stopSeeding: vi.fn(async () => 0),
}));
vi.mock("#lib/download/checksums.js", () => ({
	forgetChecksums: vi.fn(() => () => ({})),
	launchRefresh: vi.fn(async () => []),
	outdatedDownloads: vi.fn(async () => []),
}));
vi.mock("#lib/launch/compat.js", () => ({
	protonChoice: vi.fn(async () => undefined),
	steamRuntimeFor: vi.fn(() => undefined),
}));

const { mkdir } = await import("@tauri-apps/plugin-fs");
const { platform } = await import("@tauri-apps/plugin-os");
const { launchGame } = await import("#lib/launch/game.js");
const { hideWhilePlaying, restoreAfterGame } = await import(
	"#lib/launch/window.js"
);
const { endGamePresence, showGamePresence } = await import(
	"#lib/system/presence.js"
);
const { stopSeeding } = await import("#lib/download/seeding.js");
const { forgetChecksums, launchRefresh, outdatedDownloads } = await import(
	"#lib/download/checksums.js"
);
const { launchInstance } = await import("#lib/launch/instance.js");
const { instanceExecutable } = await import("#lib/mods/core.js");
type LaunchContext = import("#lib/launch/instance.js").LaunchContext;

const appData = {
	id: "game",
	name: "Game",
	launch: {
		executable: { windows: "game.exe", linux: "game.x86_64" },
		args: [{ value: "-registry" }],
	},
	presets: [
		{
			id: "safe",
			name: "Safe mode",
			args: [{ value: "-safe {installDir}/s" }],
		},
	],
} as unknown as AppDetails;
const instanceData = {
	version: "1",
	tasks: [],
} as unknown as InstanceDetails;

// A mod whose file comes again before every launch
const withLaunchMod = (app: AppDetails) =>
	({
		...app,
		mods: [
			{
				id: "fresh",
				name: "Fresh",
				when: "launch",
				default: true,
				tasks: [{ type: "download", source: "https", url: "https://x/f" }],
			},
		],
	}) as unknown as AppDetails;

// A step by its URL or its patch's id
const stepName = (step: JobInput) =>
	isPatchStep(step) ? step.patch.id : (step.download as { url: string }).url;

const entryOf = (fields: Partial<LibraryEntry> = {}) =>
	({
		appId: "game",
		instanceId: "1",
		os: "windows",
		installPath: "/g",
		...fields,
	}) as LibraryEntry;

/** A context where everything goes through; each test changes one part. */
const context = (
	entry: LibraryEntry | undefined = entryOf(),
	more: Partial<LaunchContext> = {},
): LaunchContext => {
	const ctx: Omit<LaunchContext, "findExecutable"> = {
		appId: "game",
		instanceId: "1",
		appData,
		instanceData,
		variant: "windows",
		detectedVariant: () => undefined,
		linkArgs: [],
		fromLink: false,
		library: {
			getEntry: vi.fn(() => entry),
			updateEntry: vi.fn(async () => {}),
			getAppSettings: vi.fn(() => ({})),
		},
		validateInstall: vi.fn(async () => true),
		resolveInstallDir: vi.fn(async () => "/g"),
		blockedByRunningGame: vi.fn(async () => false),
		restoreKept: vi.fn(async () => 0),
		enqueue: vi.fn(async () => {}),
		offerUmu: vi.fn(async () => true),
		askMods: vi.fn(async () => "allow" as const),
		tools: {
			list: [],
			findProgram: vi.fn(async () => "eden.exe"),
			isRunning: vi.fn(async () => false),
			isBusy: vi.fn(() => false),
			install: vi.fn(async () => false),
		},
		running: {
			markStarting: vi.fn(),
			clearStarting: vi.fn(),
			markPreparing: vi.fn(),
		},
		showError: vi.fn(async () => ({}) as never),
		startFailed: vi.fn(),
		...more,
	};
	// What the registry names, as the page finds it
	return {
		findExecutable: vi.fn(async (_dir: string, os: Os) =>
			instanceExecutable(
				ctx.appData,
				ctx.instanceData,
				ctx.library.getEntry("game", "1"),
				os,
			),
		),
		...ctx,
		...(more.findExecutable && { findExecutable: more.findExecutable }),
	};
};

const launchedWith = () => vi.mocked(launchGame).mock.calls[0]?.[2];

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(platform).mockReturnValue("windows");
});

describe("launchInstance", () => {
	it("starts without a new launch mod the player says no to", async () => {
		const app = withLaunchMod(appData);
		let entry = entryOf();
		vi.mocked(launchRefresh).mockImplementation(async (d) => d);
		const ctx = context(undefined, {
			appData: app,
			askMods: vi.fn(async () => "without" as const),
			library: {
				getEntry: vi.fn(() => entry),
				updateEntry: vi.fn(async (_app, _instance, patch) => {
					entry = {
						...entry,
						...(typeof patch === "function" ? patch(entry) : patch),
					};
				}),
				getAppSettings: vi.fn(() => ({})),
			},
		});
		await launchInstance(ctx);
		expect(ctx.askMods).toHaveBeenCalledWith("Game", [
			expect.objectContaining({ id: "fresh", reason: "new" }),
		]);
		expect(entry.mods).toEqual({ fresh: false });
		expect(ctx.enqueue).not.toHaveBeenCalled();
		expect(launchGame).toHaveBeenCalled();
		vi.mocked(launchRefresh).mockImplementation(async () => []);
	});

	it("starts nothing when the question about mods is closed", async () => {
		const ctx = context(entryOf(), {
			appData: withLaunchMod(appData),
			askMods: vi.fn(async () => undefined),
		});
		await launchInstance(ctx);
		expect(ctx.library.updateEntry).not.toHaveBeenCalled();
		expect(ctx.enqueue).not.toHaveBeenCalled();
		expect(launchGame).not.toHaveBeenCalled();
	});

	it("starts the game and marks it starting", async () => {
		const ctx = context();
		await launchInstance(ctx);
		expect(launchGame).toHaveBeenCalledWith(
			"/g",
			"game.exe",
			expect.anything(),
		);
		expect(ctx.running.markStarting).toHaveBeenCalledWith("game", "1");
		// Nothing seeds from its folder once it runs, stopped before it starts
		expect(stopSeeding).toHaveBeenCalledWith("/g");
		expect(vi.mocked(stopSeeding).mock.invocationCallOrder[0]).toBeLessThan(
			vi.mocked(launchGame).mock.invocationCallOrder[0],
		);
		// The window gets out of the way as set, for this game
		expect(hideWhilePlaying).toHaveBeenCalledWith({
			dir: "/g",
			executable: "game.exe",
		});
		// And the Discord activity shows it
		expect(showGamePresence).toHaveBeenCalledWith(appData, {
			dir: "/g",
			executable: "game.exe",
		});
		// Nothing to bring first
		expect(ctx.enqueue).not.toHaveBeenCalled();
	});

	it("does not mark a game starting that failed while the window was hidden", async () => {
		const ctx = context();
		vi.mocked(hideWhilePlaying).mockImplementationOnce(async () => {
			launchedWith()?.onFailure?.({} as never);
			vi.mocked(restoreAfterGame).mockClear();
		});
		await launchInstance(ctx);
		expect(ctx.running.markStarting).not.toHaveBeenCalled();
		expect(showGamePresence).not.toHaveBeenCalled();
		// Hidden only after the failure asked for it back
		expect(restoreAfterGame).toHaveBeenCalled();
	});

	it("ends the Discord activity of a game that failed while it was shown", async () => {
		const ctx = context();
		vi.mocked(showGamePresence).mockImplementationOnce(async () => {
			launchedWith()?.onFailure?.({} as never);
			return 7;
		});
		await launchInstance(ctx);
		expect(ctx.running.markStarting).not.toHaveBeenCalled();
		expect(endGamePresence).toHaveBeenLastCalledWith(7);
	});

	it("lets stored arguments replace the defaults, as they did before", async () => {
		await launchInstance(context(entryOf({ launchArgs: " -mine " })));
		expect(launchedWith()?.extraArgs).toEqual(["-mine"]);

		vi.clearAllMocks();
		const app = context(entryOf({ launchArgs: "  " }));
		vi.mocked(app.library.getAppSettings).mockReturnValue({
			launchArgs: "-app",
		});
		await launchInstance(app);
		expect(launchedWith()?.extraArgs).toEqual(["-app"]);

		vi.clearAllMocks();
		await launchInstance(context());
		expect(launchedWith()?.extraArgs).toEqual(["-registry"]);
	});

	it("adds the user's arguments after the defaults when asked to", async () => {
		await launchInstance(
			context(entryOf({ launchArgs: "-mine", argsMode: "append" })),
		);
		expect(launchedWith()?.extraArgs).toEqual(["-registry", "-mine"]);
	});

	it("passes a link's parameters last, after the preset's", async () => {
		await launchInstance(
			context(entryOf({ launchPreset: "safe" }), {
				linkArgs: ["+connect", "x"],
			}),
		);
		expect(launchedWith()?.extraArgs).toEqual([
			"-registry",
			"-safe",
			"/g/s",
			"+connect",
			"x",
		]);
	});

	it("writes the settings the user set before every launch", async () => {
		const withMod = {
			...appData,
			mods: [
				{
					id: "cfg",
					name: "Config",
					when: "install",
					default: true,
					tasks: [],
					settings: [
						{
							type: "number",
							id: "fps",
							name: "FPS",
							default: 60,
							targets: [
								{
									type: "config",
									file: "game.json",
									format: "json",
									path: ["fps"],
								},
								{ type: "args", value: "-fps {value}" },
							],
						},
					],
				},
			],
		} as unknown as AppDetails;
		const ctx = context(entryOf({ modSettings: { cfg: { fps: 144 } } }), {
			appData: withMod,
		});
		await launchInstance(ctx);
		const job = vi.mocked(ctx.enqueue).mock.calls[0]?.[1]?.patches;
		expect(job?.patches).toEqual([
			{
				id: "mod:cfg:settings",
				name: "Config",
				when: "launch",
				tasks: [
					{
						type: "patch",
						kind: "json",
						file: "game.json",
						set: [{ path: ["fps"], value: 144 }],
						create: true,
					},
				],
			},
		]);
		expect(launchedWith()?.extraArgs).toEqual(["-registry", "-fps", "144"]);
	});

	it("runs a mod's tasks again after its files updated", async () => {
		const withMod = {
			...appData,
			mods: [
				{
					id: "m",
					name: "M",
					when: "install",
					default: true,
					tasks: [
						{ type: "download", source: "https", url: "https://x/m.zip" },
						{
							type: "patch",
							kind: "files",
							steps: [{ op: "folder", path: "saves" }],
						},
					],
				},
			],
		} as unknown as AppDetails;
		const update = {
			instanceId: "1",
			installDir: "/g",
			modId: "m",
			download: { source: "https", url: "https://x/m.zip" },
		} as DownloadOptions;
		vi.mocked(outdatedDownloads).mockResolvedValueOnce([update]);
		const ctx = context(entryOf(), { appData: withMod });
		await launchInstance(ctx);
		const [steps, options] = vi.mocked(ctx.enqueue).mock.calls[0] ?? [];
		// Its file, then its tasks in their place
		expect(steps?.map(stepName)).toEqual(["https://x/m.zip", "mod:m"]);
		expect(options?.patches?.patches).toEqual([]);
	});

	it("brings the instance's files again for its pending patch tasks, each in its place", async () => {
		const file = (url: string) => ({ type: "download", source: "https", url });
		const withTasks = {
			version: "1",
			tasks: [
				file("https://x/a.zip"),
				{
					type: "patch",
					kind: "files",
					steps: [{ op: "folder", path: "saves" }],
				},
				file("https://x/b.zip"),
			],
		} as unknown as InstanceDetails;
		const ctx = context(entryOf({ patchesPending: true }), {
			instanceData: withTasks,
		});
		await launchInstance(ctx);
		const [steps] = vi.mocked(ctx.enqueue).mock.calls[0] ?? [];
		expect(steps?.map(stepName)).toEqual([
			"https://x/a.zip",
			"task:1",
			"https://x/b.zip",
		]);
		expect(ctx.library.updateEntry).not.toHaveBeenCalledWith("game", "1", {
			patchesPending: undefined,
		});
	});

	it("runs a tool's patches again when its games folder is another", async () => {
		const withPatch = (patch: object) =>
			({
				version: "1",
				tasks: [
					{ type: "download", source: "https", url: "https://x/a.zip" },
					patch,
				],
			}) as unknown as InstanceDetails;
		const withTasks = withPatch({
			type: "patch",
			kind: "ini",
			file: "user/config/qt-config.ini",
			set: [{ path: ["UI", "dir"], value: "{gamesDir}" }],
		});
		const same = context(entryOf({ gamesDir: "/s/tool/Games" }), {
			instanceData: withTasks,
		});
		await launchInstance(same);
		expect(vi.mocked(same.enqueue)).not.toHaveBeenCalled();
		const moved = context(entryOf({ gamesDir: "/old/Games" }), {
			instanceData: withTasks,
		});
		await launchInstance(moved);
		const [steps] = vi.mocked(moved.enqueue).mock.calls[0] ?? [];
		expect(steps?.map(stepName)).toEqual(["https://x/a.zip", "task:1"]);
		// Never put in: a tool from before its registry had the patch
		const never = context(entryOf(), { instanceData: withTasks });
		await launchInstance(never);
		expect(vi.mocked(never.enqueue)).toHaveBeenCalledTimes(1);
		// Its patches don't name the folder (any more): nothing to write
		const unnamed = context(entryOf({ gamesDir: "/old/Games" }), {
			instanceData: withPatch({
				type: "patch",
				kind: "files",
				steps: [{ op: "folder", path: "saves" }],
			}),
		});
		await launchInstance(unnamed);
		expect(vi.mocked(unnamed.enqueue)).not.toHaveBeenCalled();
	});

	it("brings all of the instance's steps again when a file after its patch tasks updated", async () => {
		const file = (url: string) => ({ type: "download", source: "https", url });
		const withTasks = {
			version: "1",
			tasks: [
				file("https://x/a.zip"),
				{
					type: "patch",
					kind: "files",
					steps: [{ op: "folder", path: "saves" }],
				},
				file("https://x/b.zip"),
			],
		} as unknown as InstanceDetails;
		const outdated = {
			instanceId: "1",
			installDir: "/g",
			download: file("https://x/b.zip"),
			os: "windows",
		} as DownloadOptions;
		vi.mocked(outdatedDownloads).mockResolvedValueOnce([outdated]);
		vi.mocked(forgetChecksums).mockClear();
		const ctx = context(entryOf(), { instanceData: withTasks });
		await launchInstance(ctx);
		const [steps] = vi.mocked(ctx.enqueue).mock.calls[0] ?? [];
		// The patch runs over the files as downloaded: the first comes again
		expect(steps?.map(stepName)).toEqual([
			"https://x/a.zip",
			"task:1",
			"https://x/b.zip",
		]);
		expect(forgetChecksums).toHaveBeenCalledWith([file("https://x/a.zip")]);
	});

	it("brings nothing newer when launched without updates", async () => {
		const ctx = context(entryOf(), {
			appData: withLaunchMod(appData),
			withoutUpdates: true,
		});
		await launchInstance(ctx);
		expect(outdatedDownloads).not.toHaveBeenCalled();
		expect(launchRefresh).not.toHaveBeenCalled();
		expect(ctx.enqueue).not.toHaveBeenCalled();
		expect(launchGame).toHaveBeenCalled();
	});

	it("brings only the outdated file of an instance without patches", async () => {
		const file = (url: string) => ({ type: "download", source: "https", url });
		const plain = {
			version: "1",
			tasks: [file("https://x/a.zip"), file("https://x/b.zip")],
		} as unknown as InstanceDetails;
		const outdated = {
			instanceId: "1",
			installDir: "/g",
			download: file("https://x/b.zip"),
			os: "windows",
		} as DownloadOptions;
		vi.mocked(outdatedDownloads).mockResolvedValueOnce([outdated]);
		const ctx = context(entryOf(), { instanceData: plain });
		await launchInstance(ctx);
		const [steps] = vi.mocked(ctx.enqueue).mock.calls[0] ?? [];
		expect(steps?.map(stepName)).toEqual(["https://x/b.zip"]);
	});

	it("checks for updates only the option the files came from", async () => {
		const withChoice = {
			version: "1",
			tasks: [
				{
					type: "choice",
					id: "source",
					name: "Source",
					options: [
						{
							id: "steam",
							name: "Steam",
							tasks: [
								{ type: "download", source: "steam", appId: 1, depotId: 2 },
							],
						},
						{
							id: "torrent",
							name: "Torrent",
							tasks: [
								{ type: "download", source: "torrent", url: "magnet:?x" },
							],
						},
					],
				},
				{ type: "download", source: "https", url: "https://x/patch.zip" },
			],
		} as unknown as InstanceDetails;
		const tracked = async (entry: LibraryEntry) => {
			vi.mocked(outdatedDownloads).mockClear();
			await launchInstance(context(entry, { instanceData: withChoice }));
			const [downloads] = vi.mocked(outdatedDownloads).mock.calls[0] ?? [];
			return downloads?.map((d) => d.download.source);
		};
		expect(await tracked(entryOf({ choices: { source: "torrent" } }))).toEqual([
			"torrent",
			"https",
		]);
		// Nothing picked yet: the first option
		expect(await tracked(entryOf())).toEqual(["steam", "https"]);
	});

	it("does not start without a mod of a required group", async () => {
		const withGroup = {
			...appData,
			modGroups: [
				{ id: "client", name: "Client", exclusive: true, required: true },
			],
			mods: [
				{
					id: "c",
					name: "C",
					when: "install",
					group: "client",
					tasks: [],
				},
			],
		} as unknown as AppDetails;
		const ctx = context(entryOf(), { appData: withGroup });
		await launchInstance(ctx);
		expect(launchGame).not.toHaveBeenCalled();
		expect(ctx.showError).toHaveBeenCalledWith(
			"errors.launcher.required_mod",
			expect.anything(),
		);
	});

	it("does not start when what had to come first failed", async () => {
		vi.mocked(launchRefresh).mockImplementationOnce(async (d) => d);
		const ctx = context(undefined, {
			appData: withLaunchMod(appData),
			enqueue: vi.fn(async () => {
				throw new Error("download failed");
			}),
		});
		await launchInstance(ctx);
		expect(ctx.enqueue).toHaveBeenCalledWith(
			[expect.objectContaining({ modId: "fresh" })],
			expect.objectContaining({ priority: true }),
		);
		expect(launchGame).not.toHaveBeenCalled();
	});

	it("asks to pick the file when nothing looks like the game", async () => {
		const ctx = context(entryOf(), {
			appData: { ...appData, launch: {} },
			findExecutable: vi.fn(async () => undefined),
		});
		await launchInstance(ctx);
		expect(launchGame).not.toHaveBeenCalled();
		expect(ctx.showError).toHaveBeenCalledWith(
			"errors.launcher.executable_not_found",
			expect.anything(),
		);
	});

	it("starts the file found again after an update", async () => {
		vi.mocked(launchRefresh).mockImplementationOnce(async (d) => d);
		const findExecutable = vi
			.fn<LaunchContext["findExecutable"]>()
			.mockResolvedValueOnce("Old.exe")
			.mockResolvedValueOnce("New.exe");
		const ctx = context(entryOf(), {
			appData: withLaunchMod({ ...appData, launch: {} } as AppDetails),
			findExecutable,
		});
		await launchInstance(ctx);
		expect(findExecutable).toHaveBeenCalledTimes(2);
		expect(launchGame).toHaveBeenCalledWith("/g", "New.exe", expect.anything());
	});

	it("does not start when the umu-launcher question is closed", async () => {
		vi.mocked(platform).mockReturnValue("linux");
		const ctx = context(undefined, { offerUmu: vi.fn(async () => false) });
		await launchInstance(ctx);
		expect(ctx.offerUmu).toHaveBeenCalled();
		expect(launchGame).not.toHaveBeenCalled();
	});

	it("does not ask about umu-launcher for a native game", async () => {
		vi.mocked(platform).mockReturnValue("linux");
		const ctx = context(entryOf({ os: "linux" }));
		await launchInstance(ctx);
		expect(ctx.offerUmu).not.toHaveBeenCalled();
		expect(launchGame).toHaveBeenCalledWith(
			"/g",
			"game.x86_64",
			expect.anything(),
		);
	});

	it("drops a pending patch run the registry no longer has", async () => {
		const ctx = context(entryOf({ patchesPending: true }));
		await launchInstance(ctx);
		expect(ctx.library.updateEntry).toHaveBeenCalledWith("game", "1", {
			patchesPending: undefined,
		});
		expect(launchGame).toHaveBeenCalled();
	});

	it("stops while the game is running", async () => {
		const ctx = context(undefined, {
			blockedByRunningGame: vi.fn(async () => true),
		});
		await launchInstance(ctx);
		expect(launchGame).not.toHaveBeenCalled();
	});

	it("tells a link that the instance is not installed", async () => {
		const ctx = context(undefined, {
			fromLink: true,
			validateInstall: vi.fn(async () => false),
		});
		await launchInstance(ctx);
		expect(ctx.showError).toHaveBeenCalledWith(
			"errors.deeplink.not_installed",
			{ params: { game: "Game" } },
		);
		expect(launchGame).not.toHaveBeenCalled();
	});

	it("says nothing when the button finds it not installed", async () => {
		const ctx = context(undefined, {
			validateInstall: vi.fn(async () => false),
		});
		await launchInstance(ctx);
		expect(ctx.showError).not.toHaveBeenCalled();
	});
});

describe("a game a tool opens", () => {
	const tool = {
		id: "eden",
		name: "Eden",
		assets: { logo: "l" },
		platforms: ["switch"],
		launch: { executable: { windows: "eden.exe" }, args: [{ value: "-tool" }] },
		run: { args: [{ value: "-f -g {file}" }] },
		tasks: [
			{ type: "download", source: "https", url: "https://x/eden.zip" },
			{
				type: "patch",
				kind: "files",
				steps: [{ op: "folder", path: "saves" }],
			},
		],
	} as unknown as ToolDetails;
	const rom = {
		...appData,
		platform: "switch",
		launch: { file: "BASE/a b.nsp", args: [{ value: "-game" }] },
	} as unknown as AppDetails;
	const toolEntry = entryOf({
		appId: "eden",
		instanceId: "app",
		installPath: "C:\\s\\eden\\app",
		wrapper: "tool-wrapper",
	});
	const gameEntry = entryOf({ installPath: "C:\\s\\eden\\Games\\game\\1" });
	// The library with the game, and the tool unless left out
	const withTool = (
		entries: LibraryEntry[] = [gameEntry, toolEntry],
		more: Partial<LaunchContext> = {},
	) => {
		const ctx = context(gameEntry, {
			appData: rom,
			resolveInstallDir: vi.fn(async () => gameEntry.installPath),
			...more,
		});
		vi.mocked(ctx.library.getEntry).mockImplementation((appId, instanceId) =>
			entries.find((e) => e.appId === appId && e.instanceId === instanceId),
		);
		ctx.tools.list = [tool];
		return ctx;
	};

	it("starts the tool with the game's file, the game's arguments last", async () => {
		const ctx = withTool();
		await launchInstance(ctx);
		const file = "C:\\s\\eden\\Games\\game\\1\\BASE\\a b.nsp";
		expect(launchGame).toHaveBeenCalledWith(
			"C:\\s\\eden\\app",
			"eden.exe",
			expect.objectContaining({
				extraArgs: ["-tool", "-f", "-g", file, "-game"],
				wrapper: "tool-wrapper",
			}),
		);
		// An emulator complains about a games folder that isn't there
		expect(mkdir).toHaveBeenCalledWith("/s/tool/Games", { recursive: true });
		// Watched as the tool with the game's file
		expect(hideWhilePlaying).toHaveBeenCalledWith({
			dir: "C:\\s\\eden\\app",
			executable: "eden.exe",
			file,
		});
		expect(ctx.running.markStarting).toHaveBeenCalledWith("game", "1");
	});

	it("says so when no registry has a tool for it, and starts nothing", async () => {
		const ctx = withTool();
		ctx.tools.list = [];
		await launchInstance(ctx);
		expect(ctx.showError).toHaveBeenCalledWith(
			"errors.launcher.no_tool",
			expect.anything(),
		);
		expect(launchGame).not.toHaveBeenCalled();
	});

	it("offers the tool when it isn't installed, and starts once it is", async () => {
		const entries = [gameEntry];
		const ctx = withTool(entries);
		await launchInstance(ctx);
		expect(ctx.tools.install).toHaveBeenCalledWith(tool);
		expect(launchGame).not.toHaveBeenCalled();
		vi.mocked(ctx.tools.install).mockImplementationOnce(async () => {
			entries.push(toolEntry);
			return true;
		});
		await launchInstance(ctx);
		expect(launchGame).toHaveBeenCalledWith(
			"C:\\s\\eden\\app",
			"eden.exe",
			expect.anything(),
		);
	});

	it("says the tool is still installing, and starts nothing", async () => {
		const ctx = withTool();
		vi.mocked(ctx.tools.isBusy).mockReturnValue(true);
		await launchInstance(ctx);
		expect(ctx.tools.isBusy).toHaveBeenCalledWith("C:\\s\\eden\\app");
		expect(ctx.showError).toHaveBeenCalledWith(
			"errors.launcher.tool_installing",
			expect.anything(),
		);
		expect(launchGame).not.toHaveBeenCalled();
	});

	it("says a game isn't installed before it offers the tool", async () => {
		const ctx = withTool([gameEntry], {
			fromLink: true,
			validateInstall: vi.fn(async () => false),
		});
		await launchInstance(ctx);
		expect(ctx.showError).toHaveBeenCalledWith(
			"errors.deeplink.not_installed",
			expect.anything(),
		);
		expect(ctx.tools.install).not.toHaveBeenCalled();
	});

	it("says so when no file fits the game's pattern", async () => {
		const ctx = withTool(undefined, {
			appData: { ...rom, launch: { file: "regex:[.]iso$" } } as AppDetails,
			findExecutable: vi.fn(async () => undefined),
		});
		await launchInstance(ctx);
		expect(ctx.showError).toHaveBeenCalledWith(
			"errors.launcher.file_not_found",
			{ params: { game: "Game" } },
		);
		expect(launchGame).not.toHaveBeenCalled();
	});

	it("says so when the tool's program goes missing meanwhile", async () => {
		const ctx = withTool();
		vi.mocked(ctx.tools.findProgram)
			.mockResolvedValueOnce("eden.exe")
			.mockResolvedValue(undefined);
		await launchInstance(ctx);
		expect(ctx.showError).toHaveBeenCalledWith(
			"errors.launcher.tool_missing",
			expect.anything(),
		);
		expect(launchGame).not.toHaveBeenCalled();
	});

	it("leaves the tool's files alone while a game on it runs", async () => {
		const pending = { ...toolEntry, patchesPending: true };
		const idle = withTool([gameEntry, pending]);
		await launchInstance(idle);
		expect(idle.enqueue).toHaveBeenCalledTimes(1);
		expect(vi.mocked(idle.enqueue).mock.calls[0]?.[1]?.patches?.appId).toBe(
			"eden",
		);

		vi.clearAllMocks();
		const busy = withTool([gameEntry, pending]);
		vi.mocked(busy.tools.isRunning).mockResolvedValue(true);
		await launchInstance(busy);
		expect(busy.enqueue).not.toHaveBeenCalled();
		expect(launchGame).toHaveBeenCalled();
	});

	it("names the file on Wine's Z: drive for a Windows tool on Linux", async () => {
		vi.mocked(platform).mockReturnValue("linux");
		const ctx = withTool([
			gameEntry,
			{ ...toolEntry, installPath: "/s/eden/app" },
		]);
		vi.mocked(ctx.resolveInstallDir).mockResolvedValue("/s/eden/Games/game/1");
		await launchInstance(ctx);
		expect(launchedWith()?.extraArgs).toContain(
			"Z:\\s\\eden\\Games\\game\\1\\BASE\\a b.nsp",
		);
	});
});
