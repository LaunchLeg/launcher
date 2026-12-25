import { describe, expect, it, vi } from "vitest";
import type { LibraryEntry } from "#schema/library.js";
import type {
	AppDetails,
	InstanceDetails,
	ToolDetails,
} from "#schema/registry.js";

vi.mock("@tauri-apps/plugin-os", () => ({ platform: vi.fn(() => "windows") }));

const { launchTarget, runningAs } = await import("#lib/tools/target.js");

const tool = (id: string) =>
	({
		id,
		name: id,
		assets: { logo: "l" },
		platforms: ["switch"],
		launch: { executable: { windows: `${id}.exe` } },
		run: { args: [{ value: "{file}" }] },
		tasks: [],
	}) as unknown as ToolDetails;
const instance = { version: "1", tasks: [] } as unknown as InstanceDetails;
const game = {
	id: "game",
	name: "Game",
	platform: "switch",
	launch: { file: "BASE/a.nsp" },
	instances: [instance],
} as unknown as AppDetails;
const entry = (fields: Partial<LibraryEntry>) =>
	({ os: "windows", instanceId: "app", ...fields }) as LibraryEntry;
const gameEntry = entry({
	appId: "game",
	instanceId: "1",
	installPath: "C:\\g",
});

describe("what runs for a game", () => {
	it("is the tool it is set to, with its file", () => {
		const entries = [
			gameEntry,
			entry({ appId: "eden", installPath: "C:\\eden" }),
			entry({ appId: "ryu", installPath: "C:\\ryu" }),
		];
		const tools = [tool("eden"), tool("ryu")];
		expect(launchTarget(game, instance, gameEntry, tools, entries)).toEqual({
			dir: "C:\\eden",
			executable: "eden.exe",
			file: "C:\\g\\BASE\\a.nsp",
		});
		const picked = { ...gameEntry, tool: "ryu" };
		expect(launchTarget(game, instance, picked, tools, entries)?.dir).toBe(
			"C:\\ryu",
		);
	});

	it("is nothing while its tool isn't installed, and its own program otherwise", () => {
		expect(
			launchTarget(game, instance, gameEntry, [tool("eden")], [gameEntry]),
		).toBeUndefined();
		const own = {
			...game,
			launch: { executable: { windows: "game.exe" } },
		} as unknown as AppDetails;
		expect(launchTarget(own, instance, gameEntry, [], [gameEntry])).toEqual({
			dir: "C:\\g",
			executable: "game.exe",
		});
		// Only a game a tool opens has one apart from its folder for a move
		expect(runningAs([own], [], [gameEntry], gameEntry)).toBeUndefined();
	});
});
