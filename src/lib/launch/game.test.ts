import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api", () => ({ path: {} }));
vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn(async () => "native"),
	Channel: class {
		onmessage: (message: unknown) => void = () => {};
	},
}));
vi.mock("@tauri-apps/plugin-fs", () => ({}));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: vi.fn(() => "windows") }));

const { invoke } = await import("@tauri-apps/api/core");
const { platform } = await import("@tauri-apps/plugin-os");
const { launchGame, runPrefixTool } = await import("#lib/launch/game.js");

interface Sent {
	request: Record<string, unknown>;
	channel: { onmessage: (message: unknown) => void };
}

const sent = () => vi.mocked(invoke).mock.lastCall?.[1] as unknown as Sent;

beforeEach(() => {
	vi.mocked(invoke).mockClear();
	vi.mocked(platform).mockReturnValue("windows");
});

describe("starting a game", () => {
	it("names the folder, the file and the arguments", async () => {
		const runner = await launchGame("/g", "bin/game.exe", {
			args: '-a "b c"',
			extraArgs: ["100% (x)"],
			env: { A: "1" },
			wrapper: "gamemoderun mangohud",
			proton: { tool: "/p", legacy: "9", default: "/d", log: true },
			logName: "game-1",
		});
		expect(runner).toBe("native");
		expect(vi.mocked(invoke).mock.lastCall?.[0]).toBe("start_game");
		expect(sent().request).toEqual({
			dir: "/g",
			executable: "bin/game.exe",
			args: ["-a", "b c", "100% (x)"],
			variant: "windows",
			env: { A: "1" },
			wrapper: ["gamemoderun", "mangohud"],
			tool: "/p",
			legacyTool: "9",
			defaultTool: "/d",
			prefix: undefined,
			protonLog: true,
			steamRuntime: undefined,
			logName: "game-1",
		});
	});

	it("passes on how it ended", async () => {
		const onExit = vi.fn();
		const onFailure = vi.fn();
		await launchGame("/g", "game.exe", { onExit, onFailure });
		sent().channel.onmessage({ event: "exited" });
		expect(onExit).toHaveBeenCalledOnce();
		expect(onFailure).not.toHaveBeenCalled();
		sent().channel.onmessage({
			event: "failed",
			data: {
				key: "errors.launcher.game_exited",
				params: { code: "3", log: "/l" },
			},
		});
		expect(onFailure.mock.lastCall?.[0]).toMatchObject({
			key: "errors.launcher.game_exited",
			params: { code: "3", log: "/l" },
		});
	});

	it("starts nothing on another system", async () => {
		vi.mocked(platform).mockReturnValue("macos");
		expect(await launchGame("/g", "game")).toBe(false);
		expect(invoke).not.toHaveBeenCalled();
	});

	it("gives a failure without a key the launch's", async () => {
		vi.mocked(invoke).mockRejectedValueOnce("no");
		await expect(launchGame("/g", "game.exe")).rejects.toMatchObject({
			key: "errors.launcher.launch_failed",
		});
	});
});

it("keeps a prefix tool apart from its Proton build", async () => {
	await runPrefixTool("/g", "game.exe", "winetricks", {
		verbs: "corefonts vcrun2022",
		proton: { tool: "/p" },
	});
	expect(sent().request).toMatchObject({
		action: "winetricks",
		tool: "/p",
		verbs: ["corefonts", "vcrun2022"],
	});
});
