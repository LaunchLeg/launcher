import { describe, expect, it } from "vitest";
import { validateRegistry } from "./validate.ts";

const HASH = `sha256:${"a".repeat(64)}`;
const file = (name: string, more: object = {}) => ({
	type: "download",
	source: "https",
	url: `https://example.com/${name}`,
	checksum: HASH,
	...more,
});
const registry = (tasks: unknown[], app: object = {}) => ({
	$schema: "../registry.schema.json",
	id: "r",
	name: "R",
	description: "",
	apps: [
		{
			id: "r.game",
			name: "Game",
			assets: { logo: "/l", background: "/b", card: "/c" },
			launch: { executable: { Windows: "game.exe" }, args: ["-a", "-a"] },
			instances: [{ version: "1.0", tasks }],
			...app,
		},
	],
});
const check = (value: unknown) => {
	const { errors, warnings } = validateRegistry(
		typeof value === "string" ? value : JSON.stringify(value, null, "\t"),
	);
	const show = (found: typeof errors) =>
		found.map(({ path, message }) => `${path}: ${message}`);
	return { errors: show(errors), warnings: show(warnings) };
};

describe("validateRegistry", () => {
	it("finds nothing in a good registry", () => {
		expect(check(registry([file("a.zip", { extract: true })]))).toEqual({
			errors: [],
			warnings: [],
		});
	});

	it("reports what is not JSON", () => {
		expect(check("{ nope").errors[0]).toMatch(/not JSON/);
	});

	it("names the place of a wrong field", () => {
		const text = JSON.stringify({ ...registry([]), name: 3 }, null, "\t");
		expect(validateRegistry(text).errors).toEqual([
			{ line: 4, path: "name", message: expect.stringMatching(/string/) },
		]);
	});

	it("reports a task that fits none as the one it was meant to be", () => {
		const { errors } = check(
			registry([
				file("a", { url: "http://example.com/a" }),
				file("b", { path: "../b" }),
				{ type: "choice", id: "c", name: "C", options: [] },
			]),
		);
		expect(errors.map((error) => error.split(": ")[0])).toEqual([
			"apps[0].instances[0].tasks[0].url",
			"apps[0].instances[0].tasks[1].path",
			"apps[0].instances[0].tasks[2].options",
		]);
	});

	it("runs the rules the format can't express", () => {
		expect(
			check(registry([], { patches: undefined, mods: [] })).errors,
		).toEqual([]);
		const twice = registry([]);
		twice.apps[0].instances.push(twice.apps[0].instances[0]);
		expect(check(twice).errors).toEqual([
			"apps[0]: r.game: defines instance 1.0 twice",
		]);
	});

	it("warns of unknown fields and tasks", () => {
		const { errors, warnings } = check(
			registry([file("a", { cheksum: "x" }), { type: "teleport", to: "x" }]),
		);
		expect(errors).toEqual([]);
		expect(warnings).toEqual([
			"apps[0].instances[0].tasks[0].cheksum: unknown field, which the launcher ignores",
			expect.stringMatching(/tasks\[1\]: unknown task type "teleport"/),
		]);
	});

	it("warns of missing and malformed checksums", () => {
		const { warnings } = check(
			registry([
				file("a", { checksum: undefined }),
				file("b", { checksum: "abc" }),
				file("c", { checksum: { "bin/x": "abc", "bin/y": HASH } }),
				file("d", { checksum: "https://example.com/sums" }),
				{ type: "download", source: "release", repo: "a/b", file: "c" },
				{
					type: "download",
					source: "torrent",
					url: "magnet:?xt=urn:btih:a",
					size: 1,
				},
			]),
		);
		expect(warnings.map((warning) => warning.split(": ")[0])).toEqual([
			"apps[0].instances[0].tasks[0]",
			"apps[0].instances[0].tasks[1].checksum",
			'apps[0].instances[0].tasks[2].checksum["bin/x"]',
			"apps[0].instances[0].tasks[4]",
		]);
	});

	it("warns of magnet links without a size", () => {
		const torrent = (url: string, extra: object = {}) => ({
			type: "download",
			source: "torrent",
			url,
			...extra,
		});
		const magnet = "magnet:?xt=urn:btih:a";
		const { warnings } = check(
			registry([
				torrent(magnet),
				torrent(`${magnet}&xl=5`, { files: ["a"] }),
				torrent(`${magnet}&xl=5`, { path: "b" }),
				torrent(magnet, { path: "c", size: 5 }),
				torrent("https://example.com/a.torrent"),
			]),
		);
		expect(warnings).toEqual([
			expect.stringMatching(/tasks\[0\]: magnet link without a size/),
			expect.stringMatching(/tasks\[1\]: magnet link without a size/),
		]);
	});

	it("asks no checksum of files downloaded fresh before every launch", () => {
		const mod = (when: string) => ({
			mods: [
				{
					id: "m",
					name: "M",
					when,
					tasks: [file("m.dll", { checksum: undefined })],
				},
			],
		});
		expect(check(registry([], mod("launch"))).warnings).toEqual([]);
		expect(check(registry([], mod("install"))).warnings).toHaveLength(1);
	});

	it("warns of plain http, but not of namesakes", () => {
		expect(
			check({ ...registry([]), description: "about http://example.com" })
				.warnings,
		).toEqual([]);
		expect(
			check(registry([], { links: { website: "http://example.com" } }))
				.warnings,
		).toEqual([
			expect.stringMatching(/^apps\[0\]\.links\.website: plain http/),
		]);
	});

	it("warns of files downloaded twice for one system", () => {
		const { warnings } = check(
			registry([
				file("a.dll", { os: "windows" }),
				file("a.dll", { os: "linux" }),
				file("other", { path: "A.dll", os: ["linux"] }),
				file("x.zip", { extract: true }),
				file("x.zip", { extract: true, path: "elsewhere" }),
			]),
		);
		expect(warnings).toEqual([
			"apps[0].instances[0].tasks[2]: downloads to the same file (A.dll) as [1] of the same list",
		]);
	});

	it("warns of repeated keys and list entries", () => {
		expect(
			check(registry([], { keep: ["a.cfg", "b.cfg", "a.cfg"] })).warnings,
		).toEqual(["apps[0].keep[2]: lists a.cfg twice"]);
		const text = JSON.stringify(registry([])).replace(
			'"name":"R"',
			'"name":"Q","name":"R"',
		);
		expect(check(text).warnings).toEqual([
			"name: set twice in one object: only the last one counts",
		]);
	});
});
