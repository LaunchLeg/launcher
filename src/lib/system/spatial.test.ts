import { describe, expect, it } from "vitest";
import { type Box, pickTarget, type Target } from "#lib/system/spatial.js";

const box = (
	left: number,
	top: number,
	width: number,
	height: number,
): Box => ({
	left,
	top,
	right: left + width,
	bottom: top + height,
});
const same = (b: Box): Target => ({ box: b, area: "same" });
const pinned = (b: Box): Target => ({ box: b, area: "pinned" });
const other = (b: Box): Target => ({ box: b, area: "other" });

// Three columns of cards, the last row with only one
const cards = [
	box(300, 100, 200, 80),
	box(510, 100, 200, 80),
	box(720, 100, 200, 80),
	box(300, 200, 200, 80),
];

describe("pickTarget", () => {
	it("moves along a grid", () => {
		const targets = cards.map(same);
		expect(pickTarget(cards[0], targets, "right", false)).toBe(1);
		expect(pickTarget(cards[1], targets, "left", false)).toBe(0);
		expect(pickTarget(cards[0], targets, "down", false)).toBe(3);
		expect(pickTarget(cards[3], targets, "up", false)).toBe(0);
	});

	it("goes to the nearest card of a shorter row", () => {
		expect(pickTarget(cards[2], cards.map(same), "down", false)).toBe(3);
	});

	it("stays at the end of a row", () => {
		expect(
			pickTarget(cards[2], cards.map(same), "right", false),
		).toBeUndefined();
		// The card above is to the right, but not on this row
		expect(
			pickTarget(cards[3], cards.map(same), "right", false),
		).toBeUndefined();
	});

	it("stays in a scrolling list instead of leaving it for what is nearer", () => {
		const targets = [same(box(0, 300, 200, 40)), other(box(0, 210, 200, 40))];
		expect(pickTarget(box(0, 160, 200, 40), targets, "down", false)).toBe(0);
	});

	it("scrolls on before leaving a list that has more", () => {
		const from = box(0, 160, 200, 40);
		const targets = [other(box(0, 210, 200, 40))];
		expect(pickTarget(from, targets, "down", true)).toBe("scroll");
		expect(pickTarget(from, targets, "down", false)).toBe(0);
	});

	it("reaches a pinned head once the list is at its top", () => {
		const search = pinned(box(700, 10, 200, 36));
		const targets = [...cards.map(same), search];
		expect(pickTarget(cards[0], targets, "up", true)).toBe("scroll");
		expect(pickTarget(cards[0], targets, "up", false)).toBe(4);
		expect(pickTarget(search.box, targets, "down", false)).toBe(2);
	});

	it("goes up or down into another part only when it is in line", () => {
		const sidebar = other(box(0, 400, 200, 40));
		expect(pickTarget(cards[3], [sidebar], "down", false)).toBeUndefined();
	});

	it("goes across into another part even when nothing is level", () => {
		const sidebar = [other(box(0, 10, 200, 40)), other(box(0, 50, 200, 40))];
		expect(pickTarget(cards[3], sidebar, "left", false)).toBe(1);
	});

	it("enters and leaves a control inside another", () => {
		const tile = box(300, 100, 400, 60);
		const inner = box(640, 120, 32, 18);
		const next = box(710, 100, 400, 60);
		const targets = [same(tile), same(inner), same(next)];
		expect(pickTarget(tile, targets, "right", false)).toBe(1);
		expect(pickTarget(inner, targets, "right", false)).toBe(2);
		expect(pickTarget(inner, targets, "left", false)).toBe(0);
	});
});
