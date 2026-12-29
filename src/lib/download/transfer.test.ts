import { beforeEach, describe, expect, it, vi } from "vitest";

const saved = new Map<string, unknown>();

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/api/path", () => ({
	homeDir: vi.fn(async () => "/home"),
	join: vi.fn(async (...parts: string[]) => parts.join("/")),
}));
vi.mock("@tauri-apps/plugin-store", () => ({
	load: vi.fn(async () => ({
		get: async (key: string) => saved.get(key),
		set: async (key: string, value: unknown) => {
			saved.set(key, value);
		},
		has: async (key: string) => saved.has(key),
		save: async () => {},
		delete: async (key: string) => saved.delete(key),
	})),
}));
vi.stubGlobal("localStorage", { getItem: () => null, removeItem: () => {} });

const { invoke } = await import("@tauri-apps/api/core");
const {
	getSteamSpeed,
	getSeedPreferences,
	getSpeedLimits,
	getTorrentPreferences,
	saveTransferred,
	setSeedPreferences,
	setSpeedLimits,
	setSteamSpeed,
	setTorrentPreferences,
	STEAM_SPEEDS,
} = await import("#lib/settings/preferences.js");
const { setLimitWhilePlaying, syncTransferSettings } = await import(
	"#lib/download/transfer.js"
);

beforeEach(() => {
	saved.clear();
	vi.mocked(invoke).mockClear();
});

describe("Steam download speed", () => {
	it("is Normal until changed, and when what was saved is unknown", async () => {
		expect(await getSteamSpeed()).toBe("normal");
		saved.set("steamSpeed", "max");
		expect(await getSteamSpeed()).toBe("normal");
	});

	it("reads back what was saved", async () => {
		await setSteamSpeed("high");
		expect(await getSteamSpeed()).toBe("high");
	});
});

describe("STEAM_SPEEDS", () => {
	const sources = import.meta.glob<string>(
		"../../../src-tauri/src/download/settings.rs",
		{ query: "?raw", import: "default", eager: true },
	);
	const rust = Object.values(sources)[0];

	it("tells the user the numbers the backend uses", () => {
		const numbers = (start: string) => {
			const body = rust.slice(rust.indexOf(start)).split("}")[0];
			const number = (field: string) =>
				Number(body.match(new RegExp(`${field}: (\\d+)`))?.[1]);
			return { workers: number("in_flight"), servers: number("servers") };
		};
		expect(STEAM_SPEEDS).toEqual({
			low: numbers("Self::Low => SteamLimits {"),
			normal: numbers("const NORMAL: Self = Self {"),
			high: numbers("Self::High => SteamLimits {"),
		});
	});
});

describe("syncTransferSettings", () => {
	it("hands the saved settings to the backend", async () => {
		await setSteamSpeed("low");
		await syncTransferSettings();
		expect(invoke).toHaveBeenCalledWith("set_transfer_settings", {
			settings: expect.objectContaining({ steamSpeed: "low" }),
		});
	});
});

describe("torrent settings", () => {
	it("share, use the DHT and any port until changed", async () => {
		expect(await getTorrentPreferences()).toEqual({
			upload: true,
			dht: true,
			upnp: false,
			port: undefined,
		});
	});

	it("save only what changed, and an empty port goes back to any", async () => {
		await setTorrentPreferences({ upload: false, port: 6881 });
		expect(await getTorrentPreferences()).toMatchObject({
			upload: false,
			dht: true,
			port: 6881,
		});
		await setTorrentPreferences({ port: undefined });
		expect(saved.has("torrentPort")).toBe(false);
	});

	it("refuse a port out of range, saving nothing", async () => {
		for (const port of [80, 70000, 1.5])
			await expect(
				setTorrentPreferences({ upnp: true, port }),
			).rejects.toMatchObject({ key: "errors.preferences.torrent_port" });
		expect(saved.has("torrentPort")).toBe(false);
	});

	it("go to the backend with the rest", async () => {
		await setTorrentPreferences({ dht: false, port: 51413 });
		await syncTransferSettings();
		expect(invoke).toHaveBeenCalledWith("set_transfer_settings", {
			settings: {
				steamSpeed: "normal",
				torrent: { upload: true, dht: false, upnp: false, port: 51413 },
				limits: {},
				seed: { enabled: false, ratio: 1, minutes: 60 },
			},
		});
	});
});

describe("speed limits", () => {
	it("are off until set, and when what was saved is out of range", async () => {
		expect(await getSpeedLimits()).toEqual({});
		saved.set("steamDownloadLimit", 0);
		saved.set("uploadLimit", "5");
		expect(await getSpeedLimits()).toEqual({});
	});

	it("are each provider's own", async () => {
		await setSpeedLimits({ steam: 2, http: 5 });
		expect(await getSpeedLimits()).toEqual({ steam: 2, http: 5 });
	});

	it("start from the one limit earlier releases had", async () => {
		saved.set("downloadLimit", 3);
		expect(await getSpeedLimits()).toEqual({ steam: 3, torrent: 3, http: 3 });
		// One cleared stays cleared, and the old one is gone
		await setSpeedLimits({ ...(await getSpeedLimits()), http: undefined });
		expect(saved.has("downloadLimit")).toBe(false);
		expect(await getSpeedLimits()).toEqual({ steam: 3, torrent: 3 });
	});

	it("that are imported win over the one earlier releases had", async () => {
		saved.set("downloadLimit", 3);
		await saveTransferred({ steamDownloadLimit: 8 });
		expect(await getSpeedLimits()).toEqual({ steam: 8, torrent: 3, http: 3 });
		expect(saved.has("downloadLimit")).toBe(false);
	});

	it("refuse a limit out of range, saving none", async () => {
		for (const bad of [0, 0.05, 5000, Number.NaN])
			await expect(
				setSpeedLimits({ steam: 2, upload: bad }),
			).rejects.toMatchObject({ key: "errors.preferences.speed_limit" });
		expect(saved.has("steamDownloadLimit")).toBe(false);
	});

	it("go to the backend in bytes per second, and none is left out", async () => {
		await setSpeedLimits({ torrent: 2.5 });
		await syncTransferSettings();
		expect(invoke).toHaveBeenCalledWith("set_transfer_settings", {
			settings: expect.objectContaining({
				limits: { torrent: 2_621_440 },
			}),
		});
		// Cleared: gone again
		await setSpeedLimits({});
		expect(saved.has("torrentDownloadLimit")).toBe(false);
	});
});

describe("seeding", () => {
	it("is off, at a ratio of 1 or an hour, until changed", async () => {
		expect(await getSeedPreferences()).toEqual({
			enabled: false,
			ratio: 1,
			minutes: 60,
		});
		// What the settings don't offer reads as the default
		saved.set("seedRatio", 7);
		saved.set("seedMinutes", -1);
		expect(await getSeedPreferences()).toMatchObject({ ratio: 1, minutes: 60 });
	});

	it("goes to the backend as saved", async () => {
		await setSeedPreferences({ enabled: true, ratio: 2, minutes: 180 });
		await syncTransferSettings();
		expect(invoke).toHaveBeenCalledWith("set_transfer_settings", {
			settings: expect.objectContaining({
				seed: { enabled: true, ratio: 2, minutes: 180 },
			}),
		});
	});
});

describe("the limit while a game runs", () => {
	const limits = () => {
		const call = vi.mocked(invoke).mock.calls.at(-1)?.[1] as {
			settings: { limits: object };
		};
		return call.settings.limits;
	};

	it("holds each provider to it, but for one with a lower limit", async () => {
		const mb = 1024 * 1024;
		await setSpeedLimits({ steam: 1, http: 10, upload: 5 });
		await setLimitWhilePlaying(2);
		expect(limits()).toEqual({
			steam: mb,
			torrent: 2 * mb,
			http: 2 * mb,
			upload: 5 * mb,
		});
		await setLimitWhilePlaying(undefined);
		expect(limits()).toEqual({ steam: mb, http: 10 * mb, upload: 5 * mb });
		// Nothing to say when it stays the same
		vi.mocked(invoke).mockClear();
		await setLimitWhilePlaying(undefined);
		expect(invoke).not.toHaveBeenCalled();
	});
});
