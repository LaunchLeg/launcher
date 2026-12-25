import { describe, expect, it } from "vitest";
import { runArgv, winepath } from "#lib/tools/run.js";

const values = {
	file: "C:\\Games\\Pack (1)\\a b.nsp",
	gameDir: "C:\\Games\\Pack (1)",
	installDir: "C:\\Eden",
	gamesDir: "C:/Eden/Games",
};

describe("a tool's run arguments", () => {
	it("fill in the game's file as one argument, and put the game's arguments last", () => {
		expect(
			runArgv([{ value: "-f -g {file}" }], "windows", values, ["-x"]),
		).toEqual(["-f", "-g", "C:\\Games\\Pack (1)\\a b.nsp", "-x"]);
	});

	it("put the game's arguments where {args} stands, and only the system's own", () => {
		expect(
			runArgv(
				[
					{ value: "{args} --" },
					{ value: '"{installDir}/{file}"', os: ["linux"] },
					{ value: "{file}", os: ["windows"] },
				],
				"windows",
				values,
				["-a", "b c"],
			),
		).toEqual(["-a", "b c", "--", "C:\\Games\\Pack (1)\\a b.nsp"]);
	});

	it("name a Linux file on Wine's Z: drive", () => {
		expect(winepath("/home/me/Games/a b.nsp")).toBe(
			"Z:\\home\\me\\Games\\a b.nsp",
		);
	});
});
