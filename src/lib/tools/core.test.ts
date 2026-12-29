import { describe, expect, it } from "vitest";
import {
	gamesDirFiles,
	gameTool,
	registryApps,
	TOOL_VERSION,
	toolApp,
	toolsFor,
	withGamesDir,
} from "#lib/tools/core.js";
import {
	type PatchDetails,
	registrySchema,
	type ToolDetails,
} from "#schema/registry.js";

const tool = {
	id: "r.eden",
	name: "Eden",
	assets: { logo: "/logo.png" },
	platforms: ["switch"],
	launch: { executable: { windows: "eden.exe" } },
	keep: ["user/"],
	run: { args: [{ value: "-f -g {file}" }] },
	tasks: [
		{
			type: "download",
			source: "https",
			url: "https://example.com/eden.zip",
			extract: true,
		},
	],
} as unknown as ToolDetails;

describe("tools", () => {
	it("install as an app with one instance, at a version that never changes", () => {
		const app = toolApp(tool);
		expect(app.id).toBe("r.eden");
		expect(app.instances).toEqual([
			{ version: TOOL_VERSION, name: "Eden", tasks: tool.tasks },
		]);
		expect(app.assets).toEqual({
			logo: "/logo.png",
			card: "/logo.png",
			background: "/logo.png",
			icon: undefined,
		});
		expect(app.keep).toEqual(["user/"]);
		// The same app each time, sharing the tool's tasks
		expect(toolApp(tool)).toBe(app);
		expect(app.instances[0].tasks).toBe(tool.tasks);
	});

	it("offer their presets as an app does", () => {
		const presets = [{ id: "w", name: "Windowed", args: [{ value: "-w" }] }];
		const presetGroups = [{ id: "g", name: "G", exclusive: true }];
		const app = toolApp({ ...tool, presets, presetGroups });
		expect(app.presets).toBe(presets);
		expect(app.presetGroups).toBe(presetGroups);
	});

	it("come after a registry's games, and the registry reads back the same", () => {
		const registry = registrySchema.parse({
			id: "r",
			name: "R",
			description: "",
			apps: [],
			tools: [tool],
		});
		expect(registryApps(registry).map((app) => app.id)).toEqual(["r.eden"]);
		expect(registrySchema.parse(JSON.parse(JSON.stringify(registry)))).toEqual(
			registry,
		);
	});

	it("open the games of the platforms they list, whatever the spelling", () => {
		const other = { ...tool, id: "r.dos", platforms: ["dos"] } as ToolDetails;
		expect(toolsFor({ platform: "Switch" }, [tool, other])).toEqual([tool]);
		expect(toolsFor({ platform: "ps2" }, [tool, other])).toEqual([]);
		expect(toolsFor({}, [tool, other])).toEqual([]);
	});

	it("take a game under the one installed, else the first", () => {
		const other = { ...tool, id: "r.yuzu" } as ToolDetails;
		const game = { platform: "switch" };
		expect(gameTool(game, [tool, other], () => false)).toBe(tool);
		expect(gameTool(game, [tool, other], (id) => id === "r.yuzu")).toBe(other);
		expect(gameTool({ platform: "ps2" }, [tool], () => true)).toBeUndefined();
	});

	it("get their games folder in config values, with / slashes", () => {
		const patch = {
			id: "task:1",
			when: "install",
			tasks: [
				{
					type: "patch",
					kind: "ini",
					file: "user\\config\\qt-config.ini",
					set: [
						{ path: ["UI", "size"], value: 1 },
						{ path: ["UI", "dir"], value: "{gamesDir}" },
						{ path: ["UI", "list"], value: ["{gamesDir}/a"] },
					],
				},
				{ type: "patch", kind: "script", content: "echo {gamesDir}" },
			],
		} as unknown as PatchDetails;
		const done = withGamesDir(patch, "D:\\Eden\\Games");
		expect(done.tasks[0]).toMatchObject({
			set: [
				{ value: 1 },
				{ value: "D:/Eden/Games" },
				{ value: ["D:/Eden/Games/a"] },
			],
		});
		const xml = {
			...patch,
			tasks: [
				{
					type: "patch",
					kind: "xml",
					file: "settings.xml",
					add: [
						{ path: ["c", "Paths", "Entry"], value: "{gamesDir}" },
						{ path: ["c", "Paths", "Entry"], value: { "@at": "{gamesDir}" } },
					],
				},
			],
		} as unknown as PatchDetails;
		expect(withGamesDir(xml, "D:\\Games").tasks[0]).toMatchObject({
			add: [{ value: "D:/Games" }, { value: { "@at": "D:/Games" } }],
		});
		expect(gamesDirFiles({ tasks: xml.tasks })).toEqual(["settings.xml"]);
		// A script is approved by its content: left as it is
		expect(done.tasks[1]).toBe(patch.tasks[1]);
		expect(withGamesDir({ ...patch, tasks: [] }, "x").tasks).toEqual([]);
		expect(gamesDirFiles({ tasks: patch.tasks })).toEqual([
			"user/config/qt-config.ini",
		]);
	});

	it("open the game a launch.tool names, the user's pick first, and never without run", () => {
		const other = { ...tool, id: "r.yuzu" } as ToolDetails;
		const silent = { ...tool, id: "r.silent", run: undefined } as ToolDetails;
		expect(toolsFor({ platform: "switch" }, [silent])).toEqual([]);
		expect(
			toolsFor({ launch: { tool: "r.yuzu" } } as never, [tool, other]),
		).toEqual([other]);
		expect(
			gameTool({ platform: "switch" }, [tool, other], (id) => id === "r.eden", {
				picked: "r.yuzu",
			}),
		).toBe(other);
	});
});
