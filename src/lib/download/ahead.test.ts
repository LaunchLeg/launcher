import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadOptions } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: vi.fn() }));
vi.mock("#lib/system/notify.js", () => ({ notify: vi.fn(async () => {}) }));
vi.mock("#lib/patches/run.js", () => ({ runPatch: vi.fn() }));

const { invoke } = await import("@tauri-apps/api/core");
const { forgetSessions } = await import("#lib/download/https.js");
const { isCancelled } = await import("#lib/download/index.js");
const { DownloadQueue } = await import("#lib/download/queue.js");

/* A backend that records what it is asked, in order */

type Args = Record<string, unknown>;
let calls: [string, Args][];
let answer: (cmd: string, args: Args) => unknown;
let now: number;

const MINUTE = 60 * 1000;

beforeEach(() => {
	calls = [];
	answer = () => undefined;
	now = 0;
	forgetSessions();
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(Date, "now").mockImplementation(() => now);
	vi.mocked(invoke).mockImplementation(async (cmd, given) => {
		const args = given as Args;
		calls.push([cmd, args]);
		const own = await answer(cmd, args);
		if (own !== undefined) return own;
		switch (cmd) {
			case "page_files":
				return (args.urls as string[]).map(() => null);
			case "pick_download":
				return {
					url: `${args.url}/file`,
					clearance: { host: "h", cookies: [], userAgent: "a" },
				};
			case "solve_challenge":
				return { host: "h", cookies: ["cf=1"], userAgent: "a" };
			case "asks_check":
				return false;
			case "scoped_checksums":
				return (args.downloads as { checksum: unknown }[]).map(
					(dl) => dl.checksum,
				);
			default:
				return null;
		}
	});
});

// Only what the user or the network is asked for, as "command address"
const SHOWN = ["pick_download", "solve_challenge", "download_file"];
const steps = () =>
	calls
		.filter(([cmd]) => SHOWN.includes(cmd))
		.map(([cmd, args]) => `${cmd} ${args.url}`);

const option = (
	download: Record<string, unknown>,
	installDir = "/g",
	modId?: string,
) => ({ instanceId: "1", installDir, download, modId }) as DownloadOptions;

const page = (id: string, more: Args = {}, dir?: string, modId?: string) =>
	option({ source: "page", url: `https://host/${id}`, ...more }, dir, modId);

const https = (url: string, more: Args = {}) =>
	option({ source: "https", url, ...more });

const setup = () => {
	const queue = new DownloadQueue();
	const showError = vi.fn(async () => {});
	queue.setServices({
		entries: [] as LibraryEntry[],
		updateEntry: async () => {},
		showError,
		t: (key) => key,
		withAccount: (_needed, run) => run(undefined as never),
		runScript: async () => true,
	});
	return { queue, showError };
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const PARTS = {
	extract: true,
	parts: ["https://host/a2", "https://host/a3"],
};

describe("asking the user ahead", () => {
	it("opens every page before the first file downloads", async () => {
		const { queue } = setup();
		await Promise.all([
			queue.enqueue([page("a", PARTS), page("fix")]),
			// A mod, queued on its own
			queue.enqueue([page("mod", {}, "/g", "mod")]),
		]);
		expect(steps()).toEqual([
			"pick_download https://host/a",
			"pick_download https://host/a2",
			"pick_download https://host/a3",
			"pick_download https://host/fix",
			"pick_download https://host/mod",
			"download_file https://host/a/file",
			"download_file https://host/a2/file",
			"download_file https://host/a3/file",
			"download_file https://host/fix/file",
			"download_file https://host/mod/file",
		]);
	});

	it("names each part whose page's address says its name", async () => {
		const { queue } = setup();
		const ditch = (part: number) =>
			`https://itsfileditchfiles.st/alpha1/0123${part}/game.part${part}.rar`;
		await queue.enqueue([
			option({
				source: "page",
				url: ditch(1),
				parts: [ditch(2), "https://host/a3"],
				extract: true,
			}),
		]);
		expect(
			calls
				.filter(([cmd]) => cmd === "download_file")
				.map(([, args]) => args.name),
		).toEqual(["game.part1.rar", "game.part2.rar", undefined]);
	});

	it("asks for a page behind a download of another source", async () => {
		const { queue } = setup();
		await queue.enqueue([https("https://x/game.zip"), page("fix")]);
		expect(steps()).toEqual([
			"pick_download https://host/fix",
			"download_file https://x/game.zip",
			"download_file https://host/fix/file",
		]);
	});

	it("leaves another folder's downloads for their own turn", async () => {
		const { queue } = setup();
		await Promise.all([
			queue.enqueue([page("a")]),
			queue.enqueue([page("b", {}, "/other")]),
		]);
		expect(steps()).toEqual([
			"pick_download https://host/a",
			"download_file https://host/a/file",
			"pick_download https://host/b",
			"download_file https://host/b/file",
		]);
	});

	it("opens no page for files already there", async () => {
		const { queue } = setup();
		answer = (cmd) => (cmd === "check_files" ? 10 : undefined);
		const there = { name: "f.dll", resolvedChecksum: { "f.dll": "00" } };
		await queue.enqueue([page("a", there), page("b", there)]);
		expect(steps()).toEqual([]);
	});

	it("finds a waiting file by the name its host gives", async () => {
		const { queue } = setup();
		answer = (cmd, args) => {
			if (cmd === "page_files")
				return (args.urls as string[]).map(() => ({ name: "fix.dll" }));
			if (cmd === "check_files")
				return "fix.dll" in (args.files as Args) ? 10 : null;
		};
		await queue.enqueue([
			https("https://x/game.zip"),
			page("named", { resolvedChecksum: "00" }),
		]);
		expect(steps()).toEqual(["download_file https://x/game.zip"]);
	});

	it("asks again for a link that no longer holds, and the parts after it", async () => {
		const { queue } = setup();
		let refused = false;
		answer = (cmd, args) => {
			if (cmd !== "download_file") return;
			// Each part takes a while
			now += 30 * MINUTE;
			if (args.url === "https://host/a2/file" && !refused) {
				refused = true;
				throw "errors.download.http_failed";
			}
		};
		await queue.enqueue([page("a", PARTS)]);
		expect(steps().slice(3)).toEqual([
			"download_file https://host/a/file",
			"download_file https://host/a2/file",
			"pick_download https://host/a2",
			"pick_download https://host/a3",
			"download_file https://host/a2/file",
			"download_file https://host/a3/file",
		]);
		expect(calls.some(([cmd]) => cmd === "discard_parts")).toBe(false);
	});

	it("fails a file refused right after its page gave it", async () => {
		const { queue, showError } = setup();
		answer = (cmd) => {
			if (cmd === "download_file") throw "errors.download.http_failed";
		};
		await expect(queue.enqueue([page("a")])).rejects.toMatchObject({
			key: "errors.download.http_failed",
		});
		expect(steps()).toHaveLength(2);
		expect(showError).toHaveBeenCalledOnce();
	});

	it("cancels only the download whose window the user closes", async () => {
		const { queue, showError } = setup();
		answer = (cmd, args) => {
			if (cmd === "pick_download" && args.url === "https://host/mod")
				throw "errors.download.cancelled";
		};
		const game = queue.enqueue([page("a")]);
		const mod = queue
			.enqueue([page("mod", {}, "/g", "mod")])
			.catch((err) => err);
		await game;
		expect(isCancelled(await mod)).toBe(true);
		expect(steps()).toEqual([
			"pick_download https://host/a",
			"pick_download https://host/mod",
			"download_file https://host/a/file",
		]);
		expect(showError).not.toHaveBeenCalled();
	});

	it("stops asking once everything is cancelled, and forgets the answers", async () => {
		const { queue } = setup();
		let cancelled = false;
		answer = (cmd, args) => {
			if (
				cmd === "pick_download" &&
				args.url === "https://host/b" &&
				!cancelled
			) {
				cancelled = true;
				queue.cancel("/g");
			}
		};
		const all = [page("a"), page("b"), page("c")];
		const error = await queue.enqueue(all).catch((err) => err);
		expect(isCancelled(error)).toBe(true);
		expect(steps()).toEqual([
			"pick_download https://host/a",
			"pick_download https://host/b",
		]);
		await flush();
		calls = [];
		await queue.enqueue(all);
		expect(steps().slice(0, 4)).toEqual([
			"pick_download https://host/a",
			"pick_download https://host/b",
			"pick_download https://host/c",
			"download_file https://host/a/file",
		]);
	});
});

describe("a site's check", () => {
	// A site that only gives its files with the session its check grants
	const guarded = (cmd: string, args: Args) => {
		const site = String(args.url).startsWith("https://cf/");
		if (cmd === "asks_check") return site;
		if (cmd === "download_file" && site && !args.clearance)
			throw "errors.download.challenge";
	};

	it("is passed once, before anything downloads", async () => {
		const { queue } = setup();
		answer = guarded;
		await queue.enqueue([
			page("game"),
			https("https://cf/1.zip"),
			https("https://cf/2.zip"),
		]);
		expect(steps()).toEqual([
			"pick_download https://host/game",
			"solve_challenge https://cf/1.zip",
			"download_file https://host/game/file",
			"download_file https://cf/1.zip",
			"download_file https://cf/2.zip",
		]);
	});

	it("opens no window once cancelled", async () => {
		const { queue } = setup();
		answer = async (cmd) => {
			if (cmd !== "asks_check") return;
			queue.cancel("/g");
			await flush();
			return true;
		};
		const error = await queue
			.enqueue([page("game"), https("https://cf/1.zip")])
			.catch((err) => err);
		expect(isCancelled(error)).toBe(true);
		await flush();
		await flush();
		expect(steps()).toEqual(["pick_download https://host/game"]);
	});

	it("is passed again when its session no longer holds", async () => {
		const { queue } = setup();
		answer = guarded;
		await queue.enqueue([https("https://cf/1.zip")]);
		calls = [];
		let expired = true;
		answer = (cmd, args) => {
			if (cmd === "download_file" && args.clearance && expired) {
				expired = false;
				throw "errors.download.challenge";
			}
			return guarded(cmd, args);
		};
		await queue.enqueue([https("https://cf/2.zip")]);
		expect(steps()).toEqual([
			"download_file https://cf/2.zip",
			"download_file https://cf/2.zip",
			"solve_challenge https://cf/2.zip",
			"download_file https://cf/2.zip",
		]);
	});
});
