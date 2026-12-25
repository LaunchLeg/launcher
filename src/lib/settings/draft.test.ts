import { describe, expect, it } from "vitest";
import { draftChanges, sameValue, withoutApplied, withValue } from "./draft";

describe("sameValue", () => {
	it("treats blank and unset as the same", () => {
		expect(sameValue("", undefined)).toBe(true);
		expect(sameValue(undefined, "")).toBe(true);
		expect(sameValue("a", undefined)).toBe(false);
	});

	it("compares lists and objects by content", () => {
		expect(sameValue(["a", "b"], ["a", "b"])).toBe(true);
		expect(sameValue(["a", "b"], ["b", "a"])).toBe(false);
		expect(sameValue({ a: 1, b: [1] }, { b: [1], a: 1 })).toBe(true);
		expect(sameValue({ a: 1 }, { a: 1, b: undefined })).toBe(true);
		expect(sameValue({ a: 1 }, { a: 2 })).toBe(false);
		expect(sameValue([], undefined)).toBe(false);
	});
});

describe("draft helpers", () => {
	it("drops a list edited back to what is saved", () => {
		const saved = { presets: ["a"] };
		const draft = withValue({}, saved, "presets", ["a", "b"]);
		expect(draftChanges(saved, draft)).toEqual({ presets: ["a", "b"] });
		expect(withValue(draft, saved, "presets", ["a"])).toEqual({});
	});

	it("forgets applied lists that still hold the saved value", () => {
		const draft = { presets: ["a", "b"], other: 1 };
		expect(withoutApplied(draft, { presets: ["a", "b"] })).toEqual({
			other: 1,
		});
		expect(withoutApplied(draft, { presets: ["a"] })).toEqual(draft);
	});
});
