import { describe, expect, it, vi } from "vitest";
import {
	foldName,
	matchesQuery,
	matchesTag,
	matchRanges,
	startsWithQuery,
} from "#lib/library/search.js";

/** The parts of the name a search marks. */
const marked = (name: string, query: string) =>
	matchRanges(name, query).map(([start, end]) => name.slice(start, end));

describe("foldName", () => {
	it("drops case, accents and strokes", () => {
		expect(foldName("Żółta ŁÓDŹ")).toBe("zolta lodz");
		expect(foldName("Straße Ærø")).toBe("strasse aero");
	});
});

describe("matchesQuery", () => {
	it("keeps the names it folded, however many there are", () => {
		const names = Array.from({ length: 25_000 }, (_, i) => `Game é ${i}`);
		const search = () => {
			const fold = vi.spyOn(String.prototype, "normalize");
			for (const name of names) matchesQuery(name, "nothing");
			const { length } = fold.mock.calls;
			fold.mockRestore();
			return length;
		};
		expect(search()).toBeGreaterThan(names.length);
		expect(search()).toBe(0);
	});

	it.each([
		["Ödland", "odl"],
		["Iron Hive", " iron h "],
		["Anything", ""],
		["Żółta Łódź", "zolta lodz"],
		["Żółta Łódź", "łódź"],
		["The Witcher® 3: Wild Hunt", "witcher 3"],
		["The Witcher® 3: Wild Hunt", "wild witcher"],
		["Spider-Man", "spiderman"],
		["Spider-Man", "spider man"],
		["Spider-Man", "spider-man"],
		["Half-Life 2", "half life"],
		["Half-Life 2", "halflife 2"],
		["Baldur’s Gate", "baldur's"],
		["Baldur's Gate", "baldurs gate"],
		["Ratchet & Clank", "ratchet and clank"],
		["Ratchet & Clank", "ratchet clank"],
		["Grand Theft Auto V", "gta"],
		["Grand Theft Auto V", "gta v"],
		["Iron Hive", "ih"],
		["Ведьмак 3", "ведьмак"],
		["What?!", "?!"],
	])("finds %s by %j", (name, query) => {
		expect(matchesQuery(name, query)).toBe(true);
	});

	it.each([
		["Iron Hive", "ironh"],
		["Iron Hive", "iron x"],
		// Another word of the search has to start one of the name's
		["Iron Fish", "iron h"],
		// Two initials of a longer name would find too much
		["Grand Theft Auto V", "gt"],
		["Iron Hive", "?!"],
	])("doesn't find %s by %j", (name, query) => {
		expect(matchesQuery(name, query)).toBe(false);
	});
});

describe("matchRanges", () => {
	it("marks what was found in the name as it is written", () => {
		expect(marked("The Ödland", "odl")).toEqual(["Ödl"]);
		expect(marked("Spider-Man 2", "spiderman")).toEqual(["Spider-Man"]);
		expect(marked("Baldur’s Gate", "baldurs")).toEqual(["Baldur’s"]);
		expect(marked("The Witcher® 3: Wild Hunt", "wild witcher")).toEqual([
			"Witcher",
			"Wild",
		]);
		expect(marked("Grand Theft Auto V", "gta")).toEqual(["G", "T", "A"]);
	});

	it("marks nothing without a search or a match", () => {
		expect(matchRanges("Iron Hive", "nothing")).toEqual([]);
		expect(matchRanges("Iron Hive", "  ")).toEqual([]);
	});
});

it("tells names that start with the search", () => {
	expect(startsWithQuery("Spider-Man", "spiderm")).toBe(true);
	expect(startsWithQuery("Iron Man", "man")).toBe(false);
});

it("finds a tag by its start, from three letters on", () => {
	expect(matchesTag(["Łamigłówki"], "lam")).toBe(true);
	expect(matchesTag(["Łamigłówki"], "la")).toBe(false);
	expect(matchesTag(["Łamigłówki"], "główki")).toBe(false);
});

it("finds no tag by signs alone, nor by what is short without them", () => {
	expect(matchesTag(["Co-op", "Puzzle"], "???")).toBe(false);
	expect(matchesTag(["Co-op"], "C++")).toBe(false);
	expect(matchesTag(["Co-op"], "co-o")).toBe(true);
	expect(startsWithQuery("Puzzle", "???")).toBe(false);
});
