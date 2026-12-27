#!/usr/bin/env node
/**
 * Sets the version of a nightly build in the files that keep it, and prints it:
 * the next patch with the day, like 1.0.1-nightly.20260131, which is newer than
 * 1.0.0 and older than 1.0.1. Cargo.lock has it too, as licenses.mjs reads it
 * with --locked. The nightly workflow runs this in each of its jobs; the change
 * is never committed.
 *
 *   node scripts/nightly.mjs 20260131
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * @param {string} version The last release's
 * @param {string} day
 */
const nightlyVersion = (version, day) => {
	const [, major, minor, patch] = /^(\d+)\.(\d+)\.(\d+)$/.exec(version) ?? [];
	if (!patch) throw new Error(`${version}: not a release's version`);
	if (!/^\d{8}$/.test(day)) throw new Error("needs a day, like 20260131");
	return `${major}.${minor}.${Number(patch) + 1}-nightly.${day}`;
};

/**
 * @param {string} root The project folder
 * @param {string} day
 */
const setNightlyVersion = (root, day) => {
	const file = (/** @type {string} */ name) => path.join(root, name);
	const { version } = JSON.parse(fs.readFileSync(file("package.json"), "utf8"));
	const next = nightlyVersion(version, day);
	for (const [name, line] of [
		["package.json", `"version": "${version}"`],
		["src-tauri/tauri.conf.json", `"version": "${version}"`],
		["src-tauri/Cargo.toml", `\nversion = "${version}"`],
		["src-tauri/Cargo.lock", `\nname = "launchleg"\nversion = "${version}"`],
	]) {
		const text = fs.readFileSync(file(name), "utf8");
		if (!text.includes(line)) throw new Error(`${name}: not at ${version}`);
		// The first one is the launcher's own
		fs.writeFileSync(
			file(name),
			text.replace(line, line.replace(version, next)),
		);
	}
	return next;
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	try {
		const root = path.resolve(import.meta.dirname, "..");
		console.log(setNightlyVersion(root, process.argv[2] ?? ""));
	} catch (error) {
		console.error(`Nightly: ${error instanceof Error ? error.message : error}`);
		process.exit(1);
	}
}

export { nightlyVersion, setNightlyVersion };
