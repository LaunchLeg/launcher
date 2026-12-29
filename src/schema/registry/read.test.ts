import { describe, expect, it } from "vitest";
import { readRegistry, withKeptEntries } from "../registry.ts";

const app = (id: string, more: object = {}) => ({
	id,
	name: id.toUpperCase(),
	assets: { logo: "/l", card: "/c", background: "/b" },
	launch: { executable: "a.exe" },
	instances: [{ version: "1", tasks: [] }],
	...more,
});
const body = (apps: unknown[], more: object = {}) => ({
	id: "r",
	name: "R",
	description: "",
	apps,
	...more,
});
const read = (value: unknown) => {
	const { registry, error } = readRegistry(value);
	if (!registry) throw new Error(error);
	return registry;
};

describe("a registry with a mistake", () => {
	it("in one game keeps the others and says which one is out", () => {
		const registry = read(body([app("a"), app("b", { instances: 1 })]));
		expect(registry.apps.map(({ id }) => id)).toEqual(["a"]);
		expect(registry.skipped).toEqual([
			{
				index: 1,
				id: "b",
				name: "B",
				detail: expect.stringContaining("instances: "),
			},
		]);
	});

	it("in a tool keeps the games", () => {
		const registry = read(body([app("a")], { tools: [{ id: "t" }] }));
		expect(registry.apps).toHaveLength(1);
		expect(registry.skipped).toMatchObject([{ tool: true, id: "t" }]);
	});

	it("in an id or a version that would lead out of its folder", () => {
		const version = (version: string) => ({
			instances: [{ version, tasks: [] }],
		});
		const bad = ["..\\..\\x", "../x", "a/b", "..", ". ", "", "C:x", "a\n"];
		for (const id of bad) {
			const text = JSON.stringify(id);
			const registry = read(
				body([app("a"), app(id), app("b", version(id))], {
					tools: [{ ...app(id), launch: undefined }],
				}),
			);
			expect(
				registry.apps.map((entry) => entry.id),
				text,
			).toEqual(["a"]);
			expect(registry.skipped, text).toHaveLength(3);
		}
		for (const id of ["example.game", "1.0..2", "v1 (beta)", "1:2", ".x"])
			expect(read(body([app(id, version(id))])).apps, id).toHaveLength(1);
	});

	it("outside its games, or in all of them, is refused", () => {
		expect(readRegistry(body([app("a")], { name: 1 })).error).toMatch(/^name:/);
		expect(readRegistry(body([{ id: "a" }])).error).toMatch(/^apps\.0\./);
		expect(readRegistry("text").error).toBeTruthy();
	});

	it("shows a game as it was read before, in its place", () => {
		const before = read(body([app("a"), app("b"), app("c")]));
		const next = withKeptEntries(
			read(body([app("a"), app("b", { launch: 1 }), app("c")])),
			before,
		);
		expect(next.apps.map(({ id }) => id)).toEqual(["a", "b", "c"]);
		expect(next.skipped).toMatchObject([{ id: "b", kept: true }]);
		// Saved and read again, it stays that way
		const saved = read(JSON.parse(JSON.stringify(next)));
		expect(withKeptEntries(saved, saved)).toEqual(saved);
	});
});
