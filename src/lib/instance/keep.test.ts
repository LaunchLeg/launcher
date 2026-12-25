import { describe, expect, it, vi } from "vitest";
import type {
	AppDetails,
	InstanceDetails,
	OptionTask,
} from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const {
	carriedMarks,
	editableFiles,
	folderKeep,
	forgetKeptPatched,
	keptPatch,
	withoutCame,
} = await import("#lib/instance/keep.js");
const { instanceSteps } = await import("#lib/instance/choices.js");
const { taskSteps } = await import("#lib/tasks/steps.js");
type KeepRunner = import("#lib/instance/keep.js").KeepRunner;

const app = {
	id: "game",
	name: "Game",
	keep: ["cfg/"],
	mods: [
		{ id: "a", keep: ["BepInEx/config/"] },
		{ id: "b" },
		{ id: "c", keep: ["regex:^saves/"] },
	],
} as unknown as AppDetails;

const download = {
	type: "download",
	source: "https",
	url: "https://x/a.zip",
} as OptionTask;
const patchTask = {
	type: "patch",
	kind: "text",
	file: "cfg/game.ini",
} as OptionTask;

describe("folderKeep", () => {
	it("joins the app's list and every mod's", () => {
		expect(folderKeep(app)).toEqual([
			"cfg/",
			"BepInEx/config/",
			"regex:^saves/",
		]);
		expect(folderKeep({})).toEqual([]);
	});
});

describe("steps", () => {
	const target = { appId: "game", instanceId: "1", installDir: "/g" };

	it("carry the list on the downloads and the patch tasks", () => {
		const steps = taskSteps(
			[download, patchTask],
			{ ...target, os: "windows", keep: ["cfg/"] },
			{ id: (k) => `task:${k}`, when: "install" },
		);
		expect(steps.map((step) => step.keep)).toEqual([["cfg/"], ["cfg/"]]);
		const without = taskSteps(
			[download],
			{ ...target, os: "windows", keep: [] },
			{ id: (k) => `task:${k}`, when: "install" },
		);
		expect(without[0]).not.toHaveProperty("keep");
	});

	it("of an instance carry the app's and its mods' lists", () => {
		const instance = {
			version: "1",
			tasks: [download, patchTask],
		} as unknown as InstanceDetails;
		const steps = instanceSteps(
			app,
			instance,
			{ ...target, os: "windows" },
			undefined,
		);
		expect(steps.map((step) => step.keep)).toEqual([
			folderKeep(app),
			folderKeep(app),
		]);
	});
});

describe("keptPatch", () => {
	const patch = {
		id: "task:1",
		when: "install" as const,
		tasks: [
			{ type: "patch", kind: "text", file: "./cfg/game.ini" },
			{ type: "patch", kind: "script", script: "x" },
		],
	} as unknown as Parameters<typeof keptPatch>[1];
	const runner = (there: string[]): KeepRunner => ({
		stash: vi.fn(),
		restore: vi.fn(),
		find: vi.fn(async () => there),
		match: vi.fn(async (paths: string[]) =>
			paths.filter((path) => path.startsWith("cfg/")),
		),
	});

	it("leaves a patch on no kept file as it is", async () => {
		const run = runner([]);
		await expect(keptPatch("/g", patch, [], [], run)).resolves.toEqual({
			patch,
			kept: [],
		});
		expect(run.match).not.toHaveBeenCalled();
	});

	it("drops only the tasks on kept files already patched and there", async () => {
		const run = runner(["cfg/game.ini"]);
		const { patch: left, kept } = await keptPatch(
			"/g",
			patch,
			["cfg/"],
			["task:1|cfg/game.ini"],
			run,
		);
		expect(left.tasks).toEqual([patch.tasks[1]]);
		expect(kept).toEqual([]);
	});

	it("lets another patch change the same kept file", async () => {
		const run = runner(["cfg/game.ini"]);
		const { patch: left, kept } = await keptPatch(
			"/g",
			{ ...patch, id: "mod:other" },
			["cfg/"],
			["task:1|cfg/game.ini"],
			run,
		);
		expect(left.tasks).toEqual(patch.tasks);
		expect(kept).toEqual(["mod:other|cfg/game.ini"]);
	});
});

describe("carriedMarks", () => {
	it("hold back every patch on a file carried from another version", async () => {
		const run = {
			stash: vi.fn(),
			restore: vi.fn(),
			find: vi.fn(async () => ["cfg/Game.ini"]),
			match: vi.fn(async (paths: string[]) =>
				paths.filter((path) => path.startsWith("cfg/")),
			),
		};
		const patch = {
			id: "task:1",
			when: "install" as const,
			tasks: [{ type: "patch", kind: "text", file: "cfg/game.ini" }],
		} as unknown as Parameters<typeof keptPatch>[1];
		const marks = carriedMarks(["cfg/Game.ini"]);
		expect(marks).toEqual(["*|cfg/game.ini"]);
		const { patch: left } = await keptPatch("/g", patch, ["cfg/"], marks, run);
		expect(left.tasks).toEqual([]);
		// Once it comes anew, it is the new version's
		expect(withoutCame(marks, ["cfg/game.ini"])).toEqual([]);
	});
});

describe("forgetKeptPatched", () => {
	it("forgets the patch runs of one mod only", () => {
		expect(
			forgetKeptPatched("m")({
				keptPatched: [
					"mod:m|cfg/a.ini",
					"mod:m:2|cfg/a.ini",
					"mod:mm|cfg/a.ini",
					"task:1|cfg/a.ini",
				],
			}),
		).toEqual({ keptPatched: ["mod:mm|cfg/a.ini", "task:1|cfg/a.ini"] });
		expect(forgetKeptPatched("m")({ keptPatched: ["mod:m|x"] })).toEqual({
			keptPatched: undefined,
		});
	});
});

describe("editableFiles", () => {
	it("lists the kept and config text files that are there", async () => {
		const find = vi.fn(async (_dir: string, patterns: string[]) =>
			patterns[0] === "cfg/"
				? ["cfg/Game.ini", "cfg/tool.exe", "cfg/user.json"]
				: ["cfg/game.ini", "BepInEx/config/mod.cfg"],
		);
		const run = { stash: vi.fn(), restore: vi.fn(), find, match: vi.fn() };
		await expect(
			editableFiles(
				"/g",
				["cfg/"],
				["cfg\\game.ini", "BepInEx/config/mod.cfg"],
				run,
			),
		).resolves.toEqual({
			editable: [
				{ path: "BepInEx/config/mod.cfg", kept: false },
				{ path: "cfg/Game.ini", kept: true },
				{ path: "cfg/user.json", kept: true },
			],
			anyKept: true,
		});
		// Config files are looked for as paths, never as patterns
		expect(find).toHaveBeenCalledWith("/g", [
			"./cfg/game.ini",
			"./BepInEx/config/mod.cfg",
		]);
	});
});
