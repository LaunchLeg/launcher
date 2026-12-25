import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadOptions } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type {
	RegistryDetails,
	ReleaseDownloadConfig,
} from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn() }));

const { invoke } = await import("@tauri-apps/api/core");
const { forgetLookups, releaseRecord, resolveReleases } = await import(
	"#lib/download/release.js"
);
const { launchRefresh, outdatedDownloads, resolveChecksums } = await import(
	"#lib/download/checksums.js"
);
const { downloadKey } = await import("#lib/download/items.js");

const HASH = "c".repeat(64);
const V1 = "https://github.com/o/r/releases/download/v1/mod.zip";
const V2 = "https://github.com/o/r/releases/download/v2/mod.zip";

const release = (
	more: Partial<ReleaseDownloadConfig> = {},
): ReleaseDownloadConfig => ({
	type: "download",
	source: "release",
	repo: "o/r",
	file: "mod.zip",
	...more,
});

const options = (download: ReleaseDownloadConfig): DownloadOptions =>
	({
		instanceId: "1",
		installDir: "/g",
		os: "windows",
		download,
	}) as unknown as DownloadOptions;

const entryWith = (key: string, record: string) =>
	({ checksums: { [key]: record } }) as unknown as LibraryEntry;

// Releases the forge has: each file name to the address and hash it gives
let forge: Record<
	string,
	{ tag: string; url: string; digest?: string; size?: number }
>;
let lookups: unknown[];

beforeEach(() => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	forge = { "mod.zip": { tag: "v2", url: V2 } };
	lookups = [];
	forgetLookups();
	vi.mocked(invoke).mockImplementation(async (cmd, args) => {
		if (cmd === "scoped_checksums") {
			const { downloads } = args as { downloads: { checksum: unknown }[] };
			return downloads.map((d) => d.checksum);
		}
		if (cmd === "resolve_release") {
			lookups.push(args);
			const { downloads } = args as { downloads: string[][] };
			return downloads.map((files) => ({
				tag: forge[files[0]]?.tag ?? "v2",
				assets: files.map((file) => {
					const asset = forge[file];
					return asset ? { name: file, size: 5, ...asset } : null;
				}),
			}));
		}
		throw new Error(`unexpected ${cmd}`);
	});
});

describe("resolveReleases", () => {
	it("looks each release up once for all of its files", async () => {
		forge["mod.dll"] = { tag: "v2", url: `${V2}.dll` };
		const zip = release();
		const dll = release({ file: "mod.dll" });
		const other = release({ repo: "o/other" });
		await resolveReleases([zip, dll, other], [], true);
		expect(lookups).toHaveLength(2);
		expect(lookups[0]).toMatchObject({ downloads: [["mod.zip"], ["mod.dll"]] });
		expect(zip.resolved).toEqual({
			tag: "v2",
			name: "mod.zip",
			url: V2,
			size: 5,
		});
		expect(dll.resolved?.url).toBe(`${V2}.dll`);
	});

	it("doesn't take a size of 0, a forge's for a file it only links to", async () => {
		forge["eden.zip"] = { tag: "v2", url: `${V2}.eden`, size: 0 };
		const linked = release({ file: "eden.zip" });
		await resolveReleases([linked], [], true);
		expect(linked.resolved?.url).toBe(`${V2}.eden`);
		expect(linked.resolved?.size).toBeUndefined();
	});

	it("keeps what was found before when it cannot look", async () => {
		const before = release({
			resolved: { tag: "v1", name: "mod.zip", url: V1 },
		});
		// Not fetching: the registry's own value never counts
		const fresh = release({
			resolved: { tag: "evil", name: "x", url: "https://evil.example/x" },
		});
		await resolveReleases([fresh], [before], false);
		expect(fresh.resolved?.url).toBe(V1);
		expect(lookups).toHaveLength(0);

		vi.mocked(invoke).mockRejectedValueOnce("errors.download.release_failed");
		const offline = release();
		await resolveReleases([offline], [before], true);
		expect(offline.resolved?.url).toBe(V1);
	});

	it("looks a release up again only after a while", async () => {
		const first = release();
		await resolveReleases([first], [], true);
		const again = release();
		await resolveReleases([again], [first], true);
		expect(lookups).toHaveLength(1);
		expect(again.resolved?.url).toBe(V2);
		// A file it never looked for is looked up right away
		const other = release({ file: "other.zip" });
		await resolveReleases([again, other], [first], true);
		expect(lookups).toHaveLength(2);
	});

	it("picks an archive's parts along with its file", async () => {
		forge["game.part1.rar"] = { tag: "v2", url: `${V2}.1` };
		forge["game.part2.rar"] = { tag: "v2", url: `${V2}.2` };
		const split = release({
			file: "game.part1.rar",
			parts: ["game.part2.rar"],
			extract: {},
		});
		await resolveReleases([split], [], true);
		expect(lookups).toEqual([
			expect.objectContaining({
				downloads: [["game.part1.rar", "game.part2.rar"]],
			}),
		]);
		expect(split.resolved).toEqual({
			tag: "v2",
			name: "game.part1.rar",
			url: `${V2}.1`,
			// Both parts
			size: 10,
			parts: [{ name: "game.part2.rar", url: `${V2}.2`, size: 5 }],
		});

		// A part added since is looked up, not taken from before
		forge["game.part3.rar"] = { tag: "v2", url: `${V2}.3` };
		const more = release({
			file: "game.part1.rar",
			parts: ["game.part2.rar", "game.part3.rar"],
			extract: {},
		});
		await resolveReleases([more], [split], true);
		expect(lookups).toHaveLength(2);
		expect(more.resolved?.parts?.map((part) => part.url)).toEqual([
			`${V2}.2`,
			`${V2}.3`,
		]);

		// A part the release lacks leaves nothing to download
		forgetLookups();
		const broken = release({
			file: "game.part1.rar",
			parts: ["game.part9.rar"],
			extract: {},
		});
		await resolveReleases([broken], [], true);
		expect(broken.resolved).toBeUndefined();
	});

	it("lets each download take its file from another release", async () => {
		forge["linux.tar.gz"] = { tag: "v1", url: V1 };
		const win = release({ older: true });
		const linux = release({ file: "linux.tar.gz", older: true });
		await resolveReleases([win, linux], [], true);
		expect(lookups).toEqual([
			expect.objectContaining({
				older: true,
				downloads: [["mod.zip"], ["linux.tar.gz"]],
			}),
		]);
		expect(win.resolved?.tag).toBe("v2");
		expect(linux.resolved?.tag).toBe("v1");
	});

	it("drops the file once the release has none that matches", async () => {
		const before = release({
			resolved: { tag: "v1", name: "mod.zip", url: V1 },
		});
		const gone = release({ file: "missing.zip" });
		await resolveReleases([gone], [{ ...before, file: "missing.zip" }], true);
		expect(gone.resolved).toBeUndefined();
	});
});

describe("release updates", () => {
	it("takes the forge's hash as the checksum", async () => {
		forge["mod.zip"].digest = `sha256:${HASH}`;
		const dl = release();
		const registry = {
			id: "r",
			apps: [{ instances: [{ tasks: [dl] }], mods: [] }],
		} as unknown as RegistryDetails;
		await resolveChecksums(registry, null, true);
		expect(dl.resolvedChecksum).toBe(`sha256:${HASH}`);
		// Its own checksum comes first
		const own = release({ checksum: HASH });
		await resolveChecksums(
			{
				id: "r",
				apps: [{ instances: [{ tasks: [own] }], mods: [] }],
			} as unknown as RegistryDetails,
			null,
			true,
		);
		expect(own.resolvedChecksum).toBe(HASH);
	});

	it("compares the file's address when there is no checksum", async () => {
		const dl = release({ resolved: { tag: "v2", name: "mod.zip", url: V2 } });
		const key = downloadKey(dl);
		expect(await outdatedDownloads([options(dl)], entryWith(key, V1))).toEqual([
			options(dl),
		]);
		expect(await outdatedDownloads([options(dl)], entryWith(key, V2))).toEqual(
			[],
		);
	});

	it("compares the addresses of an archive's parts too", async () => {
		const resolved = {
			tag: "v2",
			name: "game.part1.rar",
			url: `${V2}.1`,
			parts: [{ name: "game.part2.rar", url: `${V2}.2` }],
		};
		const dl = release({ parts: ["game.part2.rar"], extract: {}, resolved });
		const key = downloadKey(dl);
		// What the download recorded once installed is current
		const installed = releaseRecord(resolved);
		expect(installed).toBe(`${V2}.1\n${V2}.2`);
		expect(
			await outdatedDownloads([options(dl)], entryWith(key, installed)),
		).toEqual([]);
		// A part from another release is an update
		expect(
			await outdatedDownloads(
				[options(dl)],
				entryWith(key, `${V2}.1\n${V1}.2`),
			),
		).toHaveLength(1);
	});

	it("compares the checksum when there is one", async () => {
		const dl = release({
			resolved: { tag: "v2", name: "mod.zip", url: V2 },
			resolvedChecksum: `sha256:${HASH}`,
		});
		const key = downloadKey(dl);
		expect(
			await outdatedDownloads([options(dl)], entryWith(key, `sha256:${HASH}`)),
		).toEqual([]);
		expect(
			await outdatedDownloads([options(dl)], entryWith(key, V1)),
		).toHaveLength(1);
	});

	it("never reports an update for a release it could not look up", async () => {
		const dl = release();
		expect(
			await outdatedDownloads([options(dl)], entryWith(downloadKey(dl), V1)),
		).toEqual([]);
	});

	it("keeps the same identity whichever release is the latest", () => {
		expect(
			downloadKey(
				release({ resolved: { tag: "v1", name: "mod.zip", url: V1 } }),
			),
		).toBe(
			downloadKey(
				release({ resolved: { tag: "v2", name: "mod.zip", url: V2 } }),
			),
		);
		expect(downloadKey(release({ release: "v1" }))).not.toBe(
			downloadKey(release()),
		);
	});

	it.each([true, false])(
		"refreshes a launch file only when it changed (extract: %s)",
		async (extract) => {
			const dl = release({
				extract: extract ? {} : undefined,
				resolved: { tag: "v2", name: "mod.zip", url: V2 },
			});
			const key = downloadKey(dl);
			expect(await launchRefresh([options(dl)], entryWith(key, V2))).toEqual(
				[],
			);
			expect(
				await launchRefresh([options(dl)], entryWith(key, V1)),
			).toHaveLength(1);
		},
	);
});
