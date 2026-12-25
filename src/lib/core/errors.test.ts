import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const { invoke } = await import("@tauri-apps/api/core");
const { invokeCommand, LauncherError, toLauncherError } = await import(
	"#lib/core/errors.js"
);

describe("toLauncherError", () => {
	it("keeps a LauncherError with a key of its own", () => {
		const error = new LauncherError("errors.a", "A", { x: 1 });
		expect(toLauncherError(error, "errors.default")).toBe(error);
	});

	it("lets the caller's default replace a fallback key", () => {
		const fallback = new LauncherError("errors.unknown", "m", undefined, {
			fallback: true,
		});
		const error = toLauncherError(fallback, "errors.better");
		expect(error.key).toBe("errors.better");
		expect(error.message).toBe("m");
	});

	it("reads a key from a string, an Error and an IPC object", () => {
		expect(toLauncherError(" errors.x ").key).toBe("errors.x");
		expect(toLauncherError(new Error("errors.y")).key).toBe("errors.y");
		expect(toLauncherError({ error: "errors.z" }).key).toBe("errors.z");
		expect(toLauncherError({ message: "errors.w" }).key).toBe("errors.w");
	});

	it("keeps the params a backend error carries", () => {
		const error = toLauncherError({
			key: "errors.patch.failed",
			params: { path: "a/b" },
			message: "why",
		});
		expect(error).toMatchObject({
			key: "errors.patch.failed",
			params: { path: "a/b" },
			message: "why",
			fallback: false,
		});
	});

	it("gives anything else the default key and keeps its text", () => {
		const error = toLauncherError("disk full", "errors.download.failed");
		expect(error).toMatchObject({
			key: "errors.download.failed",
			message: "disk full",
			fallback: true,
		});
		expect(toLauncherError(42).key).toBe("errors.unknown");
	});
});

describe("invokeCommand", () => {
	it("names the command in the fallback key of a failure", async () => {
		vi.mocked(invoke).mockRejectedValueOnce("socket closed");
		await expect(invokeCommand("download_file")).rejects.toMatchObject({
			key: "errors.download_file.failed",
			message: "socket closed",
		});
	});

	it("keeps a key the backend sent", async () => {
		vi.mocked(invoke).mockRejectedValueOnce("errors.launcher.stop_failed");
		await expect(invokeCommand("stop_game")).rejects.toMatchObject({
			key: "errors.launcher.stop_failed",
		});
	});
});
