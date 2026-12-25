// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const { check, confirm } = vi.hoisted(() => ({
	check: vi.fn(),
	confirm: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-updater", () => ({ check }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }));
vi.mock("#lib/settings/preferences.js", () => ({
	getCheckUpdates: async () => true,
}));
vi.mock("#lib/core/i18n.js", () => ({ translate: (key: string) => key }));

import { checkForUpdate, useUpdateProgress } from "#lib/system/updater.js";

const downloadAndInstall = vi.fn();

beforeEach(() => {
	vi.clearAllMocks();
	check.mockResolvedValue({ version: "2.0.0", downloadAndInstall });
});

const shown = async (run: () => Promise<unknown>) => {
	const { result } = renderHook(() => useUpdateProgress());
	await act(run);
	return result.current;
};

it("keeps showing an update the user turned down, until it is gone", async () => {
	confirm.mockResolvedValue(false);
	const out = { status: "available", version: "2.0.0" };
	expect(await shown(() => checkForUpdate())).toEqual(out);
	expect(downloadAndInstall).not.toHaveBeenCalled();

	check.mockResolvedValue(null);
	expect(await shown(() => checkForUpdate())).toBeUndefined();
});

it("asks nothing in a later check", async () => {
	expect(await shown(() => checkForUpdate(false))).toEqual({
		status: "available",
		version: "2.0.0",
	});
	expect(confirm).not.toHaveBeenCalled();
});

it("shows the update again when installing it failed", async () => {
	confirm.mockResolvedValue(true);
	downloadAndInstall.mockRejectedValueOnce(new Error("offline"));
	expect(
		await shown(() =>
			expect(checkForUpdate()).rejects.toMatchObject({
				key: "errors.updater.install_failed",
			}),
		),
	).toEqual({ status: "available", version: "2.0.0" });

	downloadAndInstall.mockResolvedValueOnce(undefined);
	expect(await shown(() => checkForUpdate())).toEqual({
		status: "installed",
		version: "2.0.0",
	});
});
