import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProgramTask } from "#schema/registry.js";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
	invoke: (command: string, args: unknown) => invoke(command, args),
	Channel: vi.fn(class {}),
}));

const { findPrograms, programArgs, programSucceeded, suggestedProgram } =
	await import("#lib/patches/program.js");

const task = (more: Partial<ProgramTask> = {}): ProgramTask => ({
	type: "patch",
	kind: "program",
	...more,
});
const program = (path: string, likely = false) => ({
	path,
	size: 1,
	content: null,
	stamp: "1",
	likely,
});

describe("findPrograms", () => {
	beforeEach(() => invoke.mockReset());

	it("skips the task on a system that can't run it", async () => {
		invoke.mockResolvedValue({ runnable: false, programs: [] });
		expect(await findPrograms("/g", task())).toBeUndefined();
	});

	it("fails when there is none, unless the task is optional", async () => {
		invoke.mockResolvedValue({ runnable: true, programs: [] });
		await expect(findPrograms("/g", task())).rejects.toMatchObject({
			key: "errors.program.not_found",
		});
		await expect(
			findPrograms("/g", task({ file: "setup.exe" })),
		).rejects.toMatchObject({ key: "errors.program.missing" });
		expect(await findPrograms("/g", task({ optional: true }))).toBeUndefined();
	});
});

describe("suggestedProgram", () => {
	it("is the only one, or one named like an installer", () => {
		const setup = program("setup.exe", true);
		const other = program("a8f3.exe");
		expect(suggestedProgram([setup, other])).toBe(setup);
		expect(suggestedProgram([other])).toBe(other);
		expect(suggestedProgram([other, program("b.exe")])).toBeUndefined();
	});
});

it("fills the instance folder into the arguments", () => {
	expect(
		programArgs(task({ args: ["/S", "/D={installDir}"] }), "C:\\Games\\a b"),
	).toEqual(["/S", "/D=C:\\Games\\a b"]);
	expect(programArgs(task(), "C:\\Games")).toEqual([]);
});

it("takes an installer that wants a restart as done", () => {
	expect([0, 3010, 1641].every(programSucceeded)).toBe(true);
	expect(programSucceeded(1)).toBe(false);
});
