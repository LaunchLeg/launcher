import { describe, expect, it } from "vitest";
import {
	PadInput,
	type PadReading,
	padStyle,
	scrollSpeed,
} from "#lib/system/gamepad.js";

const pad = (
	pressed: number[] = [],
	axes: number[] = [0, 0, 0, 0],
	mapping = "standard",
): PadReading => ({
	mapping,
	axes,
	buttons: Array.from({ length: 17 }, (_, index) => ({
		pressed: pressed.includes(index),
	})),
});

// Listening, with nothing held
const ready = () => {
	const input = new PadInput();
	input.update([pad()], 0);
	return input;
};

describe("PadInput", () => {
	it("reports a press and its release once", () => {
		const input = ready();
		expect(input.update([pad([0])], 10)).toEqual([
			{ button: "confirm", type: "down" },
		]);
		expect(input.update([pad([0])], 2000)).toEqual([]);
		expect(input.update([pad()], 2010)).toEqual([
			{ button: "confirm", type: "up" },
		]);
	});

	it("repeats a held direction", () => {
		const input = ready();
		expect(input.update([pad([13])], 0)).toHaveLength(1);
		expect(input.update([pad([13])], 300)).toEqual([]);
		expect(input.update([pad([13])], 400)).toEqual([
			{ button: "down", type: "repeat" },
		]);
		expect(input.update([pad([13])], 450)).toEqual([]);
		expect(input.update([pad([13])], 510)).toHaveLength(1);
	});

	it("reads the left stick by its stronger axis, without flutter", () => {
		const input = ready();
		expect(input.update([pad([], [0.5, 0.2, 0, 0])], 0)).toEqual([]);
		expect(input.update([pad([], [0.8, 0.3, 0, 0])], 1)).toEqual([
			{ button: "right", type: "down" },
		]);
		expect(input.update([pad([], [0.5, 0.55, 0, 0])], 2)).toEqual([]);
		expect(input.update([pad([], [0.3, 0, 0, 0])], 3)).toEqual([
			{ button: "right", type: "up" },
		]);
	});

	it("ignores what is held when it starts listening", () => {
		const input = new PadInput();
		expect(input.update([pad([0])], 0)).toEqual([]);
		expect(input.update([pad([0])], 10)).toEqual([]);
		input.update([pad()], 20);
		expect(input.update([pad([0])], 30)).toHaveLength(1);
		expect(input.release()).toEqual([{ button: "confirm", type: "up" }]);
		expect(input.update([pad([0])], 40)).toEqual([]);
	});

	it("leaves controllers with an unknown layout alone", () => {
		const input = ready();
		expect(input.update([pad([0], [1, 0, 0, 0], "")], 0)).toEqual([]);
	});

	it("takes two controllers as one", () => {
		const input = ready();
		input.update([pad([0]), pad()], 0);
		expect(input.update([pad([0]), pad([0])], 10)).toEqual([]);
	});
});

describe("scrollSpeed", () => {
	it("rests within the dead zone and is full at the edge", () => {
		expect(scrollSpeed([pad([], [0, 0, 0, 0.1])])).toBeCloseTo(0);
		expect(scrollSpeed([pad([], [0, 0, 0, -1])])).toBeCloseTo(-1);
		expect(scrollSpeed([])).toBe(0);
	});
});

it("knows whose controller is connected", () => {
	const pad = (id: string, connected = true) => ({ id, connected });
	expect(padStyle([])).toBe("xbox");
	expect(padStyle([null, pad("Xbox 360 Controller")])).toBe("xbox");
	expect(padStyle([pad("DualSense Wireless Controller", false)])).toBe("xbox");
	expect(
		padStyle([pad("Wireless Controller (Vendor: 054c Product: 0ce6)")]),
	).toBe("playstation");
	expect(padStyle([pad("Pro Controller (Vendor: 057e Product: 2009)")])).toBe(
		"nintendo",
	);
});
