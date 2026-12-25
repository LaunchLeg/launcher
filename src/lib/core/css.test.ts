import { expect, test } from "vitest";
import { cssUrl } from "#lib/core/css.js";

test("quotes an address, whatever is in it", () => {
	expect(cssUrl("https://example.com/cover (1).jpg")).toBe(
		'url("https://example.com/cover (1).jpg")',
	);
	expect(cssUrl("/it's.png")).toBe(`url("/it's.png")`);
	expect(cssUrl('/a"b\\c\nd.png')).toBe('url("/a\\22 b\\5c c\\a d.png")');
});
