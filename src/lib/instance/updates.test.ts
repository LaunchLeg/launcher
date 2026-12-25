import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails } from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn() }));
vi.mock("@tauri-apps/plugin-os", () => ({ platform: () => "windows" }));
vi.mock("#lib/launch/instance.js", () => ({
	trackedDownloads: (
		{ instanceData }: { instanceData: { downloads: unknown[] } },
		_entry: unknown,
	) => instanceData.downloads.map((download) => ({ download })),
}));

const { invoke } = await import("@tauri-apps/api/core");
const { checkKey, findOutdated, updateTarget } = await import(
	"#lib/instance/updates.js"
);

const HASH = "a".repeat(64);

const apps = [
	{
		id: "game",
		name: "Game",
		instances: [
			{
				version: "1",
				downloads: [
					{ source: "https", url: "https://x/a", resolvedChecksum: HASH },
					// Only its host knows the name it is saved as
					{
						source: "page",
						url: "https://host/f/1",
						resolvedChecksum: { "a.bin": HASH },
					},
				],
			},
		],
	},
] as unknown as AppDetails[];

const entry = (over: Partial<LibraryEntry> = {}) =>
	({
		appId: "game",
		instanceId: "1",
		os: "windows",
		installPath: "/g",
		status: "installed",
		...over,
	}) as LibraryEntry;

beforeEach(() => {
	vi.mocked(invoke).mockReset();
	vi.mocked(invoke).mockImplementation(async (command, args) => {
		if (command !== "scoped_checksums") throw new Error(`asked ${command}`);
		const { downloads } = args as { downloads: { checksum: unknown }[] };
		return downloads.map((d) => d.checksum);
	});
});

describe("updateTarget", () => {
	it("is an installed game the registry still has", () => {
		expect(updateTarget(apps, entry())?.appData.id).toBe("game");
		expect(updateTarget(apps, entry({ status: "incomplete" }))).toBeUndefined();
		expect(updateTarget(apps, entry({ instanceId: "2" }))).toBeUndefined();
		expect(updateTarget(apps, entry({ appId: "gone" }))).toBeUndefined();
	});
});

describe("findOutdated", () => {
	it("finds newer files without asking any file host", async () => {
		const target = updateTarget(apps, entry());
		if (!target) throw new Error("no target");
		const outdated = await findOutdated(target, entry());
		expect(outdated.map((o) => o.download.source)).toEqual(["https"]);
		expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual([
			"scoped_checksums",
		]);
		const current = entry({ checksums: { "https:https://x/a:": HASH } });
		expect(await findOutdated(target, current)).toEqual([]);
	});
});

describe("checkKey", () => {
	it("changes with the files, not with playing", () => {
		expect(checkKey(entry({ lastLaunchedAt: "2026" }))).toBe(checkKey(entry()));
		expect(checkKey(entry({ checksums: { a: HASH } }))).not.toBe(
			checkKey(entry()),
		);
	});
});
