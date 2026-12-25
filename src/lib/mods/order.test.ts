import { describe, expect, it } from "vitest";
import {
	byOrder,
	overlapOf,
	reinstallPlan,
	type SharedFile,
} from "#lib/mods/order.js";

const file = (
	path: string,
	mods: string[],
	holder: string | null,
): SharedFile => ({ path, mods, holder });

describe("byOrder", () => {
	const items = ["a", "b", "c", "d"].map((id) => ({ id }));
	const ids = (order?: string[]) => byOrder(items, order).map((i) => i.id);

	it("keeps the list without an order", () => {
		expect(ids()).toEqual(["a", "b", "c", "d"]);
		expect(ids([])).toEqual(["a", "b", "c", "d"]);
	});

	it("leaves the ones the order doesn't name in their places", () => {
		expect(ids(["d", "a", "gone", "c"])).toEqual(["d", "b", "a", "c"]);
	});
});

describe("reinstallPlan", () => {
	it("does nothing while every winner has its files", () => {
		expect(reinstallPlan([file("x", ["a", "b"], "b")], ["a", "b"])).toEqual([]);
		expect(reinstallPlan([], ["a"])).toEqual([]);
	});

	it("puts only the new winner in after a swap", () => {
		const files = [file("x", ["a", "b"], "b")];
		expect(reinstallPlan(files, ["b", "a", "c"])).toEqual(["a"]);
	});

	it("puts back the ones over a mod that comes again", () => {
		const files = [
			file("x", ["a", "b"], null),
			file("y", ["b", "c"], "c"),
			file("z", ["c", "d"], "d"),
		];
		expect(reinstallPlan(files, ["a", "b", "c", "d", "e"])).toEqual([
			"b",
			"c",
			"d",
		]);
	});

	it("leaves out mods that are off", () => {
		expect(reinstallPlan([file("x", ["a", "b"], "b")], ["a"])).toEqual(["a"]);
		expect(reinstallPlan([file("x", ["a", "b"], "b")], [])).toEqual([]);
	});
});

describe("overlapOf", () => {
	const files = [
		file("x", ["a", "b"], "b"),
		file("y", ["a", "c"], "c"),
		file("z", ["a"], null),
	];

	it("counts what a mod shares and wins", () => {
		expect(overlapOf(files, ["c", "a", "b"], "a")).toEqual({
			others: ["c", "b"],
			files: 2,
			won: 1,
		});
	});

	it("is nothing with mods that are off", () => {
		expect(overlapOf(files, ["b", "c"], "b")).toBeUndefined();
		expect(overlapOf(files, ["b", "c"], "a")).toBeUndefined();
	});
});
