import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WithAccount } from "#lib/download/auth.js";
import type {
	AppDetails,
	DownloadConfig,
	SteamDownloadConfig,
} from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn(),
	Channel: class {},
}));

const { invoke } = await import("@tauri-apps/api/core");
const { copyLimits, runCopy, steamAppIds, steamGameFor, steamVersion } =
	await import("#lib/instance/steamCopy.js");

const steam = (appId: number) => ({
	type: "download",
	source: "steam",
	appId,
	depotId: 1,
	manifestId: "1",
});
const app = (executable?: Record<string, string>) =>
	({
		id: "game",
		name: "Game",
		launch: { executable, steam: { appId: 480 } },
		instances: [{ version: "1", tasks: [steam(700), steam(700)] }],
	}) as unknown as AppDetails;

const found = (appId: number, present: string[] = []) => ({
	appId,
	name: "Game",
	dir: "/steam",
	size: 1,
	present,
	manifests: {},
});

beforeEach(() => {
	vi.mocked(invoke).mockReset();
});

describe("steamGameFor", () => {
	it("asks for the downloads' apps and the one it runs as, each once", () => {
		const game = app();
		expect(steamAppIds(game, game.instances[0], "windows")).toEqual({
			downloads: [700],
			all: [700, 480],
		});
	});

	it("needs the file the game starts", async () => {
		const game = app({ windows: "Game.exe" });
		vi.mocked(invoke).mockResolvedValue([found(700), found(480, ["Game.exe"])]);
		const picked = await steamGameFor(game, game.instances[0], "windows");
		expect(picked?.appId).toBe(480);
		expect(invoke).toHaveBeenCalledWith("find_steam_games", {
			appIds: [700, 480],
			files: ["Game.exe"],
		});
	});

	it("without one, takes only an app the files download from", async () => {
		const game = app();
		vi.mocked(invoke).mockResolvedValue([found(480)]);
		expect(
			await steamGameFor(game, game.instances[0], "windows"),
		).toBeUndefined();
		vi.mocked(invoke).mockResolvedValue([found(480), found(700)]);
		expect(
			(await steamGameFor(game, game.instances[0], "windows"))?.appId,
		).toBe(700);
	});
});

describe("another version in Steam", () => {
	const depot = (depotId: number, manifestId: string, anonymous?: boolean) =>
		({ ...steam(700), depotId, manifestId, anonymous }) as SteamDownloadConfig;
	const https = {
		type: "download",
		source: "https",
		url: "https://x/1",
	} as unknown as DownloadConfig;
	const game = { manifests: { "1": "10", "2": "20", "9": "90" } };

	it("is told by the manifests of the depots downloaded", () => {
		expect(steamVersion(game, [depot(1, "10"), depot(2, "20")])).toBe("same");
		expect(steamVersion(game, [depot(1, "10"), depot(2, "21")])).toBe("other");
		// A depot Steam didn't install
		expect(steamVersion(game, [depot(3, "30")])).toBe("other");
		expect(steamVersion(game, [https])).toBeUndefined();
	});

	it("limits the copy only when every file is Steam's", () => {
		const kept = { ...app(), keep: ["config.ini"] };
		const wanted = [depot(1, "11")];
		const dlc = depot(5, "50");
		expect(copyLimits(game, kept, wanted, [...wanted, dlc])).toEqual({
			only: [...wanted, dlc],
			keep: ["config.ini"],
		});
		expect(copyLimits(game, kept, [depot(1, "10")], [])).toEqual({});
		expect(copyLimits(game, kept, [...wanted, https], wanted)).toEqual({});
	});

	it("signs in only to read a version that needs it", async () => {
		vi.mocked(invoke).mockResolvedValue(undefined);
		const withAccount = vi.fn((needed, run) =>
			run(needed ? "me" : undefined),
		) as unknown as WithAccount;
		const copy = async (only?: SteamDownloadConfig[]) => {
			await runCopy(
				{
					appId: "game",
					instanceId: "1",
					steamAppId: 700,
					from: "/steam",
					to: "/new",
					only,
				},
				{
					id: "copy",
					signal: new AbortController().signal,
					patchItem: () => {},
					withAccount,
				},
			);
			return vi.mocked(invoke).mock.lastCall?.[1];
		};
		expect(await copy()).toMatchObject({ accountName: null, only: null });
		expect(await copy([depot(1, "11", true)])).toMatchObject({
			accountName: null,
		});
		expect(await copy([depot(1, "11")])).toMatchObject({
			accountName: "me",
			only: [{ depotId: 1, manifestId: "11" }],
		});
	});
});
