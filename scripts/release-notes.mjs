#!/usr/bin/env node
/**
 * Prints the notes of a GitHub release: the version's section of CHANGELOG.md,
 * which file to take, and a link to the commits since the last release.
 *
 *   node scripts/release-notes.mjs [tag of the last release]
 *
 * Reads GITHUB_REPOSITORY.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readChangelog } from "./changelog.mjs";

/**
 * @param {{ version: string, previous?: string, repository: string,
 *   changes: string }} release previous is the last release's tag, if there is one
 */
const releaseNotes = ({ version, previous, repository, changes }) => {
	const url = `https://github.com/${repository}`;
	const docs = `${url}/blob/main/docs/guide`;
	return [
		changes,
		"## Download",
		[
			"- **Windows:** `_x64-setup.exe`",
			"- **Linux:** `.deb`, `.rpm`, `.pkg.tar.zst` (Arch) or `.AppImage` (everything else). " +
				`[Which one?](${docs}/linux.md#installing-the-launcher)`,
		].join("\n"),
		"Windows may warn about an unknown publisher, because the installer isn't signed yet. " +
			"Only add registries you trust: they decide what gets downloaded and run.",
		`**New here?** [Getting started](${docs}/getting-started.md)`,
		...(previous
			? [
					`**All commits:** [${previous}...v${version}](${url}/compare/${previous}...v${version})`,
				]
			: []),
	].join("\n\n");
};

const main = () => {
	const repository = process.env.GITHUB_REPOSITORY;
	if (!repository) throw new Error("needs GITHUB_REPOSITORY");
	const { version } = JSON.parse(
		fs.readFileSync(
			path.resolve(import.meta.dirname, "..", "package.json"),
			"utf8",
		),
	);
	console.log(
		releaseNotes({
			version,
			previous: process.argv[2],
			repository,
			changes: readChangelog(version),
		}),
	);
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	try {
		main();
	} catch (error) {
		console.error(
			`Release notes: ${error instanceof Error ? error.message : error}`,
		);
		process.exit(1);
	}
}

export { releaseNotes };
