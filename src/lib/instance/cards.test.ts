import { expect, test } from "vitest";
import {
	DEFAULT_CARDS,
	fillCards,
	moveCard,
	packCards,
	parseCards,
	placeCard,
	resizeCard,
	setCardHidden,
} from "#lib/instance/cards.js";

const ids = (cards: { id: string }[]) => cards.map(({ id }) => id);

test("reads what it can and adds the cards that are missing", () => {
	expect(parseCards(undefined)).toEqual(DEFAULT_CARDS);
	const news = { id: "news", width: 1, height: 1, hidden: true };
	const cards = parseCards([
		news,
		{ id: "news", width: 2, height: 2 },
		{ id: "gone", width: 1, height: 1 },
		{ id: "mods", width: 9, height: 1 },
	]);
	expect(cards[0]).toEqual(news);
	expect(ids(cards)).toEqual([
		"news",
		"activity",
		"mods",
		"saves",
		"screenshots",
		"folder",
	]);
	expect(cards[2].width).toBe(1);
});

test("keeps sizes on the grid", () => {
	const sizeOf = (width: number, height: number) =>
		resizeCard(DEFAULT_CARDS, "mods", width, height)[1];
	expect(sizeOf(9, 9)).toMatchObject({ width: 4, height: 2 });
	expect(sizeOf(0, -1)).toMatchObject({ width: 1, height: 1 });
});

test("moves past hidden cards and stops at the ends", () => {
	const cards = setCardHidden(DEFAULT_CARDS, "mods", true);
	expect(ids(moveCard(cards, "activity", 1)).slice(0, 3)).toEqual([
		"saves",
		"mods",
		"activity",
	]);
	expect(moveCard(cards, "activity", -1)).toBe(cards);
	expect(moveCard(cards, "folder", 1)).toBe(cards);
});

test("packs cards into the first gap, as the grid does", () => {
	const cells = packCards(DEFAULT_CARDS, 4).map(
		({ column, row }) => `${column},${row}`,
	);
	expect(cells).toEqual(["0,0", "2,0", "3,0", "0,1", "2,1", "2,2"]);
	// Two columns: nothing is wider than the page
	expect(packCards([{ width: 4, height: 1 }], 2)).toEqual([
		{ column: 0, row: 0 },
	]);
});

test("puts a held card in the nearest place", () => {
	const place = (id: "folder" | "activity", column: number, row: number) =>
		placeCard(DEFAULT_CARDS, id, { column, row }, 4);
	expect(ids(place("folder", 0, 0))[0]).toBe("folder");
	// Not moved far enough
	expect(place("activity", 0.4, 0)).toBe(DEFAULT_CARDS);
	const moved = place("activity", 2, 0);
	const at = ids(moved).indexOf("activity");
	expect(packCards(moved, 4)[at]).toEqual({ column: 2, row: 0 });
	// Where it is put is where it stays
	expect(placeCard(moved, "activity", { column: 2, row: 0 }, 4)).toBe(moved);
});

test("stretches cards over the gaps", () => {
	const fill = (sizes: [number, number][], columns = 4) =>
		fillCards(
			sizes.map(([width, height]) => ({ width, height })),
			columns,
		).map(({ width, height }) => `${width}x${height}`);
	expect(fill([])).toEqual([]);
	// The narrow one first, then evenly
	expect(
		fill([
			[2, 1],
			[1, 1],
		]),
	).toEqual(["2x1", "2x1"]);
	expect(
		fill([
			[1, 1],
			[1, 1],
		]),
	).toEqual(["2x1", "2x1"]);
	expect(fill([[1, 1]])).toEqual(["4x1"]);
	expect(
		fill(
			[
				[4, 1],
				[1, 1],
			],
			2,
		),
	).toEqual(["2x1", "2x1"]);
	// Beside a tall one there is only room below
	expect(
		fill([
			[1, 1],
			[3, 2],
		]),
	).toEqual(["1x2", "3x2"]);
	// Every cell is taken, whatever shows
	for (let shown = 1; shown < 64; shown++)
		for (const columns of [2, 3, 4]) {
			const cards = fillCards(
				DEFAULT_CARDS.filter((_, at) => shown & (1 << at)),
				columns,
			);
			const rows = packCards(cards, columns).map(
				({ row }, at) => row + cards[at].height,
			);
			const area = cards.reduce(
				(sum, card) => sum + card.width * card.height,
				0,
			);
			expect(area).toBe(columns * Math.max(...rows));
		}
});
