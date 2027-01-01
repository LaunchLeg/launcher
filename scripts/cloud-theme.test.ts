// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { writeCloudTheme } from "./cloud-theme.mjs";

let out: string;
beforeEach(() => {
	out = fs.mkdtempSync(path.join(os.tmpdir(), "cloud-theme-"));
});
afterEach(() => fs.rmSync(out, { recursive: true, force: true }));

test("a brand's look needs nothing from npm any more", async () => {
	await writeCloudTheme({}, out);
	// Again over the one before
	await writeCloudTheme({}, out);
	expect(fs.readdirSync(out).sort()).toEqual([
		"files",
		"logo.svg",
		"theme.css",
	]);
	const css = fs.readFileSync(path.join(out, "theme.css"), "utf8");
	expect(css).not.toContain("@import");
	const files = [...css.matchAll(/url\(["']?([^"')]+)/g)].map(
		([, file]) => file as string,
	);
	expect(files.length).toBeGreaterThan(0);
	for (const file of files)
		expect(fs.existsSync(path.join(out, file)), file).toBe(true);
});

test("a folder with anything else in it is left alone", async () => {
	fs.writeFileSync(path.join(out, "notes.txt"), "mine");
	await expect(writeCloudTheme({}, out)).rejects.toThrow("other files");
	expect(fs.readdirSync(out)).toEqual(["notes.txt"]);
});
