import { describe, expect, it } from "vitest";
import {
	child,
	formatPath,
	type JsonNode,
	lineFinder,
	nodeAt,
	parseJson,
	walk,
} from "./json.ts";

const read = (node: JsonNode): unknown => {
	if (node.type === "object")
		return Object.fromEntries(node.entries.map((e) => [e.key, read(e.value)]));
	return node.type === "array" ? node.items.map(read) : node.value;
};

describe("parseJson", () => {
	it("reads what JSON.parse does", () => {
		for (const text of [
			' { "a" : [ 1 , -2.5e3, true, null ] , "b\\"\\\\" : { } , "c": [] } ',
			'{"a":"x\\"y\\\\","":[[],[{}]]}',
			"3",
			'"é\\u0041"',
		])
			expect(read(parseJson(text))).toEqual(JSON.parse(text));
	});

	it("gives each value's place in the text", () => {
		const text = '{\n\t"a": [1, "two"]\n}';
		const node = nodeAt(parseJson(text), ["a", 1]);
		expect(text.slice(node.start, node.end)).toBe('"two"');
		expect(lineFinder(text)(node.start)).toBe(2);
	});

	it("throws on what is not JSON", () => {
		expect(() => parseJson('{"a": 1,}')).toThrow();
		expect(() => parseJson("")).toThrow();
	});
});

it("takes the last of repeated keys, like JSON.parse", () => {
	expect(child(parseJson('{"a":1,"a":2}'), "a")).toMatchObject({ value: 2 });
});

it("walks every value with its path", () => {
	expect(
		[...walk(parseJson('{"a":[{"b":1}]}'))].map(({ path }) => formatPath(path)),
	).toEqual(["(the whole file)", "a", "a[0]", "a[0].b"]);
	expect(formatPath(["checksum", "bin/a.dll"])).toBe('checksum["bin/a.dll"]');
});

it("names the line of every place", () => {
	const lineAt = lineFinder("\na\r\n\nb");
	expect([0, 1, 2, 3, 4, 5, 6].map(lineAt)).toEqual([1, 2, 2, 2, 3, 4, 4]);
	expect(lineFinder("")(0)).toBe(1);
});
