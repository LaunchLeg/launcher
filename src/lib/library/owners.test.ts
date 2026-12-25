import { expect, test } from "vitest";
import {
	appOwners,
	keepOwners,
	ownedApps,
	shadowedNames,
} from "#lib/library/owners.js";
import type { AppDetails } from "#schema/registry.js";

const registry = (id: string, ...games: string[]) => ({
	id,
	apps: games.map(
		(game) => ({ id: game, name: `${id} ${game}` }) as AppDetails,
	),
});

test("an id used twice opens the first registry's app", () => {
	const owners = appOwners([registry("a", "x"), registry("b", "x", "y")], []);
	expect([...owners]).toEqual([
		["x", "a"],
		["y", "b"],
	]);
});

test("an installed game keeps the registry it came from", () => {
	const lists = [registry("a", "x"), registry("b", "x", "y")];
	const owners = appOwners(lists, [{ appId: "x", registryId: "b" }]);
	expect(
		lists.map((r) => ownedApps(r, owners).apps.map((a) => a.name)),
	).toEqual([[], ["b x", "b y"]]);
	expect(lists.map((r) => shadowedNames(r, owners))).toEqual([["a x"], []]);
});

test("a game whose registry is gone opens another's", () => {
	const owners = appOwners(
		[registry("a", "x")],
		[{ appId: "x", registryId: "gone" }],
	);
	expect(owners.get("x")).toBe("a");
});

test("owners that say the same stay the same map", () => {
	const lists = [registry("a", "x"), registry("b", "x", "y")];
	const before = appOwners(lists, []);
	expect(
		keepOwners(before, appOwners(lists, [{ appId: "x", registryId: "a" }])),
	).toBe(before);
	const moved = appOwners(lists, [{ appId: "x", registryId: "b" }]);
	expect(keepOwners(before, moved)).toBe(moved);
});
