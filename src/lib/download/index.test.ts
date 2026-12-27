import { describe, expect, it, vi } from "vitest";
import {
	type DownloadItem,
	type DownloadOptions,
	DownloadStatus,
} from "#schema/download.js";
import type { DownloadConfig, PatchDetails } from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn() }));
vi.mock("#lib/download/checksums.js", () => ({
	scopedChecksums: vi.fn(async () => []),
}));

const { downloadId, listJob, patchItemId, probeSize, stepItem } = await import(
	"#lib/download/index.js"
);
type JobStep = import("#lib/download/index.js").JobStep;
type QueueOptions = import("#lib/download/index.js").QueueOptions;

const https = (url: string, installDir = "/g", modId?: string) =>
	({
		instanceId: "1",
		installDir,
		download: { source: "https", url },
		modId,
	}) as DownloadOptions;

const patch = (id: string, when: "install" | "launch" = "install") =>
	({ id, when }) as PatchDetails;

const target = { instanceId: "1", installDir: "/g" };
const step = (thing: DownloadOptions | PatchDetails): JobStep =>
	"download" in thing ? { download: thing } : { patch: thing };

/** The list a job of `steps` into /g makes out of `current`. */
const queued = (
	current: DownloadItem[],
	steps: (DownloadOptions | PatchDetails)[],
	{ priority = false, ...options }: QueueOptions & { priority?: boolean } = {},
) =>
	listJob(
		current,
		"/g",
		steps.map((s) => stepItem(target, step(s), options)),
		priority,
	);

const ids = (list: DownloadItem[]) => list.map((item) => item.id);
const withStatus = (list: DownloadItem[], id: string, status: DownloadStatus) =>
	list.map((item) => (item.id === id ? { ...item, status } : item));

describe("probeSize", () => {
	it("takes a torrent's size from the registry, asking nobody", async () => {
		const { invoke } = await import("@tauri-apps/api/core");
		const size = await probeSize({
			type: "download",
			source: "torrent",
			url: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567",
			size: 5,
			extract: {},
		});
		expect(size).toEqual({ download: 5, disk: 5, estimated: true });
		expect(invoke).not.toHaveBeenCalled();
	});

	const archive: Extract<DownloadConfig, { source: "https" }> = {
		type: "download",
		source: "https",
		url: "https://x/a.zip",
		parts: ["https://x/a.z01"],
		extract: {},
		size: 9,
	};

	it("prefers the size an HTTPS server gives to the registry's", async () => {
		const { invoke } = await import("@tauri-apps/api/core");
		vi.mocked(invoke).mockResolvedValue({
			download: 2,
			disk: 2,
			estimated: false,
		});
		expect(await probeSize(archive)).toEqual({
			download: 4,
			disk: 4,
			estimated: false,
		});
	});

	it("falls back on the registry's size when a server gives none", async () => {
		const { invoke } = await import("@tauri-apps/api/core");
		vi.mocked(invoke).mockResolvedValue(null);
		expect(await probeSize(archive)).toEqual({
			download: 9,
			disk: 9,
			estimated: true,
		});
		expect(await probeSize({ ...archive, size: undefined })).toBeNull();
	});
	it("asks a mirror for the size its own address doesn't give", async () => {
		const { invoke } = await import("@tauri-apps/api/core");
		const size = { download: 7, disk: 7, estimated: false };
		vi.mocked(invoke).mockImplementation(async (_, args) =>
			(args as { url: string }).url === "https://y/a.zip" ? size : null,
		);
		expect(
			await probeSize({
				...archive,
				parts: undefined,
				mirrors: ["https://y/a.zip"],
			}),
		).toEqual(size);
	});
	it("falls back on a request download's size too", async () => {
		const { invoke } = await import("@tauri-apps/api/core");
		const request: Extract<DownloadConfig, { source: "request" }> = {
			type: "download",
			source: "request",
			url: "https://x/api",
			key: "url",
			resolved: "https://x/a.zip",
			size: 7,
		};
		vi.mocked(invoke).mockResolvedValue(null);
		expect(await probeSize(request)).toEqual({
			download: 7,
			disk: 7,
			estimated: false,
		});
		vi.mocked(invoke).mockResolvedValue({
			download: 3,
			disk: 3,
			estimated: false,
		});
		expect(await probeSize(request)).toMatchObject({ download: 3 });
	});
});

describe("listJob", () => {
	const a = https("https://x/a");
	const b = https("https://x/b");
	const c = https("https://x/c");
	const p1 = patch("p1");
	const p1Id = patchItemId("/g", p1);

	it("lists a job's steps in order, queued, sized from what was read before", () => {
		const list = queued([], [a, p1, b], {
			sizes: { "https:https://x/a:": 42 },
		});
		expect(ids(list)).toEqual([downloadId(a), p1Id, downloadId(b)]);
		expect(list.map((item) => item.status)).toEqual([
			DownloadStatus.Queued,
			DownloadStatus.Queued,
			DownloadStatus.Queued,
		]);
		expect(list.map((item) => item.total.size)).toEqual([42, 0, 0]);
		expect(list[1].patch).toBe(p1);
		expect(list[1].workingFile).toBe("p1");
	});

	it("goes to the end, or with priority before whatever else still waits", () => {
		const elsewhere = https("https://x/e", "/other");
		const current = withStatus(
			listJob(
				[],
				"/other",
				[elsewhere].map((d) => stepItem(target, step(d))),
				false,
			),
			downloadId(elsewhere),
			DownloadStatus.Queued,
		);
		expect(ids(queued(current, [c]))).toEqual([
			downloadId(elsewhere),
			downloadId(c),
		]);
		expect(ids(queued(current, [c], { priority: true }))).toEqual([
			downloadId(c),
			downloadId(elsewhere),
		]);
	});

	it("with priority, still goes behind what waits for its folder", () => {
		const elsewhere = https("https://x/e", "/other");
		const mod = https("https://x/m", "/g", "mod");
		const current = withStatus(
			[
				stepItem(target, step(a)),
				stepItem(target, step(mod)),
				stepItem(target, step(elsewhere)),
			],
			downloadId(a),
			DownloadStatus.Downloading,
		);
		expect(ids(queued(current, [c, p1], { priority: true }))).toEqual([
			downloadId(a),
			downloadId(mod),
			downloadId(c),
			p1Id,
			downloadId(elsewhere),
		]);
	});

	it("never lists a step twice, and changes nothing when all are", () => {
		const current = queued([], [a, b]);
		expect(queued(current, [b, a, b])).toBe(current);
		expect(ids(queued([], [a, a]))).toEqual([downloadId(a)]);
	});

	it("lists a finished step again, where a new one would go", () => {
		const current = withStatus(
			queued([], [a, b]),
			downloadId(a),
			DownloadStatus.Done,
		);
		expect(ids(queued(current, [a]))).toEqual([b, a].map((d) => downloadId(d)));
	});

	it("moves a patch still waiting behind the job's earlier steps, with its body", () => {
		const current = queued([], [a, p1]);
		const newer = { ...p1, name: "Newer" };
		const list = queued(current, [c, newer]);
		expect(ids(list)).toEqual([downloadId(a), downloadId(c), p1Id]);
		expect(list[2].patch).toBe(newer);
	});

	it("keeps a patch that already started where it is", () => {
		const current = withStatus(queued([], [p1]), p1Id, DownloadStatus.Patching);
		expect(ids(queued(current, [c, p1]))).toEqual([p1Id, downloadId(c)]);
	});
});
