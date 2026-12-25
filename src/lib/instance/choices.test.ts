import { describe, expect, it, vi } from "vitest";
import type { AppDetails, InstanceDetails } from "#schema/registry.js";

vi.mock("@tauri-apps/plugin-os", () => ({ platform: vi.fn(() => "windows") }));
vi.mock("@tauri-apps/plugin-fs", () => ({ exists: vi.fn() }));
vi.mock("@tauri-apps/api/path", () => ({ join: vi.fn() }));

const {
	entryChoices,
	instanceChoices,
	instanceFiles,
	isSupportedInstance,
	pickChoices,
} = await import("#lib/instance/choices.js");

// Steam for both systems, a torrent of the Windows files only, and a patch
// every one of them gets
const instance = {
	tasks: [
		{
			type: "choice",
			id: "source",
			name: "Source",
			options: [
				{
					id: "steam",
					name: "Steam",
					tasks: [{ type: "download", source: "steam", appId: 1, depotId: 2 }],
				},
				{
					id: "torrent",
					name: "Torrent",
					tasks: [
						{
							type: "download",
							source: "torrent",
							url: "magnet:?xt=urn:btih:x",
							os: ["windows"],
						},
					],
				},
			],
		},
		{ type: "download", source: "https", url: "https://x/patch.zip" },
	],
} as unknown as InstanceDetails;

const sources = (os: "windows" | "linux", source?: string) =>
	instanceFiles(instance, os, source ? { source } : undefined).map(
		(download) => download.source,
	);

describe("instance choices", () => {
	it("offers the options that have files for a variant", () => {
		const options = (os: "windows" | "linux") =>
			instanceChoices(instance, os).flatMap((c) => c.options.map((o) => o.id));
		expect(options("windows")).toEqual(["steam", "torrent"]);
		expect(options("linux")).toEqual(["steam"]);
		expect(instanceChoices({ tasks: [] }, "windows")).toEqual([]);
	});

	it("takes the downloads of the option picked, and the shared ones", () => {
		expect(sources("windows", "torrent")).toEqual(["torrent", "https"]);
		expect(sources("windows", "steam")).toEqual(["steam", "https"]);
	});

	it("falls back to the first option offered", () => {
		// Nothing picked yet (an older install, an imported folder)
		expect(sources("windows")).toEqual(["steam", "https"]);
		// One the registry dropped
		expect(pickChoices(instance, "windows", { source: "mirror" })).toEqual({
			source: "steam",
		});
		// One not offered for the variant
		expect(
			entryChoices(instance, { choices: { source: "torrent" } }, "linux"),
		).toEqual({ source: "steam" });
	});
});

describe("isSupportedInstance", () => {
	const download = { type: "download", source: "https", url: "https://x/a" };
	const unknown = { type: "download", source: "ipfs", cid: "bafy" };
	const of = (tasks: unknown[]) =>
		({ version: "1", tasks }) as unknown as InstanceDetails;
	const choice = (tasks: unknown[]) => ({
		type: "choice",
		id: "c",
		name: "C",
		options: [{ id: "o", name: "O", tasks }],
	});

	it("knows the tasks of the instance and its options", () => {
		expect(isSupportedInstance({}, of([download]))).toBe(true);
		expect(isSupportedInstance({}, of([unknown]))).toBe(false);
		expect(isSupportedInstance({}, of([choice([download])]))).toBe(true);
		expect(isSupportedInstance({}, of([choice([unknown])]))).toBe(false);
	});

	it("knows the tasks of the app's patches it gets", () => {
		const app = {
			patches: [
				{
					id: "p",
					when: "install",
					instances: ["2"],
					tasks: [{ type: "patch", kind: "xdelta" }],
				},
			],
		} as unknown as AppDetails;
		expect(isSupportedInstance(app, of([download]))).toBe(true);
		expect(isSupportedInstance(app, { ...of([download]), version: "2" })).toBe(
			false,
		);
	});
});
