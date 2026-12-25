import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDetails, InstanceDetails } from "#schema/registry.js";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
	invoke: (command: string, args: unknown) => invoke(command, args),
	Channel: vi.fn(),
}));

const { previewPatches } = await import("#lib/patches/preview.js");

const text = (file: string) => ({
	type: "patch",
	kind: "text",
	file,
	replace: [{ from: "a", to: "b" }],
});
const script = { type: "patch", kind: "script", shell: "sh", run: "true" };
const instance = {
	version: "1",
	tasks: [text("kept.cfg"), text("game.ini")],
} as unknown as InstanceDetails;
const app = {
	id: "a",
	name: "Game",
	keep: ["kept.cfg"],
	instances: [instance],
	patches: [
		{ id: "launch", name: "Server", when: "launch", tasks: [text("b")] },
		{
			id: "install",
			when: "install",
			tasks: [script, { type: "patch", kind: "later" }, text("c")],
		},
	],
} as unknown as AppDetails;

describe("previewPatches", () => {
	beforeEach(() => {
		invoke
			.mockReset()
			.mockImplementation(async (command: string, args: never) => {
				if (command === "preview_patch")
					return (args as { tasks: { file: string }[] }).tasks.map(
						({ file }) => ({ files: [{ path: file }] }),
					);
				if (command === "prepare_script")
					return { runnable: false, content: "" };
				// match_files and find_files
				return ["kept.cfg"];
			});
	});

	it("works all patches out in the order they run", async () => {
		const found = await previewPatches(
			app,
			instance,
			{ installPath: "/g" } as never,
			"windows",
		);
		expect(found.map(({ name, when }) => [name, when])).toEqual([
			["Game", "install"],
			["install", "install"],
			["Server", "launch"],
		]);
		expect(found[1].tasks).toEqual([
			{ type: "script", script, content: null },
			{ type: "unknown", kind: "later" },
			{ type: "changes", file: "c", changes: { files: [{ path: "c" }] } },
		]);
		expect(found[2].tasks).toMatchObject([
			{ changes: { files: [{ path: "b" }] } },
		]);
	});

	it("leaves out the player's files that are patched already", async () => {
		const [own] = await previewPatches(
			app,
			instance,
			{ installPath: "/g", keptPatched: ["task:1|kept.cfg"] } as never,
			"windows",
		);
		expect(own.tasks).toMatchObject([{ file: "game.ini" }]);
	});
});
