#!/usr/bin/env node
/**
 * Checks registries the way the launcher reads them, and warns about what it
 * takes but is likely a mistake (src/schema/registry/report/validate.ts).
 *
 *   yarn registry-validate <files or https:// addresses...>
 *   yarn registry-validate --builtin    the registries in public/
 *     --links    also asks every address in them whether it still answers
 *                (scripts/registry/links.ts)
 *
 * Exits with 1 when the launcher would refuse one of them, or its games would
 * not work as written, or when --links finds an address that is gone.
 * Warnings never fail it.
 */
import fs from "node:fs";
import path from "node:path";
import { validateRegistry } from "../src/schema/registry/report/validate.ts";
import { checkLinks, findLinks } from "./registry/links.ts";

const args = process.argv.slice(2).filter((arg) => arg !== "--links");
const links = process.argv.includes("--links");
const publicDir = path.resolve(import.meta.dirname, "..", "public");
const builtin = () =>
	fs
		.readdirSync(publicDir)
		.map((brand) => path.join(publicDir, brand, "registry.json"))
		.filter((file) => fs.existsSync(file))
		.map((file) => path.relative(process.cwd(), file));
const sources = args.flatMap((arg) => (arg === "--builtin" ? builtin() : arg));

if (!sources.length || sources.some((source) => source.startsWith("-"))) {
	console.error(
		"Usage: yarn registry-validate (<files or https:// addresses...> | --builtin) [--links]",
	);
	process.exit(1);
}

const read = async (source) => {
	if (/^http:/i.test(source)) throw new Error("use its https:// address");
	if (!/^https:/i.test(source)) return fs.readFileSync(source, "utf8");
	const response = await fetch(source, { signal: AbortSignal.timeout(30_000) });
	if (!response.ok) throw new Error(`the server answered ${response.status}`);
	return response.text();
};

/** Prints the addresses that are gone, and those that only might be. */
const printLinks = async (source, text) => {
	let found;
	try {
		found = findLinks(text);
	} catch {
		// Not JSON: said already
		return;
	}
	console.log(`${source}: asking ${count(found.length, "address", "es")}...`);
	const answers = await checkLinks(
		found.map(({ url, file }) => ({ url, file })),
	);
	const gone = [];
	const unsure = [];
	for (const link of found) {
		const answer = answers.get(link.url);
		if (answer?.state === "gone") gone.push({ ...link, ...answer });
		else if (answer?.state === "unsure") unsure.push({ ...link, ...answer });
	}
	const print = (kind, list) => {
		for (const { line, path: where, url, reason } of list)
			console.log(`${source}:${line}: ${kind}: ${where}: ${url}: ${reason}`);
	};
	print("dead link", gone);
	print("can't tell", unsure);
	console.log(
		`${source}: ${count(gone.length, "dead link")}, ${unsure.length} that can't be told`,
	);
	if (gone.length) process.exitCode = 1;
};

const count = (number, word, plural = "s") =>
	`${number} ${word}${number === 1 ? "" : plural}`;

for (const source of sources) {
	let text;
	try {
		text = await read(source);
	} catch (error) {
		const cause = error.cause?.message;
		console.error(`${source}: ${error.message}${cause ? ` (${cause})` : ""}`);
		process.exitCode = 1;
		continue;
	}
	const { errors, warnings } = validateRegistry(text);
	const print = (kind, findings) => {
		for (const { line, path: where, message } of findings)
			console.log(
				`${source}:${line}: ${kind}: ${where ? `${where}: ` : ""}${message}`,
			);
	};
	print("error", errors);
	print("warning", warnings);
	console.log(
		`${source}: ${errors.length ? "not valid" : "valid"}, ${count(errors.length, "error")}, ${count(warnings.length, "warning")}`,
	);
	if (errors.length) process.exitCode = 1;
	if (links) await printLinks(source, text);
}
