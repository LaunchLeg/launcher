import { expect, it } from "vitest";
import {
	choiceOf,
	isPicked,
	lostPicks,
	patternsOf,
	togglePick,
} from "#lib/instance/savesChoice.js";

it("checks a folder in place of what is in it", () => {
	const files = ["*.sav", "/slots/1.dat", "/slots2/1.dat"];
	const picked = togglePick(files, "/slots");
	expect(picked).toEqual(["*.sav", "/slots2/1.dat", "/slots"]);
	expect(isPicked(picked, "/slots", "1.dat")).toBe(true);
	expect(isPicked(picked, "/slots2")).toBe(false);
	expect(togglePick(picked, "/slots")).toEqual(["*.sav", "/slots2/1.dat"]);
});

it("finds checked files that are gone", () => {
	const files = ["/a.sav", "/old/b.sav", "/slots/c.sav", "*.dat"];
	expect(lostPicks(files, "", ["a.sav", "slots"])).toEqual(["/old/b.sav"]);
	expect(lostPicks(files, "/slots", [])).toEqual(["/slots/c.sav"]);
});

it("replaces the patterns and keeps what is checked", () => {
	const files = choiceOf(["/a.sav", "*.old"], " *.sav,, slots/*.dat ,*.sav");
	expect(files).toEqual(["/a.sav", "*.sav", "slots/*.dat"]);
	expect(patternsOf(files)).toEqual(["*.sav", "slots/*.dat"]);
});
