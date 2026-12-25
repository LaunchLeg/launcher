#!/usr/bin/env node
/**
 * Fetches the files of a registry's HTTPS downloads and writes their SHA-256
 * hashes into it as `checksum`, in place: the rest of the file stays as it is.
 *
 *   yarn registry-fill <file> [--dry-run] [--only <instance>]
 *     --dry-run  fetches and prints, but writes nothing
 *     --only     only the downloads of the instance of this version ("1.0",
 *                or "example.mygame/1.0" when several apps have one)
 *
 * Files are hashed as they arrive, not kept on disk. With `extract` the hash
 * is the archive's. Other sources, checksum maps and checksum addresses are
 * left alone, as are files a mod downloads fresh before every launch.
 */
import fs from "node:fs";
import {
	applyEdits,
	checksumEdit,
	findDownloads,
	hashUrl,
} from "./registry/fill.ts";

const usage = () => {
	console.error(
		"Usage: yarn registry-fill <file> [--dry-run] [--only <instance>]",
	);
	process.exit(1);
};

let file;
let only;
let dryRun = false;
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
	const arg = args[index];
	if (arg === "--dry-run") dryRun = true;
	else if (arg === "--only") only = args[++index] ?? usage();
	else if (arg.startsWith("-") || file !== undefined) usage();
	else file = arg;
}
if (file === undefined) usage();

const size = (bytes) =>
	bytes < 1e6
		? `${Math.ceil(bytes / 1e3)} kB`
		: bytes < 1e9
			? `${(bytes / 1e6).toFixed(1)} MB`
			: `${(bytes / 1e9).toFixed(2)} GB`;

const text = fs.readFileSync(file, "utf8");
let found;
try {
	found = findDownloads(text, only);
} catch (error) {
	console.error(`${file}: not JSON: ${error.message}`);
	process.exit(1);
}
const { targets, skipped } = found;
const say = ({ line, path }, message) =>
	console.log(`${file}:${line}: ${path}: ${message}`);

for (const item of skipped) say(item, `skipped: ${item.reason}`);
if (only !== undefined && !targets.length && !skipped.length) {
	console.error(`${file}: no instance ${only} with downloads`);
	process.exit(1);
}

// Once each, whatever number of downloads name it
const hashes = new Map();
const edits = [];
let failed = 0;
for (const target of targets) {
	try {
		if (!hashes.has(target.url)) {
			console.log(`Fetching ${target.url}`);
			hashes.set(target.url, hashUrl(target.url));
		}
		const { hash, size: bytes } = await hashes.get(target.url);
		const edit = checksumEdit(text, target.node, hash);
		if (edit) edits.push(edit);
		const what = !edit
			? "unchanged"
			: target.current
				? `changed from ${target.current} to`
				: "added";
		say(
			target,
			`${what} sha256:${hash} (${size(bytes)})${target.note ? `, ${target.note}` : ""}`,
		);
	} catch (error) {
		failed++;
		const cause = error.cause?.message;
		console.error(
			`${file}:${target.line}: ${target.path}: failed: ${error.message}${cause ? ` (${cause})` : ""}`,
		);
	}
}

if (edits.length && !dryRun) {
	if (fs.readFileSync(file, "utf8") !== text) {
		console.error(`${file} changed meanwhile: nothing written, run it again`);
		process.exit(1);
	}
	fs.writeFileSync(file, applyEdits(text, edits));
}
console.log(
	`${edits.length} of ${targets.length} checksums ${dryRun ? "would change" : "written"}${failed ? `, ${failed} failed` : ""}`,
);
if (failed) process.exitCode = 1;
