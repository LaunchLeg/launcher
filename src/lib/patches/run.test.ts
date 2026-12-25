import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PatchDetails } from "#schema/registry.js";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
	invoke: (command: string, args: unknown) => invoke(command, args),
	Channel: vi.fn(class {}),
}));

const { patchesFor, runPatch } = await import("#lib/patches/run.js");
const { isUndoable } = await import("#lib/patches/undo.js");

const patchOf = (id: string, tasks: object[]) =>
	({ id, when: "install", tasks }) as unknown as PatchDetails;
const text = (file: string) => ({
	type: "patch",
	kind: "text",
	file,
	replace: [{ from: "a", to: "b" }],
});
const script = { type: "patch", kind: "script", shell: "sh", run: "true" };
const files = {
	type: "patch",
	kind: "files",
	steps: [{ op: "delete", files: ["a"] }],
};

const run = (patch: PatchDetails, keep?: string[], ran = true) =>
	runPatch(patch, {
		id: "q",
		instanceId: "1",
		installDir: "/g",
		keep,
		patchItem: () => {},
		runScript: async () => ran,
	});
const commands = () => invoke.mock.calls.map(([command]) => command);

describe("runPatch", () => {
	beforeEach(() => {
		invoke.mockReset().mockResolvedValue(null);
	});

	it("keeps the originals of a mod's patch only", async () => {
		await run(patchOf("mod:x", [text("a"), script]));
		expect(commands()).toEqual(["begin_patch", "patch_config", "end_patch"]);
		expect(invoke).toHaveBeenLastCalledWith("end_patch", {
			dir: "/g",
			patch: "mod:x",
			done: true,
			undoable: true,
		});
		await run(patchOf("server", [text("a")]));
		expect(invoke).toHaveBeenLastCalledWith(
			"end_patch",
			expect.objectContaining({ done: true, undoable: false }),
		);
	});

	it("puts the files back when a task fails, and reports that task", async () => {
		invoke.mockImplementation(async (command: string) => {
			if (command === "patch_files") throw { key: "errors.patch.files_failed" };
			if (command === "end_patch") throw { key: "errors.patch.undo_failed" };
			return null;
		});
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		await expect(
			run(patchOf("mod:x", [text("a"), files, text("b")])),
		).rejects.toMatchObject({ key: "errors.patch.files_failed" });
		log.mockRestore();
		expect(commands()).toEqual([
			"begin_patch",
			"patch_config",
			"patch_files",
			"end_patch",
		]);
		expect(invoke).toHaveBeenLastCalledWith(
			"end_patch",
			expect.objectContaining({ done: false }),
		);
	});

	it("asks for nothing when a patch only runs scripts", async () => {
		await run(patchOf("p", [script]));
		expect(invoke).not.toHaveBeenCalled();
	});

	it("deletes an installer's folder only once it ran", async () => {
		const setup = {
			type: "patch",
			kind: "program",
			folder: "./_setup\\",
			cleanup: true,
		};
		await run(patchOf("mod:x", [setup]), ["_setup/mine.ini"]);
		// Without the patch: no originals are kept of it
		expect(commands()).toEqual(["patch_files"]);
		const [, args] = invoke.mock.calls[0];
		expect(args).toMatchObject({
			dir: "/g",
			steps: [{ op: "delete", files: ["_setup/"] }],
			keep: ["_setup/mine.ini"],
		});
		expect(args).not.toHaveProperty("patch");

		invoke.mockClear();
		await run(patchOf("p", [setup]), undefined, false);
		await run(patchOf("p", [{ ...setup, cleanup: undefined }]));
		expect(invoke).not.toHaveBeenCalled();
	});

	it("goes on when an installer's folder can't be deleted", async () => {
		invoke.mockRejectedValue({ key: "errors.patch.files_failed" });
		const log = vi.spyOn(console, "warn").mockImplementation(() => {});
		await run(
			patchOf("p", [
				{ type: "patch", kind: "program", folder: "_setup", cleanup: true },
			]),
		);
		expect(log).toHaveBeenCalled();
		log.mockRestore();
	});

	it("tells file operations what the player keeps", async () => {
		const app = {
			keep: ["saves/"],
			mods: [{ id: "m", keep: ["m.cfg"] }],
			patches: [patchOf("p", [files]), patchOf("q", [text("a")])],
		} as unknown as Parameters<typeof patchesFor>[0];
		const [p, q] = patchesFor(app, { version: "1" }, "windows", "install");
		expect(p.keep).toEqual(["saves/", "m.cfg"]);
		expect(q.keep).toBeUndefined();
		await run(p);
		expect(invoke).toHaveBeenCalledWith(
			"patch_files",
			expect.objectContaining({ keep: ["saves/", "m.cfg"], patch: "p" }),
		);
	});
});

describe("isUndoable", () => {
	it("is a mod's tasks and settings, not its cleanup", () => {
		for (const id of ["mod:x", "mod:x:2", "mod:x:settings"])
			expect(isUndoable(id), id).toBe(true);
		for (const id of ["mod:x:off", "mod:x:cleanup", "task:1", "server"])
			expect(isUndoable(id), id).toBe(false);
	});
});
