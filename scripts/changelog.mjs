#!/usr/bin/env node
/**
 * Prints what CHANGELOG.md says of a version, for its release notes. Fails when
 * it says nothing, so no release goes out without them.
 *
 *   node scripts/changelog.mjs [version]     # package.json's without one
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");

/**
 * The text under a version's heading, up to the next version's.
 * @param {string} changelog
 * @param {string} version
 */
const changelogSection = (changelog, version) => {
	const section = changelog
		.replace(/\r\n/g, "\n")
		.split(/^## /m)
		.slice(1)
		.find((part) => part.split("\n", 1)[0].trim() === version);
	// GitHub would break a paragraph or a list item where the file wraps it
	const text = section
		?.slice(section.indexOf("\n") + 1)
		.replace(/(?<!\n)\n *(?=[^\s*#-])/g, " ")
		.trim();
	if (!section?.includes("\n") || !text)
		throw new Error(
			`CHANGELOG.md has nothing under "## ${version}". Write what changed for players first.`,
		);
	return text;
};

/** @param {string} version */
const readChangelog = (version) =>
	changelogSection(
		fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8"),
		version,
	);

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	try {
		const version =
			process.argv[2] ??
			JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
				.version;
		console.log(readChangelog(version));
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exit(1);
	}
}

export { changelogSection, readChangelog };
