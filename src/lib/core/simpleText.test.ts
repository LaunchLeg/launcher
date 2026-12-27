import { expect, test } from "vitest";
import { readSimpleText } from "#lib/core/simpleText.js";

test("reads paragraphs, lists, bold and https links", () => {
	expect(
		readSimpleText(
			"First line\nsecond line\n\n- **Faster** start\n* See [notes](https://example.com/n)\n  and more\nAfter: https://example.com/a.",
		),
	).toEqual([
		{ kind: "text", spans: [{ text: "First line\nsecond line" }] },
		{
			kind: "item",
			spans: [{ bold: true, text: "Faster" }, { text: " start" }],
		},
		{
			kind: "item",
			spans: [
				{ text: "See " },
				{ text: "notes", link: "https://example.com/n" },
				{ text: "\nand more" },
			],
		},
		{
			kind: "text",
			spans: [
				{ text: "After: " },
				{ text: "https://example.com/a", link: "https://example.com/a" },
				{ text: "." },
			],
		},
	]);
});

test("leaves everything else as it is written", () => {
	for (const text of [
		"<b>x</b> <img src=x>",
		"# 1 2 * 3 ** 4",
		"1. one\n2. two",
		"`code` _a_ __init__",
		"[x](http://example.com) [y](javascript:alert)",
		"![p](file:///c)",
	])
		expect(readSimpleText(text)).toEqual([{ kind: "text", spans: [{ text }] }]);
	expect(readSimpleText(" \n ")).toEqual([]);
});
