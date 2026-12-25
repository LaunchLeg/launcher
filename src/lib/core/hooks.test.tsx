// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { useDiskSpace } from "#lib/core/hooks.js";
import type { DiskSpace } from "#lib/core/utils.js";

const { checkDiskSpace } = vi.hoisted(() => ({
	checkDiskSpace: vi.fn<(path: string) => Promise<DiskSpace>>(),
}));
vi.mock("#lib/core/utils.js", () => ({ checkDiskSpace }));

test("shows the space of the folder asked about last", async () => {
	const answers = new Map<string, (space: DiskSpace) => void>();
	checkDiskSpace.mockImplementation(
		(path) => new Promise((resolve) => answers.set(path, resolve)),
	);
	const space = (freeBytes: number) => ({ freeBytes }) as unknown as DiskSpace;

	const { result, rerender } = renderHook(({ path }) => useDiskSpace(path), {
		initialProps: { path: "C:\\Games" },
	});
	rerender({ path: "D:\\Games" });
	await act(async () => answers.get("D:\\Games")?.(space(2)));
	// A slow drive answers after the one picked since
	await act(async () => answers.get("C:\\Games")?.(space(1)));
	expect(result.current).toEqual(space(2));
});
