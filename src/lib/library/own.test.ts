import { expect, test } from "vitest";
import { checkNew, newOwnEntry, pickedFile } from "#lib/library/own.js";

test("reads a game from the file picked", () => {
	expect(pickedFile("D:\\Games\\Old_Game\\old-game.exe", "windows")).toEqual({
		installPath: "D:\\Games\\Old_Game",
		file: "old-game.exe",
		os: "windows",
		name: "old game",
	});
	expect(pickedFile("C:\\game.exe", "windows").installPath).toBe("C:\\");
	expect(pickedFile("/run.sh", "linux").installPath).toBe("/");
	expect(pickedFile("/home/me/game/start.x86_64", "linux")).toMatchObject({
		file: "start.x86_64",
		os: "linux",
		name: "start",
	});
	expect(pickedFile("/home/me/game/Game.exe", "linux").os).toBe("windows");
});

test("adds a file once, and lets a game keep its own", () => {
	const game = {
		name: "Old",
		installPath: "D:\\Old",
		file: "old.exe",
		os: "windows" as const,
	};
	const entry = newOwnEntry(game);
	const again = { installPath: "d:/old", file: "Old.exe" };
	expect(() => checkNew([entry], again)).toThrow();
	checkNew([entry], again, entry.appId);
	checkNew([entry], { ...again, file: "other.exe" });
});
