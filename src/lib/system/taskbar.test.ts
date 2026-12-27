import { ProgressBarStatus } from "@tauri-apps/api/window";
import { describe, expect, it } from "vitest";
import { taskbarProgress } from "#lib/system/taskbar.js";
import { type DownloadItem, DownloadStatus } from "#schema/download.js";

const item = (
	status: DownloadStatus,
	done = 0,
	total = 0,
	rest: Partial<DownloadItem> = {},
) =>
	({
		id: `${status}|${done}`,
		instanceId: "1",
		installDir: "/g",
		status,
		total: { size: total, files: 1 },
		progress: { size: done, files: 0, fetched: done },
		workingFile: "",
		...rest,
	}) as DownloadItem;
const free = () => undefined;

describe("the progress in the taskbar", () => {
	it("counts what finished until the queue is empty", () => {
		const items = [
			item(DownloadStatus.Done, 100, 100),
			item(DownloadStatus.Downloading, 50, 100),
		];
		expect(taskbarProgress(items, free, false)).toEqual({
			status: ProgressBarStatus.Normal,
			progress: 75,
		});
		expect(taskbarProgress([], free, false)).toEqual({
			status: ProgressBarStatus.None,
		});
	});

	it("only says that something runs while no size is known", () => {
		expect(
			taskbarProgress([item(DownloadStatus.Preparing)], free, false),
		).toEqual({ status: ProgressBarStatus.Indeterminate });
	});

	it("is paused while everything waits, or waits for the user", () => {
		const queued = [item(DownloadStatus.Queued, 20, 100)];
		expect(taskbarProgress(queued, () => "paused", false)).toEqual({
			status: ProgressBarStatus.Paused,
			progress: 20,
		});
		const asking = item(DownloadStatus.Downloading, 0, 0, {
			waitingOn: { host: "example.com", step: "verify" },
		});
		expect(taskbarProgress([asking], free, false).status).toBe(
			ProgressBarStatus.Paused,
		);
	});

	it("shows a failure nobody saw once nothing else runs", () => {
		const failed = item(DownloadStatus.Failed);
		expect(taskbarProgress([failed], free, true).status).toBe(
			ProgressBarStatus.Error,
		);
		expect(taskbarProgress([failed], free, false).status).toBe(
			ProgressBarStatus.None,
		);
		expect(
			taskbarProgress(
				[failed, item(DownloadStatus.Downloading, 1, 2)],
				free,
				true,
			).status,
		).toBe(ProgressBarStatus.Normal);
	});
});
