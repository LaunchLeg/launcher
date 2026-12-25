import { expect, it } from "vitest";
import { newestNews, sortedNews } from "#lib/library/news.js";

it("puts the newest news first, those of a day as listed", () => {
	const news = [
		{ title: "Old", date: "2026-01-02" },
		{ title: "First", date: "2026-12-01" },
		{ title: "Second", date: "2026-12-01" },
	];
	expect(sortedNews({ news }).map(({ title }) => title)).toEqual([
		"First",
		"Second",
		"Old",
	]);
	expect(newestNews({ news })).toBe("2026-12-01 First");
	expect(newestNews({})).toBeUndefined();
});
