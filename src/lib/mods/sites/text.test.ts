// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { readHtml, readMarkdown } from "#lib/mods/sites/text.js";

test("reads Markdown into blocks", () => {
	expect(
		readMarkdown(
			[
				"![logo](https://a.test/logo.png)",
				"# Big *mod* #",
				"Adds **many",
				"things** and [a page](https://a.test/x), `code`.",
				"",
				"- one",
				"2. snake_case_name",
				"---",
				"```",
				"# not a heading",
				"```",
			].join("\r\n"),
		),
	).toEqual([
		{ kind: "heading", spans: [{ text: "Big " }, { text: "mod" }] },
		{
			kind: "text",
			spans: [
				{ text: "Adds " },
				{ text: "many things", bold: true },
				{ text: " and " },
				{ text: "a page", link: "https://a.test/x" },
				{ text: ", " },
				{ text: "code", code: true },
				{ text: "." },
			],
		},
		{ kind: "item", spans: [{ text: "one" }] },
		{ kind: "item", spans: [{ text: "snake_case_name" }] },
		{ kind: "code", spans: [{ text: "# not a heading" }] },
	]);
});

test("reads headings written as HTML", () => {
	expect(readMarkdown('<h1 align="center">Guide</h1>\nText')).toEqual([
		{ kind: "heading", spans: [{ text: "Guide" }] },
		{ kind: "text", spans: [{ text: "Text" }] },
	]);
});

test("keeps only web links, and no HTML", () => {
	const [block] = readMarkdown(
		"<img src=x onerror=alert(1)>[run](javascript:alert) see https://a.test/b.",
	);
	expect(block.spans).toEqual([
		{ text: "run", link: undefined },
		{ text: " see " },
		{ text: "https://a.test/b", link: "https://a.test/b" },
		{ text: "." },
	]);
});

test("reads HTML into blocks", () => {
	expect(
		readHtml(
			'<h1>Pack</h1>\r\nMany <b>skins</b>. <a href="https://a.test">More</a><br><br><script>bad()</script><ul><li>One</li><li>Two</li></ul><img src="x">',
		),
	).toEqual([
		{ kind: "heading", spans: [{ text: "Pack" }] },
		{
			kind: "text",
			spans: [
				{ text: "Many " },
				{ text: "skins", bold: true },
				{ text: ". " },
				{ text: "More", link: "https://a.test" },
				{ text: "\n" },
			],
		},
		{ kind: "item", spans: [{ text: "One" }] },
		{ kind: "item", spans: [{ text: "Two" }] },
	]);
});

test("stays quick on text made to be slow", () => {
	const started = performance.now();
	for (const part of ["[", "![", "**a", "_a", "<a", "`", "- ", "| "])
		readMarkdown(part.repeat(60_000 / part.length));
	expect(performance.now() - started).toBeLessThan(3000);
});
