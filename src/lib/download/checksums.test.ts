import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadOptions } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const { invoke } = await import("@tauri-apps/api/core");
const {
	launchRefresh,
	outdatedDownloads,
	parseChecksums,
	resolveChecksums,
	withFetchedChecksum,
	sameChecksum,
} = await import("#lib/download/checksums.js");
const { downloadKey } = await import("#lib/download/items.js");

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

const https = (
	url: string,
	resolvedChecksum?: string,
	extract = false,
): DownloadOptions =>
	({
		instanceId: "1",
		installDir: "/g",
		os: "windows",
		download: { source: "https", url, resolvedChecksum, extract },
	}) as unknown as DownloadOptions;

const entryWith = (checksums: Record<string, string>) =>
	({ checksums }) as unknown as LibraryEntry;

beforeEach(() => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	// The backend's scoping, for single hashes: the hash itself
	vi.mocked(invoke).mockImplementation(async (cmd, args) => {
		if (cmd !== "scoped_checksums") throw new Error(`unexpected ${cmd}`);
		const { downloads } = args as { downloads: { checksum: unknown }[] };
		return downloads.map((d) => d.checksum);
	});
});

describe("parseChecksums", () => {
	it("reads a hash, a map, JSON and sha256sum output", () => {
		expect(parseChecksums(` sha256:${HASH_A} `, "t")).toBe(`sha256:${HASH_A}`);
		expect(parseChecksums({ "a/b.dll": HASH_A }, "t")).toEqual({
			"a/b.dll": HASH_A,
		});
		expect(parseChecksums(JSON.stringify({ x: HASH_B }), "t")).toEqual({
			x: HASH_B,
		});
		expect(
			parseChecksums(`${HASH_A}  dir\\one.dll\n${HASH_B} *two.dll\n`, "t"),
		).toEqual({ "dir/one.dll": HASH_A, "two.dll": HASH_B });
	});

	it("drops bad hashes and paths that leave the instance", () => {
		expect(
			parseChecksums({ "../x": HASH_A, ok: "nothex", good: HASH_B }, "t"),
		).toEqual({ good: HASH_B });
		expect(parseChecksums("not a checksum", "t")).toBeUndefined();
		expect(parseChecksums(42, "t")).toBeUndefined();
	});
});

describe("sameChecksum", () => {
	it("compares maps whatever their order", () => {
		expect(
			sameChecksum({ a: HASH_A, b: HASH_B }, { b: HASH_B, a: HASH_A }),
		).toBe(true);
		expect(sameChecksum({ a: HASH_A }, { a: HASH_B })).toBe(false);
		expect(sameChecksum(HASH_A, { a: HASH_A })).toBe(false);
		expect(sameChecksum(undefined, undefined)).toBe(true);
	});
});

describe("outdatedDownloads", () => {
	it("lists downloads whose record is missing or differs", async () => {
		const current = https("https://x/current", HASH_A);
		const changed = https("https://x/changed", HASH_B);
		const missing = https("https://x/missing", HASH_A);
		const unchecked = https("https://x/none");
		const entry = entryWith({
			"https:https://x/current:": HASH_A,
			"https:https://x/changed:": HASH_A,
		});
		const outdated = await outdatedDownloads(
			[current, changed, missing, unchecked],
			entry,
		);
		expect(outdated).toEqual([changed, missing]);
	});

	it("leaves an installed file whose updates are off, whatever is newest", async () => {
		const nightly = (more: object) =>
			({
				instanceId: "1",
				installDir: "/g",
				os: "windows",
				download: {
					source: "actions",
					repo: "o/r",
					workflow: "build.yml",
					branch: "main",
					artifact: "app",
					resolvedChecksum: HASH_B,
					...more,
				},
			}) as unknown as DownloadOptions;
		const quiet = nightly({ updates: false });
		const entry = entryWith({ [downloadKey(quiet.download)]: HASH_A });
		expect(await outdatedDownloads([quiet], entry)).toEqual([]);
		expect(await launchRefresh([quiet], entry)).toEqual([]);
		// Never installed: it still has to come
		expect(await outdatedDownloads([quiet], undefined)).toEqual([quiet]);
		expect(await launchRefresh([quiet], undefined)).toEqual([quiet]);
		// The registry's own checksum is a version, as is any without the flag
		for (const tracked of [
			nightly({ updates: false, checksum: HASH_B }),
			nightly({}),
		])
			expect(await outdatedDownloads([tracked], entry)).toEqual([tracked]);
	});

	it("asks the backend nothing when no download has a checksum", async () => {
		expect(await outdatedDownloads([https("https://x/a")], undefined)).toEqual(
			[],
		);
		expect(invoke).not.toHaveBeenCalled();
	});
});

describe("launchRefresh", () => {
	it("leaves out an extracted archive whose record is current", async () => {
		const archive = https("https://x/mod.zip", HASH_A, true);
		const plain = https("https://x/file.dll", HASH_A);
		const entry = entryWith({ "https:https://x/mod.zip:": HASH_A });
		expect(await launchRefresh([archive, plain], entry)).toEqual([plain]);
		expect(await launchRefresh([archive, plain], undefined)).toEqual([
			archive,
			plain,
		]);
	});
});

describe("withFetchedChecksum", () => {
	const download = {
		source: "https",
		url: "https://x/game.zip",
		extract: true,
		checksum: "https://x/sums.json",
	};
	const options = {
		instanceId: "1",
		installDir: "/g",
		keep: ["cfg/"],
		download,
	} as unknown as DownloadOptions;

	it("fetches a checksum not looked up yet, without the kept files", async () => {
		vi.mocked(invoke).mockImplementation(async (cmd) =>
			cmd === "fetch_checksums"
				? JSON.stringify({ "cfg/game.ini": HASH_A, "bin/game.dll": HASH_B })
				: ["cfg/game.ini"],
		);
		const { download: fetched } = await withFetchedChecksum(options);
		expect(fetched.resolvedChecksum).toEqual({ "bin/game.dll": HASH_B });
	});

	it("asks for nothing when the checksum is known", async () => {
		vi.mocked(invoke).mockClear();
		const known = {
			...options,
			download: { ...download, resolvedChecksum: HASH_A },
		} as unknown as DownloadOptions;
		expect(await withFetchedChecksum(known)).toBe(known);
		expect(invoke).not.toHaveBeenCalled();
	});
});

describe("resolveChecksums", () => {
	it("keeps a fetched checksum only for the same file", async () => {
		const registryOf = (url: string, resolvedChecksum?: string) =>
			({
				id: "r",
				apps: [
					{
						id: "game",
						instances: [
							{
								version: "1",
								tasks: [
									{
										type: "download",
										source: "https",
										url,
										checksum: "https://x/sums",
										resolvedChecksum,
									},
								],
							},
						],
					},
				],
			}) as unknown as Parameters<typeof resolveChecksums>[0];
		const checksumOf = (registry: ReturnType<typeof registryOf>) => {
			const [task] = registry.apps[0].instances[0].tasks ?? [];
			return (task as DownloadOptions["download"]).resolvedChecksum;
		};
		const before = registryOf("https://x/v1.zip", HASH_A);
		const same = registryOf("https://x/v1.zip");
		await resolveChecksums(same, before, false);
		expect(checksumOf(same)).toBe(HASH_A);
		const newer = registryOf("https://x/v2.zip");
		await resolveChecksums(newer, before, false);
		expect(checksumOf(newer)).toBeUndefined();
	});

	it("leaves the files the player keeps out of the maps", async () => {
		const own = {
			type: "download",
			source: "https",
			url: "https://x/game.zip",
			extract: true,
			checksum: { "cfg/game.ini": HASH_A, "bin/game.dll": HASH_B },
		};
		const modFile = {
			type: "download",
			source: "https",
			url: "https://x/mod.zip",
			extract: true,
			checksum: { "BepInEx/config/mod.cfg": HASH_A },
		};
		const registry = {
			id: "r",
			apps: [
				{
					id: "game",
					keep: ["cfg/"],
					instances: [{ version: "1", tasks: [own] }],
					mods: [
						{ id: "m", keep: ["regex:^BepInEx/config/"], tasks: [modFile] },
					],
				},
			],
		} as unknown as Parameters<typeof resolveChecksums>[0];
		const matched: unknown[] = [];
		vi.mocked(invoke).mockImplementation(async (cmd, args) => {
			if (cmd === "match_files") {
				const { paths, patterns } = args as {
					paths: string[];
					patterns: string[];
				};
				matched.push(patterns);
				return paths.filter(
					(path) =>
						path.startsWith("cfg/") || path.startsWith("BepInEx/config/"),
				);
			}
			if (cmd === "scoped_checksums") {
				const { downloads } = args as { downloads: { checksum: unknown }[] };
				return downloads.map((d) => d.checksum);
			}
			throw new Error(`unexpected ${cmd}`);
		});
		await resolveChecksums(registry, null, false);

		// The app's keep and every mod's, for every download of the app
		expect(matched).toEqual([["cfg/", "regex:^BepInEx/config/"]]);
		const resolved = own as unknown as DownloadOptions["download"];
		expect(resolved.resolvedChecksum).toEqual({ "bin/game.dll": HASH_B });
		// Nothing left to check is no checksum
		expect(
			(modFile as unknown as DownloadOptions["download"]).resolvedChecksum,
		).toBeUndefined();

		// What an install records is what the next check expects
		const options = {
			instanceId: "1",
			installDir: "/g",
			download: resolved,
		} as DownloadOptions;
		const entry = {
			checksums: { [downloadKey(resolved)]: { "bin/game.dll": HASH_B } },
		} as unknown as LibraryEntry;
		await expect(outdatedDownloads([options], entry)).resolves.toEqual([]);
	});
});
