/**
 * JSON with the place of every value in the text, for messages that name a
 * line and edits that leave the rest of a registry file as it is. Reads only
 * valid JSON: `parseJson` checks the text with JSON.parse first.
 */

interface JsonEntry {
	key: string;
	/** Where the key's opening quote is */
	start: number;
	value: JsonNode;
}

/** A value and where it is: from `start` up to `end`, which is not part of it. */
type JsonNode = { start: number; end: number } & (
	| { type: "object"; entries: JsonEntry[] }
	| { type: "array"; items: JsonNode[] }
	| { type: "value"; value: string | number | boolean | null }
);

type JsonPath = readonly (string | number)[];

const parseJson = (text: string): JsonNode => {
	// Throws on bad JSON, saying where: from here on the text is valid
	JSON.parse(text);
	let at = 0;
	const space = () => {
		while (" \t\r\n".includes(text[at] ?? "x")) at++;
	};
	const string = (): string => {
		const start = at++;
		while (text[at] !== '"') at += text[at] === "\\" ? 2 : 1;
		at++;
		return JSON.parse(text.slice(start, at));
	};
	const value = (): JsonNode => {
		space();
		const start = at;
		if (text[at] === "{") {
			const entries: JsonEntry[] = [];
			at++;
			for (space(); text[at] !== "}"; space()) {
				if (text[at] === ",") {
					at++;
					space();
				}
				const keyStart = at;
				const key = string();
				space();
				at++; // the colon
				entries.push({ key, start: keyStart, value: value() });
			}
			return { type: "object", start, end: ++at, entries };
		}
		if (text[at] === "[") {
			const items: JsonNode[] = [];
			at++;
			for (space(); text[at] !== "]"; space()) {
				if (text[at] === ",") at++;
				items.push(value());
			}
			return { type: "array", start, end: ++at, items };
		}
		if (text[at] === '"') {
			const read = string();
			return { type: "value", start, end: at, value: read };
		}
		while (at < text.length && !",]} \t\r\n".includes(text[at])) at++;
		return {
			type: "value",
			start,
			end: at,
			value: JSON.parse(text.slice(start, at)),
		};
	};
	return value();
};

/** An object's value under a key: the last one, as JSON.parse picks it. */
const child = (node: JsonNode | undefined, key: string | number) => {
	if (node?.type === "array")
		return typeof key === "number" ? node.items[key] : undefined;
	if (node?.type !== "object") return undefined;
	return node.entries.filter((entry) => entry.key === String(key)).at(-1)
		?.value;
};

/** An object's value under a key when it is a string. */
const stringAt = (
	node: JsonNode | undefined,
	key: string,
): string | undefined => {
	const found = child(node, key);
	return found?.type === "value" && typeof found.value === "string"
		? found.value
		: undefined;
};

/** Where a path leads, or the closest value above it that is there. */
const nodeAt = (root: JsonNode, path: JsonPath): JsonNode => {
	let node = root;
	for (const key of path) {
		const next = child(node, key);
		if (!next) break;
		node = next;
	}
	return node;
};

/** Every value in the tree with its path, parents first. */
function* walk(
	node: JsonNode,
	path: JsonPath = [],
): Generator<{ node: JsonNode; path: JsonPath }> {
	yield { node, path };
	if (node.type === "object")
		for (const entry of node.entries)
			yield* walk(entry.value, [...path, entry.key]);
	if (node.type === "array")
		for (const [index, item] of node.items.entries())
			yield* walk(item, [...path, index]);
}

/** apps[0].instances[1].tasks[2].url */
const formatPath = (path: JsonPath): string =>
	path
		.map((key, index) => {
			if (typeof key === "number") return `[${key}]`;
			if (!/^[\w$-]+$/.test(key)) return `[${JSON.stringify(key)}]`;
			return index ? `.${key}` : key;
		})
		.join("") || "(the whole file)";

/**
 * Gives the line of a place in the text, from 1. The lines are found once: a
 * large registry has thousands of places to name.
 */
const lineFinder = (text: string): ((offset: number) => number) => {
	const starts = [0];
	for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1))
		starts.push(at + 1);
	return (offset) => {
		let low = 0;
		let high = starts.length;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (starts[middle] <= offset) low = middle + 1;
			else high = middle;
		}
		return low;
	};
};

export type { JsonNode, JsonPath };
export { child, formatPath, lineFinder, nodeAt, parseJson, stringAt, walk };
