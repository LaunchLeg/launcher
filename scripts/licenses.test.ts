import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	licensesFile,
	npmPackages,
	shippedCrates,
	standardText,
} from "./licenses.mjs";

const root = path.resolve(import.meta.dirname, "..");

const pkg = (name: string, ...texts: string[]) => ({
	name,
	version: "1.0.0",
	license: "MIT",
	url: `https://example.com/${name}`,
	texts,
});

describe("licensesFile", () => {
	it("lists every package, and a text they share once", () => {
		const file = licensesFile([
			pkg("b", "Same\ntext"),
			pkg("a", "Same text\r\n"),
			pkg("c", "Another"),
		]);
		expect(file).toContain("a 1.0.0 (MIT)\n  https://example.com/a\nb 1.0.0");
		expect(file.match(/Same/g)).toHaveLength(1);
		expect(file).toMatch(/=\na 1\.0\.0, b 1\.0\.0\n=+\n\nSame text\n/);
		expect(file).toMatch(/=\nc 1\.0\.0\n=+\n\nAnother\n$/);
	});
});

describe("standardText", () => {
	it("names the authors, without their addresses", () => {
		const text = standardText(
			{ ...pkg("a"), authors: ["Ann <ann@example.com>", "Bob"] },
			root,
		);
		expect(text).toContain("Copyright (c) Ann, Bob\n");
	});

	it("finds a licence the package lets us choose", () => {
		const text = standardText({ ...pkg("a"), license: "ISC OR Zlib" }, root);
		expect(text).toContain("zlib License");
	});

	it("fails on a licence it has no text for", () => {
		expect(() =>
			standardText({ ...pkg("a"), license: "Unknown-1.0" }, root),
		).toThrow("a 1.0.0 (Unknown-1.0)");
	});
});

describe("shippedCrates", () => {
	it("leaves out macros, and what only builds or tests need", () => {
		const crate = (id: string, kind = "lib") => ({
			id,
			targets: [{ kind: [kind] }],
		});
		const dep = (id: string, kind: string | null = null) => ({
			pkg: id,
			dep_kinds: [{ kind }],
		});
		const node = (id: string, ...deps: ReturnType<typeof dep>[]) => ({
			id,
			deps,
		});
		const crates = shippedCrates({
			packages: [
				crate("app"),
				crate("lib"),
				crate("deep"),
				crate("macro", "proc-macro"),
				crate("macro-lib"),
				crate("build"),
				crate("dev"),
			],
			resolve: {
				root: "app",
				nodes: [
					node(
						"app",
						dep("lib"),
						dep("macro"),
						dep("build", "build"),
						dep("dev", "dev"),
					),
					node("lib", dep("deep")),
					node("deep"),
					node("macro", dep("macro-lib")),
					node("macro-lib"),
					node("build"),
					node("dev"),
				],
			},
		});
		expect(crates.map(({ id }) => id)).toEqual(["lib", "deep"]);
	});
});

describe("npmPackages", () => {
	it("has a text for everything the page is built from", () => {
		const packages = npmPackages(root);
		const names = packages.map(({ name }) => name);
		expect(names).toEqual(
			expect.arrayContaining(["react", "scheduler", "tailwindcss"]),
		);
		expect(names).not.toContain("vitest");
		for (const { name, texts } of packages)
			expect(texts.length, name).toBeGreaterThan(0);
	});
});
