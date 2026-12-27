import { describe, expect, it } from "vitest";
import { compareListed, NOTHING_FRESH, withSeen } from "#lib/library/fresh.js";

const registry = (id: string, games: Record<string, string[]>) => ({
	id,
	apps: Object.entries(games).map(([appId, versions]) => ({
		id: appId,
		instances: versions.map((version) => ({ version })),
	})),
});

describe("what is new in the registries", () => {
	const first = compareListed(NOTHING_FRESH, [registry("r", { a: ["1"] })]);

	it("takes all a registry just added has as known", () => {
		expect(first.fresh).toEqual({});
		expect(compareListed(first, [registry("r", { a: ["1"] })])).toBe(first);
	});

	it("finds new games and new versions, until they are looked at", () => {
		const next = compareListed(first, [
			registry("r", { a: ["1", "2"], b: ["1"] }),
		]);
		expect(next.fresh).toEqual({ a: ["2"], b: [] });
		const later = compareListed(next, [
			registry("r", { a: ["1", "2", "3"], b: ["1", "2"] }),
		]);
		expect(later.fresh).toEqual({ a: ["2", "3"], b: [] });
		expect(withSeen(later, "a").fresh).toEqual({ b: [] });
		expect(withSeen(later).fresh).toEqual({});
	});

	it("leaves out hidden versions and games another registry had", () => {
		const both = compareListed(first, [
			registry("r", { a: ["1"] }),
			registry("s", {}),
		]);
		const hidden = {
			id: "r",
			apps: [
				{
					id: "a",
					instances: [{ version: "1" }, { version: "2", hidden: true }],
				},
			],
		};
		expect(
			compareListed(both, [hidden, registry("s", { a: ["1"] })]).fresh,
		).toEqual({});
	});

	it("knows a game and a version its registry gave another id", () => {
		const renamed = {
			id: "r",
			apps: [
				{
					id: "b",
					renamedFrom: ["a"],
					instances: [
						{ version: "1.0", renamedFrom: ["1"] },
						{ version: "2.0" },
					],
				},
			],
		};
		expect(compareListed(first, [renamed]).fresh).toEqual({ b: ["2.0"] });
	});
});
