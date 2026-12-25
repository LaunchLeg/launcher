import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { applyEdits, checksumEdit, findDownloads, hashUrl } from "./fill.ts";

const HASH = "b".repeat(64);
const OLD = "a".repeat(64);
const task = (more: object = {}) => ({
	type: "download",
	source: "https",
	url: "https://example.com/a",
	...more,
});
const registry = {
	apps: [
		{
			id: "a",
			mods: [
				{ id: "fresh", when: "launch", tasks: [task()] },
				{ id: "mod", versions: [{ id: "1", tasks: [task()] }] },
			],
			instances: [
				{
					version: "1.0",
					tasks: [
						task(),
						task({ checksum: OLD, extract: true }),
						task({ checksum: { x: OLD } }),
						task({ checksum: "https://example.com/sums" }),
						{ type: "download", source: "steam" },
						{ type: "choice", options: [{ tasks: [task({ parts: [] })] }] },
					],
				},
				{ version: "2.0", tasks: [task()] },
			],
		},
		{ id: "b", instances: [{ version: "2.0", tasks: [task()] }] },
	],
	tools: [{ tasks: [task()] }],
};
const text = JSON.stringify(registry, null, "\t");
const paths = (only?: string) =>
	findDownloads(text, only).targets.map((target) => target.path);

describe("findDownloads", () => {
	it("finds the HTTPS downloads everywhere, and says why it leaves others", () => {
		expect(paths()).toEqual([
			"apps[0].mods[1].versions[0].tasks[0]",
			"apps[0].instances[0].tasks[0]",
			"apps[0].instances[0].tasks[1]",
			"apps[0].instances[0].tasks[5].options[0].tasks[0]",
			"apps[0].instances[1].tasks[0]",
			"apps[1].instances[0].tasks[0]",
			"tools[0].tasks[0]",
		]);
		expect(findDownloads(text).skipped.map((item) => item.reason)).toEqual([
			expect.stringMatching(/before every launch/),
			expect.stringMatching(/map/),
			expect.stringMatching(/address/),
			expect.stringMatching(/^steam/),
		]);
	});

	it("keeps to one instance", () => {
		expect(paths("2.0")).toEqual([
			"apps[0].instances[1].tasks[0]",
			"apps[1].instances[0].tasks[0]",
		]);
		expect(paths("b/2.0")).toEqual(["apps[1].instances[0].tasks[0]"]);
		expect(paths("3.0")).toEqual([]);
	});
});

const fill = (source: string) => {
	const edits = findDownloads(source).targets.flatMap(
		(target) => checksumEdit(source, target.node, HASH) ?? [],
	);
	return applyEdits(source, edits);
};
const wrap = (tasks: string) =>
	`{\n\t"apps": [{ "instances": [{ "tasks": ${tasks} }] }]\n}\n`;

describe("checksumEdit", () => {
	it("adds a line where the download has lines, and only that", () => {
		const lines = `[\r\n\t{\r\n\t\t"type": "download",\r\n\t\t"source": "https",\r\n\t\t"url": "https://e.com/a"\r\n\t}\r\n]`;
		expect(fill(wrap(lines))).toBe(
			wrap(lines).replace(
				'e.com/a"',
				`e.com/a",\r\n\t\t"checksum": "sha256:${HASH}"`,
			),
		);
	});

	it("stays on the line of a download on one", () => {
		const line = `[{ "type": "download", "source": "https", "url": "https://e.com/a" }]`;
		expect(fill(wrap(line))).toBe(
			wrap(line).replace('e.com/a"', `e.com/a", "checksum": "sha256:${HASH}"`),
		);
	});

	it("replaces another hash in its place, and keeps the right one", () => {
		const old = `[{ "type": "download", "checksum": "${OLD}", "source": "https", "url": "https://e.com/a" }]`;
		const done = fill(wrap(old));
		expect(done).toBe(wrap(old).replace(OLD, `sha256:${HASH}`));
		expect(fill(done)).toBe(done);
		const bare = wrap(old).replace(OLD, HASH.toUpperCase());
		expect(fill(bare)).toBe(bare);
	});
});

const request = (answers: Record<string, () => Response>) =>
	vi.fn(async (url: string) => answers[url]()) as unknown as typeof fetch;

describe("hashUrl", () => {
	it("hashes the file and follows https redirects", async () => {
		const get = request({
			"https://e.com/a": () =>
				new Response(null, { status: 302, headers: { location: "/b" } }),
			"https://e.com/b": () => new Response("content"),
		});
		expect(await hashUrl("https://e.com/a", get)).toEqual({
			hash: createHash("sha256").update("content").digest("hex"),
			size: 7,
		});
	});

	it("refuses other addresses, also ones it is sent on to", async () => {
		const get = request({
			"https://e.com/a": () =>
				new Response(null, {
					status: 301,
					headers: { location: "http://e.com/a" },
				}),
		});
		await expect(hashUrl("http://e.com/a", get)).rejects.toThrow(/https/);
		expect(get).not.toHaveBeenCalled();
		await expect(hashUrl("https://e.com/a", get)).rejects.toThrow(/https/);
	});

	it("fails on errors, web pages and cut off files", async () => {
		const answer = (body: string, init: ResponseInit) =>
			hashUrl(
				"https://e.com/a.zip",
				request({ "https://e.com/a.zip": () => new Response(body, init) }),
			);
		await expect(answer("", { status: 404 })).rejects.toThrow(/404/);
		await expect(
			answer("<html>", { headers: { "content-type": "text/html" } }),
		).rejects.toThrow(/web page/);
		await expect(
			answer("half", { headers: { "content-length": "8" } }),
		).rejects.toThrow(/4 of 8/);
	});
});
