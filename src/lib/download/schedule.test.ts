import { describe, expect, it } from "vitest";
import { isOpen, isTime, untilChange } from "#lib/download/schedule.js";

const at = (time: string, seconds = 0) => {
	const [hours, minutes] = time.split(":").map(Number);
	return new Date(2026, 0, 15, hours, minutes, seconds);
};
const MINUTE = 60_000;

describe("download hours", () => {
	it("are open from the first time until the second", () => {
		const hours = { from: "09:30", to: "17:00" };
		expect(isOpen(hours, at("09:29", 59))).toBe(false);
		expect(isOpen(hours, at("09:30"))).toBe(true);
		expect(isOpen(hours, at("16:59", 59))).toBe(true);
		expect(isOpen(hours, at("17:00"))).toBe(false);
	});

	it("may cross midnight", () => {
		const hours = { from: "23:00", to: "07:00" };
		expect(isOpen(hours, at("22:59"))).toBe(false);
		expect(isOpen(hours, at("23:00"))).toBe(true);
		expect(isOpen(hours, at("00:00"))).toBe(true);
		expect(isOpen(hours, at("06:59"))).toBe(true);
		expect(isOpen(hours, at("07:00"))).toBe(false);
	});

	it("are the whole day when both times are the same or can't be read", () => {
		for (const hours of [
			{ from: "08:00", to: "08:00" },
			{ from: "", to: "08:00" },
			{ from: "08:00", to: "25:00" },
		]) {
			expect(isOpen(hours, at("03:00"))).toBe(true);
			expect(untilChange(hours, at("03:00"))).toBeUndefined();
		}
	});

	it("say how long until they open or close", () => {
		const hours = { from: "23:00", to: "07:00" };
		expect(untilChange(hours, at("22:00"))).toBe(60 * MINUTE);
		expect(untilChange(hours, at("22:59", 30))).toBe(30_000);
		expect(untilChange(hours, at("23:00"))).toBe(8 * 60 * MINUTE);
		expect(untilChange(hours, at("06:00"))).toBe(60 * MINUTE);
		expect(untilChange(hours, at("07:00"))).toBe(16 * 60 * MINUTE);
	});

	it("takes only times of the day", () => {
		expect(["00:00", "23:59"].every(isTime)).toBe(true);
		expect(["24:00", "1:00", "12:60", "", undefined].some(isTime)).toBe(false);
	});
});
