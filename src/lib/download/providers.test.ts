import { describe, expect, it } from "vitest";
import { providersInUse } from "#lib/download/providers.js";
import type { DownloadConfig, RegistryDetails } from "#schema/registry.js";

// Only the field the check reads
const from = (source: DownloadConfig["source"]) =>
	[{ type: "download", source }] as unknown as DownloadConfig[];
const registry = (app: object) =>
	({
		apps: [{ id: "game", instances: [], ...app }],
	}) as unknown as RegistryDetails;
const used = (registries: RegistryDetails[]) =>
	[...providersInUse(registries)].sort();

describe("providersInUse", () => {
	it("is empty with no registries, or ones that download nothing", () => {
		expect(used([])).toEqual([]);
		expect(used([registry({})])).toEqual([]);
	});

	it("finds them in instances, mods and mod versions", () => {
		expect(
			used([
				registry({
					instances: [{ tasks: from("steam") }],
					mods: [
						{ tasks: from("https") },
						{ tasks: [], versions: [{ tasks: from("torrent") }] },
					],
				}),
			]),
		).toEqual(["http", "steam", "torrent"]);
	});

	it("counts pages, releases and builds as HTTP", () => {
		for (const source of ["https", "page", "release", "actions"] as const)
			expect(
				used([registry({ instances: [{ tasks: from(source) }] })]),
			).toEqual(["http"]);
	});

	it("adds up every registry", () => {
		expect(
			used([
				registry({ instances: [{ tasks: from("steam") }] }),
				registry({ instances: [{ tasks: from("torrent") }] }),
			]),
		).toEqual(["steam", "torrent"]);
	});
});
