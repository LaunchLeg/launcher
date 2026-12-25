#!/usr/bin/env node
/**
 * SHA-256 checksums for a registry's HTTPS downloads (`checksum` in
 * src/schema/registry.ts).
 *
 *   yarn checksums <file>
 *     Prints the file's hash: the value for a download's `checksum`.
 *
 *   yarn checksums <files or folders...> [--base <dir>] [--prefix <path>]
 *                  [--out <file>] [--sha256sum]
 *     A map of every file to its hash, as JSON (or sha256sum lines with
 *     --sha256sum), for an inline `checksum` or a file to serve at a
 *     checksum URL. Keys are paths from the instance folder:
 *       --base    what keys are relative to; the folder itself when a
 *                 single folder is given, otherwise the current directory
 *       --prefix  put in front of every key: the download's `path` inside
 *                 the instance (the folder an archive extracts into)
 *       --out     write to this file instead of printing
 *
 * For an `extract` download, unpack the archive and give the folder (the
 * one inside it with `stripRoot`), with --prefix set to the download's
 * `path`. One map can cover all downloads of an instance: each picks the
 * entries that are its own.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";

const usage = () => {
	console.error(
		"Usage: yarn checksums <files or folders...> [--base <dir>] [--prefix <path>] [--out <file>] [--sha256sum]",
	);
	process.exit(1);
};

const options = {
	base: undefined,
	prefix: "",
	out: undefined,
	sha256sum: false,
};
const inputs = [];
const args = process.argv.slice(2);
for (let index = 0; index < args.length; index++) {
	const arg = args[index];
	const value = () => args[++index] ?? usage();
	if (arg === "--base") options.base = value();
	else if (arg === "--prefix") options.prefix = value();
	else if (arg === "--out") options.out = value();
	else if (arg === "--sha256sum") options.sha256sum = true;
	else if (arg === "--help" || arg === "-h") usage();
	else if (arg.startsWith("--")) usage();
	else inputs.push(arg);
}
if (!inputs.length) usage();

const hashFile = (path) =>
	new Promise((done, fail) => {
		const hash = createHash("sha256");
		createReadStream(path)
			.on("data", (chunk) => hash.update(chunk))
			.on("error", fail)
			.on("end", () => done(hash.digest("hex")));
	});

const filesIn = async (path) => {
	if (!(await stat(path)).isDirectory()) return [path];
	const entries = await readdir(path, { withFileTypes: true });
	const nested = await Promise.all(
		entries.map((entry) => filesIn(join(path, entry.name))),
	);
	return nested.flat();
};

const stats = await Promise.all(inputs.map((input) => stat(input)));

// One file and nothing asked of the output: just its hash
if (
	inputs.length === 1 &&
	!stats[0].isDirectory() &&
	!options.out &&
	!options.sha256sum &&
	!options.prefix &&
	!options.base
) {
	console.log(await hashFile(inputs[0]));
	process.exit(0);
}

const base = resolve(
	options.base ??
		(inputs.length === 1 && stats[0].isDirectory() ? inputs[0] : "."),
);
const prefix = options.prefix.replace(/\\/g, "/").replace(/^\.?\/+|\/+$/g, "");

const files = (await Promise.all(inputs.map(filesIn))).flat();
const map = {};
for (const file of files) {
	const path = relative(base, resolve(file)).split(sep).join("/");
	if (!path || path.startsWith("../") || path === "..") {
		console.error(`${file} is outside of ${base}; pass --base`);
		process.exit(1);
	}
	map[prefix ? `${prefix}/${path}` : path] = await hashFile(file);
}
const sorted = Object.fromEntries(
	Object.entries(map).sort(([a], [b]) => a.localeCompare(b)),
);

const output = options.sha256sum
	? `${Object.entries(sorted)
			.map(([path, hash]) => `${hash}  ${path}`)
			.join("\n")}\n`
	: `${JSON.stringify(sorted, null, "\t")}\n`;

if (options.out) {
	await writeFile(options.out, output);
	console.error(
		`Wrote ${Object.keys(sorted).length} checksums to ${options.out}`,
	);
} else process.stdout.write(output);
