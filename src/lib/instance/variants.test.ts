import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryEntry } from "#schema/library.js";
import type { InstanceDetails } from "#schema/registry.js";

vi.mock("@tauri-apps/plugin-os", () => ({ platform: vi.fn(() => "linux") }));
vi.mock("@tauri-apps/plugin-fs", () => ({ exists: vi.fn() }));
vi.mock("@tauri-apps/api/path", () => ({
	join: vi.fn(async (...parts: string[]) => parts.join("/")),
}));

const { platform } = await import("@tauri-apps/plugin-os");
const { exists } = await import("@tauri-apps/plugin-fs");
const {
	currentVariant,
	detectVariant,
	downloadsFor,
	entryVariant,
	executableFor,
	hostOs,
	hostVariants,
} = await import("#lib/instance/variants.js");
const { instanceDownloads } = await import("#lib/instance/choices.js");

const both = {
	launch: { executable: { windows: "game.exe", linux: "game.x86_64" } },
};
const legacy = { launch: { executable: { windows: "game.exe" } } };
// An app whose executable is found in the files
const unnamed = { launch: {} };
const instance = (os?: string[][]) =>
	({
		tasks: (os ?? [[]]).map((tags) => ({
			type: "download",
			source: "https",
			url: "https://x/f",
			os: tags,
		})),
	}) as unknown as InstanceDetails;

beforeEach(() => {
	vi.mocked(platform).mockReturnValue("linux");
});

describe("executableFor", () => {
	it("reads the file for each system", () => {
		expect(executableFor(legacy, "windows")).toBe("game.exe");
		expect(executableFor(legacy, "linux")).toBeUndefined();
		expect(executableFor(both, "linux")).toBe("game.x86_64");
	});

	it("names none for an app without one", () => {
		expect(executableFor(unnamed, "windows")).toBeUndefined();
	});
});

describe("hostVariants", () => {
	it("offers Linux, then Windows through Proton, on Linux", () => {
		expect(hostVariants(both, instance())).toEqual(["linux", "windows"]);
		expect(hostVariants(legacy, instance())).toEqual(["windows"]);
	});

	it("offers the tagged systems for an app without an executable", () => {
		// Untagged downloads are Windows files, as with a plain string
		expect(hostVariants(unnamed, instance())).toEqual(["windows"]);
		expect(hostVariants(unnamed, instance([["linux"], ["windows"]]))).toEqual([
			"linux",
			"windows",
		]);
		expect(hostVariants(unnamed, instance([["linux"]]), "windows")).toEqual([]);
	});

	it("offers nothing for a system the launcher isn't built for", () => {
		const mac = instance([["macos"]]);
		const macOnly = { launch: { executable: { macos: "Game.app" } } };
		for (const host of ["windows", "linux"] as const) {
			expect(hostVariants(unnamed, mac, host)).toEqual([]);
			expect(hostVariants(both, mac, host)).toEqual([]);
			expect(hostVariants(macOnly, instance(), host)).toEqual([]);
		}
		vi.mocked(platform).mockReturnValue("macos");
		expect(hostOs()).toBeUndefined();
		expect(hostVariants(both, instance())).toEqual([]);
	});

	it("offers only the host's own variant on Windows", () => {
		expect(hostVariants(both, instance(), "windows")).toEqual(["windows"]);
	});

	it("offers nothing on a system registries can't target", () => {
		vi.mocked(platform).mockReturnValue("freebsd" as never);
		expect(hostVariants(both, instance())).toEqual([]);
	});

	it("keeps to the systems the downloads are tagged for", () => {
		expect(hostVariants(both, instance([["windows"]]))).toEqual(["windows"]);
	});

	it("reads an unknown platform as no host", () => {
		vi.mocked(platform).mockReturnValue("freebsd" as never);
		expect(hostOs()).toBeUndefined();
	});
});

describe("variants of the library", () => {
	it("treats an entry without a variant as Windows", () => {
		expect(entryVariant({} as LibraryEntry)).toBe("windows");
		expect(entryVariant(undefined)).toBeUndefined();
	});

	it("prefers the installed variant over the host's", () => {
		const entry = { os: "windows" } as LibraryEntry;
		expect(currentVariant(both, instance(), entry)).toBe("windows");
		expect(currentVariant(both, instance(), undefined)).toBe("linux");
	});
});

describe("downloads", () => {
	it("keeps untagged downloads and those for the variant", () => {
		const downloads = [
			{ id: 1 },
			{ id: 2, os: ["linux"] },
			{ id: 3, os: ["windows"] },
		] as never[];
		expect(downloadsFor(downloads, "linux")).toEqual([
			{ id: 1 },
			{ id: 2, os: ["linux"] },
		]);
		expect(
			instanceDownloads(
				instance([["linux"], ["windows"]]),
				"1.0",
				"/g",
				"linux",
				undefined,
			),
		).toEqual([
			{
				instanceId: "1.0",
				installDir: "/g",
				os: "linux",
				download: {
					type: "download",
					source: "https",
					url: "https://x/f",
					os: ["linux"],
				},
			},
		]);
	});
});

describe("detectVariant", () => {
	it("finds the first variant whose executable is in the folder", async () => {
		vi.mocked(exists).mockImplementation(
			async (path) => path === "/g/game.exe",
		);
		expect(await detectVariant("/g", both, instance())).toBe("windows");
		vi.mocked(exists).mockResolvedValue(false);
		expect(await detectVariant("/g", both, instance())).toBeUndefined();
	});

	it("asks the search for a variant with nothing to look for", async () => {
		vi.mocked(exists).mockResolvedValue(false);
		const tagged = instance([["linux"], ["windows"]]);
		const search = vi.fn(async (os: string) => os === "windows");
		expect(await detectVariant("/g", unnamed, tagged, undefined, search)).toBe(
			"windows",
		);
		expect(search.mock.calls.map(([os]) => os)).toEqual(["linux", "windows"]);
		// Without a search, nothing is found
		expect(await detectVariant("/g", unnamed, tagged)).toBeUndefined();
	});
});
