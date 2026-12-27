import { beforeEach, expect, it, vi } from "vitest";
import type { DownloadOptions } from "#schema/download.js";
import type { HttpsDownloadConfig } from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn(),
	Channel: vi.fn(class {}),
}));

const { invoke } = await import("@tauri-apps/api/core");
const { downloadMirrored } = await import("#lib/download/mirrors.js");

const HASH = "a".repeat(64);
const dl: HttpsDownloadConfig = {
	type: "download",
	source: "https",
	url: "https://one.example/files/My%20Game.zip",
	mirrors: ["https://two.example/d?id=1", "https://three.example/x.zip"],
	checksum: HASH,
	resolvedChecksum: HASH,
};

// What each server answers with; none gives the file
let failing: Record<string, string>;
let asked: { url: string; name?: string }[];

beforeEach(() => {
	failing = {};
	asked = [];
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.mocked(invoke).mockImplementation(async (command, args) => {
		if (command === "scoped_checksums")
			return (args as { downloads: { checksum: string }[] }).downloads.map(
				({ checksum }) => checksum,
			);
		if (command !== "download_file") return null;
		const { url, name } = args as { url: string; name?: string };
		asked.push({ url, name });
		const error = failing[new URL(url).hostname];
		if (error) throw error;
		return HASH;
	});
});

const run = (download = dl, signal?: AbortSignal) =>
	downloadMirrored(
		{
			instanceId: "1",
			installDir: "/g",
			os: "windows",
			download,
		} as unknown as DownloadOptions,
		download,
		() => {},
		signal,
	);
const hosts = () => asked.map(({ url }) => new URL(url).hostname);

it("asks no other server while the first one gives the file", async () => {
	expect(await run()).toBe(HASH);
	expect(asked).toEqual([{ url: dl.url, name: undefined }]);
});

it("goes on to the next one, under the first one's file name", async () => {
	failing = {
		"one.example": "errors.download.http_failed",
		"two.example": "errors.download.checksum_mismatch",
	};
	expect(await run()).toBe(HASH);
	expect(hosts()).toEqual(["one.example", "two.example", "three.example"]);
	expect(asked.slice(1).map(({ name }) => name)).toEqual([
		"My Game.zip",
		"My Game.zip",
	]);
});

it("fails so that it is tried again later when one of them may work then", async () => {
	failing = {
		"one.example": "errors.download.http_failed",
		"two.example": "errors.download.connection_lost",
		"three.example": "errors.download.http_failed",
	};
	await expect(run()).rejects.toMatchObject({
		key: "errors.download.connection_lost",
	});
});

it("stops at what another server can't help", async () => {
	failing = { "one.example": "errors.disk.full" };
	await expect(run()).rejects.toMatchObject({ key: "errors.disk.full" });
	expect(hosts()).toEqual(["one.example"]);
});

it("uses no other server without a checksum to tell its file by", async () => {
	failing = { "one.example": "errors.download.http_failed" };
	await expect(
		run({
			...dl,
			checksum: "https://one.example/sums",
			resolvedChecksum: undefined,
		}),
	).rejects.toMatchObject({ key: "errors.download.http_failed" });
	expect(hosts()).toEqual(["one.example"]);
});

it("asks no other server once cancelled", async () => {
	const abort = new AbortController();
	vi.mocked(invoke).mockImplementation(async (command, args) => {
		if (command === "download_file") {
			asked.push(args as { url: string });
			abort.abort();
			throw "errors.download.cancelled";
		}
		return null;
	});
	await expect(run(dl, abort.signal)).rejects.toBeTruthy();
	expect(hosts()).toEqual(["one.example"]);
});
