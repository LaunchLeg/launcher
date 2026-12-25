import { describe, expect, it } from "vitest";
import { gridHeight, rowsInView, rowTop } from "#lib/library/rows.js";

const layout = { columns: 4, height: 90, gap: 10 };

describe("gridHeight", () => {
	it("counts the last row whole, with a gap between rows only", () => {
		expect(gridHeight(0, layout)).toBe(0);
		expect(gridHeight(1, layout)).toBe(90);
		expect(gridHeight(9, layout)).toBe(290);
		expect(rowTop(2, layout)).toBe(200);
	});
});

describe("rowsInView", () => {
	it("shows the rows in view and half a view around them", () => {
		expect(rowsInView(4000, layout, 0, 400)).toEqual({ first: 0, end: 6 });
		expect(rowsInView(4000, layout, -50_000, 400)).toEqual({
			first: 498,
			end: 506,
		});
	});

	it("ends with the grid", () => {
		expect(rowsInView(10, layout, 0, 400)).toEqual({ first: 0, end: 3 });
		expect(rowsInView(4000, layout, -99_700, 400)).toEqual({
			first: 995,
			end: 1000,
		});
	});

	it("shows none of a grid that is far away", () => {
		for (const top of [5000, -200_000]) {
			const { first, end } = rowsInView(400, layout, top, 400);
			expect(end - first).toBe(0);
		}
	});

	it("shows every row at some scroll position", () => {
		const seen = new Set<number>();
		for (let top = 0; top > -100_000; top -= 400) {
			const { first, end } = rowsInView(4000, layout, top, 400);
			for (let row = first; row < end; row++) seen.add(row);
		}
		expect(seen.size).toBe(1000);
	});
});
