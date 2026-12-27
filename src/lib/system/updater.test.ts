// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const { check, backup, channel, confirm } = vi.hoisted(() => ({
	check: vi.fn(),
	backup: vi.fn(),
	channel: vi.fn(),
	confirm: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-updater", () => ({
	Update: class {
		constructor(found: object) {
			Object.assign(this, found);
		}
	},
}));
vi.mock("@tauri-apps/api/core", () => ({
	invoke: (command: string, args: unknown) =>
		command === "check_launcher_update" ? check(args) : backup(command),
}));
vi.mock("#lib/core/brand.js", () => ({
	default: { updater: true, nightly: true },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ confirm }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }));
vi.mock("#lib/settings/preferences.js", () => ({
	getCheckUpdates: async () => true,
	getUpdateChannel: channel,
}));
vi.mock("#lib/core/i18n.js", () => ({ translate: (key: string) => key }));

import updateLauncher, {
	checkForUpdate,
	useUpdateProgress,
} from "#lib/system/updater.js";

const downloadAndInstall = vi.fn();

beforeEach(() => {
	vi.clearAllMocks();
	channel.mockResolvedValue("stable");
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

it("looks in the chosen channel", async () => {
	await checkForUpdate(false);
	expect(check).toHaveBeenLastCalledWith({ nightly: false });
	channel.mockResolvedValue("nightly");
	await checkForUpdate(false);
	expect(check).toHaveBeenLastCalledWith({ nightly: true });
});

it("installs no nightly build when the launcher's data can't be copied", async () => {
	confirm.mockResolvedValue(true);
	check.mockResolvedValue({
		version: "2.0.1-nightly.20260101",
		downloadAndInstall,
	});
	backup.mockRejectedValueOnce({ key: "errors.backup_launcher_data.failed" });
	await shown(() =>
		expect(updateLauncher()).rejects.toMatchObject({
			key: "errors.backup_launcher_data.failed",
		}),
	);
	expect(backup).toHaveBeenCalledWith("backup_launcher_data");
	expect(downloadAndInstall).not.toHaveBeenCalled();
});

it("is quiet at startup when the check fails", async () => {
	check.mockRejectedValue({ key: "errors.updater.check_failed" });
	await updateLauncher();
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
