import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadOptions } from "#schema/download.js";
import type { HttpsDownloadConfig } from "#schema/registry.js";

vi.mock("@tauri-apps/api/core", () => ({
	invoke: vi.fn(),
	Channel: vi.fn(class {}),
}));

const { invoke } = await import("@tauri-apps/api/core");
const { discardParts, downloadParts } = await import("#lib/download/parts.js");
const { downloadId, processDownload } = await import("#lib/download/index.js");
const { PAUSED } = await import("#lib/download/cancel.js");

const FIRST = "https://example.com/game.part1.rar";
const SECOND = "https://example.com/game.part2.rar";

const dl: HttpsDownloadConfig = {
	type: "download",
	source: "https",
	url: FIRST,
	parts: [SECOND],
	extract: { password: "pw" },
	path: "Game/",
};

const options = {
	instanceId: "1",
	installDir: "/g",
	os: "windows",
	download: dl,
} as unknown as DownloadOptions;

// Every command run, in order, with what it was given
let calls: [string, Record<string, unknown>][];
// A part whose download fails
let failing: number | undefined;
// Whether the archive fails to unpack
let damaged: boolean;
// The parts there already, and what happens during the second one
let staged: { count: number; bytes: number };
let stop: (() => void) | undefined;

beforeEach(() => {
	calls = [];
	failing = undefined;
	damaged = false;
	staged = { count: 0, bytes: 0 };
	stop = undefined;
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.mocked(invoke).mockImplementation(async (cmd, args) => {
		const given = args as Record<string, unknown>;
		calls.push([cmd, given]);
		if (cmd === "download_file") {
			const part = given.part as { index: number };
			if (part.index === failing) throw "errors.download.http_failed";
			if (part.index === 2) stop?.();
			return null;
		}
		if (cmd === "unpack_parts") {
			if (damaged) throw "errors.download.extract_failed";
			return null;
		}
		if (cmd === "discard_partial") return null;
		if (cmd === "discard_parts" || cmd === "cancel_download") return null;
		if (cmd === "staged_parts") return staged;
		throw new Error(`unexpected ${cmd}`);
	});
});

const run = ({
	resumed,
	signal,
}: {
	resumed?: boolean;
	signal?: AbortSignal;
} = {}) =>
	downloadParts(
		{ ...options, resumed },
		dl,
		FIRST,
		"game.part1.rar",
		[FIRST, SECOND].map((url) => async () => ({ url })),
		() => {},
		signal,
	);

describe("downloadParts", () => {
	it("downloads each part in turn, then unpacks them together", async () => {
		await run();
		expect(calls.map(([cmd]) => cmd)).toEqual([
			"download_file",
			"download_file",
			"unpack_parts",
		]);
		expect(calls[0][1]).toMatchObject({
			url: FIRST,
			path: "Game/",
			extract: true,
			part: { key: FIRST, index: 1 },
		});
		expect(calls[1][1]).toMatchObject({
			url: SECOND,
			part: { key: FIRST, index: 2 },
		});
		expect(calls[2][1]).toMatchObject({
			dir: "/g",
			key: FIRST,
			path: "Game/",
			count: 2,
			password: "pw",
			keepArchive: false,
		});
	});

	it("keeps the parts under their own names when asked to", async () => {
		const kept = { ...dl, extract: { ...dl.extract, keepArchive: true } };
		await downloadParts(
			options,
			kept,
			FIRST,
			"game.part1.rar",
			[FIRST, SECOND].map((url, index) => async () => ({
				url,
				name: `Game.part${index + 1}.rar`,
			})),
			() => {},
		);
		expect(calls[1][1]).toMatchObject({ name: "Game.part2.rar" });
		expect(calls[2][1]).toMatchObject({ keepArchive: true });
	});

	it("removes the parts that came when one fails", async () => {
		failing = 2;
		await expect(run()).rejects.toMatchObject({
			key: "errors.download.http_failed",
		});
		expect(calls.map(([cmd]) => cmd)).toEqual([
			"download_file",
			"download_file",
			"discard_parts",
		]);
		expect(calls[2][1]).toEqual({ dir: "/g", key: FIRST, path: "Game/" });
	});

	it("keeps the parts when the archive fails to unpack", async () => {
		damaged = true;
		await expect(run()).rejects.toMatchObject({
			key: "errors.download.extract_failed",
		});
		expect(calls.map(([cmd]) => cmd)).toEqual([
			"download_file",
			"download_file",
			"unpack_parts",
		]);
	});

	it("goes on after the parts that came before a pause", async () => {
		staged = { count: 1, bytes: 7 };
		await run({ resumed: true });
		expect(
			calls.map(([cmd, args]) => [
				cmd,
				(args.part as { index: number })?.index,
			]),
		).toEqual([
			["staged_parts", undefined],
			["download_file", 2],
			["unpack_parts", undefined],
		]);
	});

	it("keeps the parts that came when it is paused or loses the connection", async () => {
		const pause = new AbortController();
		stop = () => pause.abort(PAUSED);
		await expect(run({ signal: pause.signal })).rejects.toBeDefined();
		stop = () => {
			throw "errors.download.connection_lost";
		};
		await expect(run()).rejects.toBeDefined();
		expect(calls.some(([cmd]) => cmd === "discard_parts")).toBe(false);

		const cancel = new AbortController();
		stop = () => cancel.abort();
		await expect(run({ signal: cancel.signal })).rejects.toBeDefined();
		expect(calls.at(-1)?.[0]).toBe("discard_parts");
	});
});

describe("discardParts", () => {
	it("removes the unfinished file, and the parts of an archive", async () => {
		const single: HttpsDownloadConfig = {
			type: "download",
			source: "https",
			url: FIRST,
		};
		await discardParts({ installDir: "/g", download: single });
		expect(calls).toEqual([
			[
				"discard_partial",
				{
					downloadId: downloadId({ installDir: "/g", download: single }),
					dir: "/g",
				},
			],
		]);
		await discardParts({ installDir: "/g", download: dl });
		expect(calls.slice(1).map(([cmd]) => cmd)).toEqual([
			"discard_partial",
			"discard_parts",
		]);
	});
});

describe("processDownload", () => {
	const run = () =>
		processDownload(
			{
				...options,
				download: { type: "download", source: "https", url: FIRST },
			},
			() => {},
			async () => {
				throw new Error("no account needed");
			},
		);
	const discarded = () => calls.some(([cmd]) => cmd === "discard_partial");
	const failWith = (key: string) =>
		vi.mocked(invoke).mockImplementation(async (cmd, args) => {
			calls.push([cmd, args as Record<string, unknown>]);
			if (cmd === "download_file") throw key;
			return null;
		});

	it("keeps an unfinished file only when the next try goes on", async () => {
		failWith("errors.download.connection_lost");
		await expect(run()).rejects.toBeDefined();
		expect(discarded()).toBe(false);
		failWith("errors.download.http_failed");
		await expect(run()).rejects.toBeDefined();
		expect(discarded()).toBe(true);
	});
});
