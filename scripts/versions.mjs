#!/usr/bin/env node
/**
 * Fails when the launcher's version differs between the three places that
 * keep it: package.json, src-tauri/Cargo.toml (Sentry's release name reads
 * it) and src-tauri/tauri.conf.json (installers and the update channel).
 *
 *   yarn versions-check
 */
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

const cargo = /^\[package\][^[]*?^version\s*=\s*"([^"]+)"/m.exec(
	read("src-tauri/Cargo.toml"),
)?.[1];
const versions = {
	"package.json": JSON.parse(read("package.json")).version,
	"src-tauri/Cargo.toml": cargo,
	"src-tauri/tauri.conf.json": JSON.parse(read("src-tauri/tauri.conf.json"))
		.version,
};

const distinct = new Set(Object.values(versions));
if (distinct.size !== 1 || distinct.has(undefined)) {
	console.error("The version differs between files:");
	for (const [file, version] of Object.entries(versions))
		console.error(`  ${file}: ${version ?? "(not found)"}`);
	process.exit(1);
}
console.log(`Version ${[...distinct][0]} everywhere`);
