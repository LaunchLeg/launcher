import { describe, expect, it } from "vitest";
import { DownloadNewsReader } from "#lib/download/news.js";
import { type DownloadItem, DownloadStatus } from "#schema/download.js";

const item = (
	installDir: string,
	status: DownloadStatus,
	extra: Partial<DownloadItem> = {},
) =>
	({
		id: installDir,
		instanceId: "1.0",
		installDir,
		status,
		download: {},
		...extra,
	}) as unknown as DownloadItem;

const { Queued, Preparing, Downloading, Done, Failed } = DownloadStatus;

describe("DownloadNewsReader", () => {
	it("tells once that a game started, through all its steps", () => {
		const reader = new DownloadNewsReader();
		expect(reader.read([item("/a", Queued)])).toEqual([]);
		expect(reader.read([item("/a", Preparing)])).toHaveLength(1);
		expect(reader.read([item("/a", Downloading)])).toEqual([]);
		expect(reader.read([item("/a", Done), item("/a", Queued)])).toEqual([]);
		expect(reader.read([item("/a", Done), item("/a", Downloading)])).toEqual(
			[],
		);
	});

	it("tells again when it starts anew, as after a retry", () => {
		const reader = new DownloadNewsReader();
		reader.read([item("/a", Downloading)]);
		expect(reader.read([item("/a", Failed)])).toEqual([]);
		expect(reader.read([item("/a", Downloading)])).toHaveLength(1);
	});

	it("says nothing of patches and moves", () => {
		const reader = new DownloadNewsReader();
		expect(
			reader.read([item("/a", Downloading, { download: undefined })]),
		).toEqual([]);
	});

	it("tells each time a download waits for the user", () => {
		const reader = new DownloadNewsReader();
		const waiting = (index: number) =>
			item("/a", Downloading, {
				waitingOn: {
					host: "example.com",
					step: "download",
					part: { index, count: 2 },
				},
			});
		reader.read([item("/a", Downloading)]);
		expect(reader.read([waiting(1)])).toHaveLength(1);
		expect(reader.read([waiting(1)])).toEqual([]);
		expect(reader.read([waiting(2)])).toHaveLength(1);
		reader.read([item("/a", Downloading)]);
		expect(reader.read([waiting(2)])).toHaveLength(1);
	});
});
