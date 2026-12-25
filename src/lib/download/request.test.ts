import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadOptions } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type {
	RegistryDetails,
	RequestDownloadConfig,
} from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn() }));

const { invoke } = await import("@tauri-apps/api/core");
const { resolveRequests } = await import("#lib/download/request.js");
const { outdatedDownloads, resolveChecksums } = await import(
	"#lib/download/checksums.js"
);
const { downloadKey } = await import("#lib/download/items.js");

const API = "https://example.com/api/latest";
const V1 = "https://cdn.example.com/v1/mod.zip";
const V2 = "https://cdn.example.com/v2/mod.zip";

const request = (
	more: Partial<RequestDownloadConfig> = {},
): RequestDownloadConfig => ({
	type: "download",
	source: "request",
	url: API,
	key: "url",
	...more,
});

const options = (download: RequestDownloadConfig): DownloadOptions =>
	({
		instanceId: "1",
		installDir: "/g",
		os: "windows",
		download,
	}) as unknown as DownloadOptions;

// What the API answers: each key, or the value matched, to the file it holds
let answer: Record<string, string | object>;
let requests: unknown[];

beforeEach(() => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	answer = { url: V2 };
	requests = [];
	vi.mocked(invoke).mockImplementation(async (cmd, args) => {
		if (cmd === "scoped_checksums") {
			const { downloads } = args as { downloads: { checksum: unknown }[] };
			return downloads.map((d) => d.checksum);
		}
		if (cmd === "resolve_request") {
			requests.push(args);
			const { files } = args as {
				files: { key: string; match?: { value: string } }[];
			};
			return files.map(({ key, match }) => {
				const file = answer[match?.value ?? key];
				return typeof file === "string" ? { url: file } : (file ?? null);
			});
		}
		throw new Error(`unexpected ${cmd}`);
	});
});

describe("resolveRequests", () => {
	it("requests each address once for all its keys", async () => {
		answer.other = V1;
		const first = request();
		const second = request({ key: "other", path: "b/" });
		await resolveRequests([first, second], [], true);
		expect(requests).toEqual([
			{ url: API, files: [{ key: "url" }, { key: "other" }] },
		]);
		expect(first.resolved).toBe(V2);
		expect(second.resolved).toBe(V1);
	});

	it("keeps the address read before when not fetching or offline", async () => {
		const before = request({ resolved: V1 });
		const fresh = request();
		await resolveRequests([fresh], [before], false);
		expect(fresh.resolved).toBe(V1);

		vi.mocked(invoke).mockRejectedValue(new Error("offline"));
		const offline = request();
		await resolveRequests([offline], [before], true);
		expect(offline.resolved).toBe(V1);
	});

	it("takes the hash and size of the item it matches", async () => {
		const HASH = `sha256:${"a".repeat(64)}`;
		answer = { "win.zip": { url: V2, checksum: HASH, size: 7 }, linux: V1 };
		const win = request({
			match: { list: "assets", field: "name", value: "win.zip" },
			checksumKey: "digest",
			sizeKey: "size",
		});
		const linux = request({ match: { field: "name", value: "linux" } });
		const registry = {
			id: "r",
			apps: [{ instances: [{ tasks: [win, linux] }], mods: [] }],
		} as unknown as RegistryDetails;
		await resolveChecksums(registry, null, true);
		expect(requests).toHaveLength(1);
		expect(win).toMatchObject({
			resolved: V2,
			resolvedSize: 7,
			resolvedChecksum: HASH,
		});
		expect(linux.resolved).toBe(V1);
		expect(linux.resolvedChecksum).toBeUndefined();
		// Each is a download of its own, and one without a match keeps its key
		expect(downloadKey(win)).not.toBe(downloadKey(linux));
		expect(downloadKey(request())).toBe(`request:${API}:url:`);

		// Offline, all of it is still known
		vi.mocked(invoke).mockRejectedValue(new Error("offline"));
		const offline = { ...win, resolved: undefined, resolvedDigest: undefined };
		await resolveRequests([offline], [win], true);
		expect(offline).toMatchObject({ resolved: V2, resolvedDigest: HASH });
	});

	it("asks for links that expire only when something needs the answer", async () => {
		const expiring = request({ updates: false });
		await resolveRequests([expiring], [], true);
		expect(requests).toEqual([]);

		const needed = [
			request({ updates: false, checksumKey: "hash" }),
			request({ updates: false, sizeKey: "size" }),
			request({ updates: false, checksum: "a".repeat(64) }),
		];
		for (const dl of needed) await resolveRequests([dl], [], true);
		expect(requests).toHaveLength(needed.length);
		expect(needed.map((dl) => dl.resolved)).toEqual([V2, V2, V2]);
	});

	it("drops the address when the answer no longer has one", async () => {
		const gone = request();
		answer = {};
		await resolveRequests([gone], [request({ resolved: V1 })], true);
		expect(gone.resolved).toBeUndefined();
	});
});

describe("outdatedDownloads", () => {
	it("has an update when the answer gives another address", async () => {
		const dl = request({ resolved: V2 });
		const entry = (record: string) =>
			({ checksums: { [downloadKey(dl)]: record } }) as unknown as LibraryEntry;
		expect(await outdatedDownloads([options(dl)], entry(V1))).toHaveLength(1);
		expect(await outdatedDownloads([options(dl)], entry(V2))).toHaveLength(0);
	});

	it("has none for another address with updates off", async () => {
		const dl = request({ resolved: V2, updates: false });
		const entry = {
			checksums: { [downloadKey(dl)]: V1 },
		} as unknown as LibraryEntry;
		expect(await outdatedDownloads([options(dl)], entry)).toHaveLength(0);
		expect(await outdatedDownloads([options(dl)], undefined)).toHaveLength(0);
	});
});
