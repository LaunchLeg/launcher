import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const { ModFilesWatch, patchWork } = await import("#lib/mods/files.js");

import type { PatchDetails } from "#schema/registry.js";

const folder = { appId: "g", instanceId: "1", dir: "/g" };
const work = { type: "download", modId: "m", key: "k" } as const;

const runner = () => ({
	begin: vi.fn(async (): Promise<number | null> => 7),
	finish: vi.fn(async () => {}),
	update: vi.fn(async () => {}),
});

describe("ModFilesWatch", () => {
	beforeEach(() => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
	});

	it("records a download, whole or stopped", async () => {
		const files = runner();
		const watch = new ModFilesWatch(files);
		await expect(
			watch.watch(folder, work, ["cfg/"], async () => "done"),
		).resolves.toBe("done");
		expect(files.begin).toHaveBeenCalledWith(folder, work);
		expect(files.finish).toHaveBeenLastCalledWith(7, true, ["cfg/"]);

		await expect(
			watch.watch(folder, work, [], async () => {
				throw new Error("stopped");
			}),
		).rejects.toThrow("stopped");
		expect(files.finish).toHaveBeenLastCalledWith(7, false, []);
	});

	it("never fails a download itself", async () => {
		const files = runner();
		files.begin.mockRejectedValueOnce(new Error("no record"));
		files.finish.mockRejectedValueOnce(new Error("no record"));
		const watch = new ModFilesWatch(files);
		await expect(watch.watch(folder, work, [], async () => 1)).resolves.toBe(1);
		expect(files.finish).not.toHaveBeenCalled();
		await expect(watch.watch(folder, work, [], async () => 2)).resolves.toBe(2);
	});

	it("records nothing outside the library", async () => {
		const files = runner();
		await new ModFilesWatch(files).watch(undefined, work, [], async () => {});
		expect(files.begin).not.toHaveBeenCalled();
	});

	it("runs one at a time in a folder, and others alongside", async () => {
		const watch = new ModFilesWatch(runner());
		const events: string[] = [];
		let release = () => {};
		const first = watch.watch(folder, work, [], async () => {
			events.push("first");
			await new Promise<void>((resolve) => {
				release = resolve;
			});
			events.push("first ends");
		});
		const second = watch.watch(folder, work, [], async () => {
			events.push("second");
		});
		await watch.watch({ ...folder, dir: "/other" }, work, [], async () => {
			events.push("other");
		});
		expect(events).toEqual(["first", "other"]);
		release();
		await Promise.all([first, second]);
		expect(events).toEqual(["first", "other", "first ends", "second"]);
	});
});

describe("patchWork", () => {
	const patch = (tasks: unknown[]) => ({ tasks }) as unknown as PatchDetails;

	it("names the files when every task says its own", () => {
		expect(patchWork(patch([{ kind: "config", file: "a.cfg" }]))).toEqual({
			type: "patch",
			files: ["a.cfg"],
		});
	});

	it("can be any file with a script or a program", () => {
		const config = { kind: "config", file: "a.cfg" };
		expect(patchWork(patch([config, { kind: "script" }]))).toEqual({
			type: "patch",
		});
		expect(
			patchWork(patch([config, { kind: "program", file: "setup.exe" }])),
		).toEqual({ type: "patch" });
	});
});
