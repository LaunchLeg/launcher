import { describe, expect, test } from "vitest";
import {
	findApp,
	findVersion,
	renamesOf,
	shownVersion,
	withRenames,
} from "#lib/library/renamed.js";
import type { AppSettings, LibraryEntry } from "#schema/library.js";
import type { RegistryDetails } from "#schema/registry.js";

const app = (id: string, extra: object = {}) => ({
	id,
	name: id,
	assets: { logo: "", background: "", card: "" },
	instances: [{ version: "1", tasks: [] }],
	...extra,
});
const registry = (id: string, ...apps: object[]) =>
	({ id, name: id, description: "", apps }) as unknown as RegistryDetails;
const entry = (appId: string, instanceId = "1", registryId?: string) =>
	({ appId, instanceId, registryId }) as LibraryEntry;

const local = (
	registries: RegistryDetails[],
	entries: LibraryEntry[],
	settings: Record<string, AppSettings> = {},
	unreadable = false,
) => {
	const renames = renamesOf(registries, { entries, settings, unreadable });
	return registries.map((item) => withRenames(item, renames));
};
const ids = (registries: RegistryDetails[]) =>
	registries.map(({ apps }) => apps.map(({ id }) => id));

const renamed = registry("a", app("new", { renamedFrom: ["older", "old"] }));

describe("a game with another id", () => {
	test("goes on under the one it is installed with", () => {
		const [now] = local([renamed], [entry("old", "1", "a")]);
		expect(now.apps[0].id).toBe("old");
		expect(findApp(now.apps, "new")?.id).toBe("old");
		expect(findApp(now.apps, "older")?.id).toBe("old");
		expect(renamed.apps[0].id).toBe("new");
	});
	test("also when only its settings and play time are left", () => {
		expect(ids(local([renamed], [], { old: {} }))).toEqual([["old"]]);
		expect(ids(local([renamed], [], { old: {}, new: {} }))).toEqual([["new"]]);
	});
	test("has the new one when nothing is there, or it is installed", () => {
		expect(local([renamed], [])[0]).toBe(renamed);
		expect(ids(local([renamed], [entry("old"), entry("new")]))).toEqual([
			["new"],
		]);
	});
	test("doesn't take the id of a game that is still listed", () => {
		const other = registry("b", app("old"));
		expect(ids(local([renamed, other], [entry("old")]))).toEqual([
			["new"],
			["old"],
		]);
	});
	test("doesn't take another registry's game, until that registry is gone", () => {
		const entries = [entry("old", "1", "b")];
		expect(ids(local([renamed, registry("b")], entries))).toEqual([
			["new"],
			[],
		]);
		expect(ids(local([renamed], entries, {}, true))).toEqual([["new"]]);
		expect(ids(local([renamed], entries))).toEqual([["old"]]);
	});
	test("two games can't both be the old one", () => {
		const both = registry(
			"a",
			app("x", { renamedFrom: ["old"] }),
			app("y", { renamedFrom: ["old"] }),
		);
		expect(ids(local([both], [entry("old")]))).toEqual([["old", "y"]]);
	});
});

describe("a version with another name", () => {
	const versions = registry(
		"a",
		app("game", {
			instances: [
				{ version: "2.0", renamedFrom: ["1.0"], tasks: [] },
				{ version: "beta", tasks: [] },
			],
			mods: [{ id: "m", instances: ["2.0", "beta"] }, { id: "n" }],
			patches: [{ id: "p", instances: ["2.0"] }],
		}),
	);
	test("keeps its folder's name here and shows the new one", () => {
		const [{ apps }] = local([versions], [entry("game", "1.0")]);
		const [first, second] = apps[0].instances;
		expect(first.version).toBe("1.0");
		expect(shownVersion(first)).toBe("2.0");
		expect(shownVersion(second)).toBe("beta");
		expect(findVersion(apps[0], "2.0")).toBe(first);
		expect(apps[0].mods?.map((mod) => mod.instances)).toEqual([
			["1.0", "beta"],
			undefined,
		]);
		expect(apps[0].patches?.[0].instances).toEqual(["1.0"]);
	});
	test("also for its play time, but not next to the new one's", () => {
		const played = (...names: string[]) => ({
			game: {
				playtime: Object.fromEntries(
					names.map((name) => [name, { seconds: 1, launches: 1 }]),
				),
			},
		});
		const version = (settings: Record<string, AppSettings>) =>
			local([versions], [], settings)[0].apps[0].instances[0].version;
		expect(version(played("1.0"))).toBe("1.0");
		expect(version(played("1.0", "2.0"))).toBe("2.0");
	});
	test("stays as it is once installed under the new one", () => {
		expect(
			local([versions], [entry("game", "1.0"), entry("game", "2.0")])[0],
		).toBe(versions);
	});
	test("goes with a game that has another id too", () => {
		const both = registry(
			"a",
			app("new", {
				renamedFrom: ["old"],
				instances: [{ version: "2.0", renamedFrom: ["1.0"], tasks: [] }],
			}),
		);
		const [{ apps }] = local([both], [entry("old", "1.0", "a")]);
		expect([apps[0].id, apps[0].instances[0].version]).toEqual(["old", "1.0"]);
	});
});
