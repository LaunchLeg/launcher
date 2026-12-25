#!/usr/bin/env node
/**
 * The JSON Schema of registry files, public/registry.schema.json, made from
 * the registry format in src/schema/registry.ts (its .meta() descriptions,
 * examples and patterns). Editors check a registry against it when the file
 * names it:
 *
 *   { "$schema": "../registry.schema.json", "id": "...", ... }
 *
 *   yarn registry-schema          writes it
 *   yarn registry-schema --check  fails when it is out of date, or when a
 *                                 registry in public/ doesn't match the format
 *                                 or breaks a rule in registry/checks.ts
 *
 * Edit src/schema/registry.ts, not the JSON file.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";

const root = path.resolve(import.meta.dirname, "..");
const OUT = path.join(root, "public", "registry.schema.json");
const SOURCE = "src/schema/registry.ts";

const { registrySchema } = await import(
	pathToFileURL(path.join(root, SOURCE)).href
);
const { registryProblems, registryWarnings } = await import(
	pathToFileURL(path.join(root, "src/schema/registry/checks.ts")).href
);

// Values that are data, not schemas: not walked
const DATA_KEYS = new Set(["examples", "default", "const", "enum"]);

/**
 * Leaves out what the launcher sets itself (`internal` in .meta()), and
 * closes every object, so editors flag misspelt keys. The launcher itself
 * ignores keys it doesn't know.
 */
const finish = (node) => {
	if (Array.isArray(node)) return node.forEach(finish);
	if (!node || typeof node !== "object") return;
	if (node.properties) {
		for (const [key, value] of Object.entries(node.properties)) {
			if (!value?.internal) continue;
			delete node.properties[key];
			node.required = node.required?.filter((name) => name !== key);
			if (node.required?.length === 0) delete node.required;
		}
		node.additionalProperties ??= false;
	}
	// Choices the launcher keeps to itself (patch types of later versions); a
	// choice left alone is merged into its parent
	for (const key of ["anyOf", "oneOf"]) {
		if (!Array.isArray(node[key])) continue;
		node[key] = node[key].filter((member) => !member?.internal);
		const [only, ...rest] = node[key];
		if (
			only &&
			!rest.length &&
			Object.keys(only).every((name) => name === key || !(name in node))
		) {
			delete node[key];
			Object.assign(node, only);
		}
	}
	for (const [key, value] of Object.entries(node))
		if (!DATA_KEYS.has(key)) finish(value);
};

const generate = () => {
	const generated = z.toJSONSchema(registrySchema, {
		target: "draft-2020-12",
		// What a registry file holds, before the parser's transforms
		io: "input",
		// The launcher-set dates; left out by finish
		unrepresentable: "any",
	});
	finish(generated);
	const { $schema, title, description, $defs, properties, ...rest } = generated;
	return {
		$schema,
		$comment: `Made from ${SOURCE} by \`yarn registry-schema\`: edit that, not this file`,
		title,
		description,
		...rest,
		properties: {
			$schema: {
				type: "string",
				description:
					"This file's JSON Schema, for editors: registry.schema.json from the launcher",
				examples: ["../registry.schema.json"],
			},
			...properties,
		},
		$defs,
	};
};

const schema = generate();

if (!process.argv.includes("--check")) {
	fs.writeFileSync(OUT, `${JSON.stringify(schema, null, "\t")}\n`);
	console.log(`Wrote ${path.relative(root, OUT)}`);
	process.exit(0);
}

let failed = false;
const fail = (message) => {
	console.error(message);
	failed = true;
};

// Formatting aside, the file must be what the format makes now
const written = fs.existsSync(OUT)
	? JSON.parse(fs.readFileSync(OUT, "utf8"))
	: undefined;
if (JSON.stringify(written) !== JSON.stringify(schema))
	fail(`${path.relative(root, OUT)} is out of date: run yarn registry-schema`);

// Every registry the launcher ships (public/<brand>/registry.json and the
// like) and every example (docs/examples) must parse, and the files it names
// in public/ must be there
const publicDir = path.join(root, "public");
// The example registries of the docs, too
const examplesDir = path.join(root, "docs", "examples");
const jsonIn = (dir) =>
	fs.existsSync(dir)
		? fs
				.readdirSync(dir, { recursive: true })
				.map((file) => path.join(dir, String(file)))
				.filter((file) => file.endsWith(".json") && file !== OUT)
		: [];
const registryFiles = [...jsonIn(publicDir), ...jsonIn(examplesDir)];
for (const file of registryFiles) {
	const name = path.relative(root, file).replace(/\\/g, "/");
	const data = JSON.parse(fs.readFileSync(file, "utf8"));
	if (!data.$schema?.endsWith("registry.schema.json")) continue;
	const result = registrySchema.safeParse(data);
	if (!result.success) {
		fail(`${name}:\n${z.prettifyError(result.error)}`);
		continue;
	}
	for (const problem of registryProblems(result.data))
		fail(`${name}: ${problem}`);
	for (const warning of registryWarnings(result.data))
		console.warn(`${name}: warning: ${warning}`);
	for (const app of result.data.apps) {
		const owned = [
			[app.id, app.assets],
			[app.id, app.screenshots ?? []],
			...app.instances.map((instance) => [
				`${app.id} ${instance.version}`,
				instance.assets ?? {},
			]),
		];
		for (const [owner, assets] of owned)
			for (const asset of Object.values(assets))
				if (
					asset?.startsWith("/") &&
					!fs.existsSync(path.join(publicDir, asset.slice(1)))
				)
					fail(`${name}: ${owner} names ${asset}, which isn't in public/`);
	}
}

if (failed) process.exit(1);
console.log("Registry schema and registries are up to date");
