import { expect, it } from "vitest";
import { newestNews, sortedNews, unseenNews } from "#lib/library/news.js";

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

it("knows what is newer than the news seen last", () => {
	const news = [
		{ title: "Old", date: "2026-01-02" },
		{ title: "New", date: "2026-12-01" },
		{ title: "Newer", date: "2026-12-05" },
	];
	const unseen = (seen?: string) =>
		unseenNews({ news }, seen).map(({ title }) => title);
	expect(unseen()).toEqual(["Newer"]);
	expect(unseen("2026-01-02 Old")).toEqual(["Newer", "New"]);
	expect(unseen("2026-12-05 Newer")).toEqual([]);
	expect(unseen("2026-12-01 Renamed since")).toEqual(["Newer"]);
});
