#!/usr/bin/env node
/**
 * Checks registries the way the launcher reads them, and warns about what it
 * takes but is likely a mistake (src/schema/registry/report/validate.ts).
 *
 *   yarn registry-validate <files or https:// addresses...>
 *   yarn registry-validate --builtin    the registries in public/
 *
 * Exits with 1 when the launcher would refuse one of them, or its games would
 * not work as written. Warnings never fail it.
 */
import fs from "node:fs";
import path from "node:path";
import { validateRegistry } from "../src/schema/registry/report/validate.ts";

const args = process.argv.slice(2);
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
		"Usage: yarn registry-validate <files or https:// addresses...> | --builtin",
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

const count = (number, word) => `${number} ${word}${number === 1 ? "" : "s"}`;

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
}
