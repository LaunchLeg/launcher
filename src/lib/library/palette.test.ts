import { expect, test } from "vitest";
import { findItems } from "#lib/library/palette.js";

const items = [
	{
		id: "l1",
		label: "Launch Grand Theft Auto V",
		verb: "Launch",
		name: "Grand Theft Auto V",
	},
	{
		id: "o1",
		label: "Grand Theft Auto V",
		name: "Grand Theft Auto V",
		searched: true,
	},
	{ id: "l2", label: "Launch Portal", verb: "Launch", name: "Portal" },
	{ id: "pause", label: "Pause downloads" },
	{ id: "port", label: "Port", group: "Torrents", searched: true },
];
const ids = (query: string) => findItems(items, query).map(({ id }) => id);

test("offers what is at hand before anything is typed", () => {
	expect(ids(" ")).toEqual(["l1", "l2", "pause"]);
});

test("finds a game by its name, and a command by its words and the name", () => {
	expect(ids("gta")).toEqual(["l1", "o1"]);
	expect(ids("launch gta")).toEqual(["l1"]);
	expect(ids("launch")).toEqual(["l1", "l2"]);
	expect(ids("nothing")).toEqual([]);
});

test("puts names that start with the search first, groups last", () => {
	expect(ids("port")).toEqual(["l2", "port"]);
	expect(ids("torrents")).toEqual(["port"]);
});
