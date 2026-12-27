import { describe, expect, it, vi } from "vitest";
import type { DownloadItem } from "#schema/download.js";

vi.mock("#lib/data/history.js", () => ({
	loadHistory: vi.fn(async () => []),
	saveHistory: vi.fn(async () => {}),
}));
const { LauncherError } = await import("#lib/core/errors.js");
const { summarize } = await import("#lib/download/history.js");

const ended = (item: Partial<DownloadItem>, rest: object = {}) => ({
	item: item as DownloadItem,
	bytes: 10,
	cancelled: false,
	...rest,
});
const download = {
	type: "download",
	source: "https",
	url: "https://a.example/f",
} as const;

describe("summarize", () => {
	it("puts a game and its mods in one entry", () => {
		expect(
			summarize([
				ended({ download }),
				ended({ download, modId: "a" }),
				ended({ download, modId: "a" }),
			]),
		).toEqual({ kind: "files", modIds: ["a"], bytes: 30, outcome: "done" });
	});

	it("leaves out patches on their own", () => {
		expect(
			summarize([ended({ patch: { id: "p" } as DownloadItem["patch"] })]),
		).toBeUndefined();
	});

	it("keeps why it failed over what was cancelled with it", () => {
		const error = new LauncherError("errors.download.http_failed");
		expect(
			summarize([
				ended({ download, modId: "a" }, { cancelled: true }),
				ended({ download, modId: "b" }, { error }),
			]),
		).toMatchObject({
			kind: "mods",
			outcome: "failed",
			error: { key: "errors.download.http_failed" },
		});
	});
});
