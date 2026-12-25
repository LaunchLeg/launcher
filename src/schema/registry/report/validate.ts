import type { z } from "zod";
import {
	isDownloadTask,
	isKnownTask,
	registryProblems,
	registrySchema,
	registryWarnings,
} from "../../registry.ts";
import { refreshedAtLaunch } from "./downloads.ts";
import {
	child,
	formatPath,
	type JsonNode,
	type JsonPath,
	lineFinder,
	nodeAt,
	parseJson,
	stringAt,
	walk,
} from "./json.ts";

/*
 * What is wrong with a registry file, for its author: what the launcher
 * refuses (errors) and what it takes but that is likely a mistake
 * (warnings). Used by scripts/registry-validate.mjs and the author mode in the
 * settings (components/providers/author.tsx).
 */

interface Finding {
	/** 1-based */
	line: number;
	path: string;
	message: string;
}

interface Report {
	errors: Finding[];
	warnings: Finding[];
}

interface Problem {
	path: JsonPath;
	message: string;
}

type Issue = z.core.$ZodIssue;

// The fields that say which of a union's formats a value is meant to be
const KINDS = new Set(["type", "source", "kind"]);

/** How unlikely a union's format is to be the one a value was meant to be. */
const mismatch = (issues: Issue[]): number =>
	issues.some(
		(issue) =>
			!issue.path.length ||
			(issue.path.length === 1 && KINDS.has(String(issue.path[0]))),
	)
		? 1
		: 0;

/**
 * The issues worth showing: a value that fits none of a union's formats is
 * reported as the one it comes closest to, with that one's issues, not as
 * "Invalid input".
 */
const flatten = (issue: Issue, base: JsonPath = []): Problem[] => {
	const path = [...base, ...(issue.path as (string | number)[])];
	if (issue.code === "invalid_union" && issue.errors.length) {
		const closest = [...issue.errors].sort(
			(a, b) => mismatch(a) - mismatch(b) || a.length - b.length,
		)[0];
		if (!mismatch(closest))
			return closest.flatMap((inner) => flatten(inner, path));
		// Of plain choices, like a string or a list: what each one takes
		const messages = issue.errors
			.flat()
			.filter((inner) => !inner.path.length && inner.message !== issue.message)
			.map((inner) => inner.message);
		return [
			{ path, message: [...new Set(messages)].join(", or ") || issue.message },
		];
	}
	return [{ path, message: issue.message }];
};

const isHash = (value: string) => /^(sha256:)?[0-9a-f]{64}$/i.test(value);
const isObject = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

/**
 * The fields the format doesn't know: the parser leaves them out of what it
 * reads. Where it turned a value into another kind there is nothing to compare.
 */
const unknownFields = (
	raw: unknown,
	parsed: unknown,
	path: JsonPath = [],
): Problem[] => {
	if (Array.isArray(raw) && Array.isArray(parsed))
		return raw.length === parsed.length
			? raw.flatMap((item, index) =>
					unknownFields(item, parsed[index], [...path, index]),
				)
			: [];
	if (!isObject(raw) || !isObject(parsed)) return [];
	return Object.entries(raw).flatMap(([key, value]) => {
		if (key in parsed) return unknownFields(value, parsed[key], [...path, key]);
		// Names of systems are read in any case
		if (key.trim().toLowerCase() in parsed) return [];
		if (!path.length && key === "$schema") return [];
		return [
			{
				path: [...path, key],
				message: "unknown field, which the launcher ignores",
			},
		];
	});
};

// Lists where an entry twice does nothing more than once
const SETS = new Set(["files", "keep", "remove", "parts", "instances", "os"]);

/** The file a download without extract writes, when its name is known. */
const destination = (task: JsonNode): string | undefined => {
	const path = stringAt(task, "path")?.replaceAll("\\", "/");
	if (path && !path.endsWith("/")) return path.replace(/^\.\//, "");
	const url = stringAt(task, "url");
	if (stringAt(task, "source") !== "https" || !url) return undefined;
	const name = URL.canParse(url)
		? new URL(url).pathname.split("/").at(-1)
		: undefined;
	return name && `${path ?? ""}${name}`.replace(/^\.\//, "");
};

const osOf = (data: Record<string, unknown>): string[] | undefined =>
	data.os === undefined
		? undefined
		: [data.os].flat().map((os) => String(os).toLowerCase());

/** Downloads of one list of tasks that bring the same file. */
const repeatedDownloads = (
	text: string,
	node: JsonNode,
	path: JsonPath,
): Problem[] => {
	if (node.type !== "array") return [];
	const seen: { key: string; os: string[] | undefined; index: number }[] = [];
	return node.items.flatMap((task, index) => {
		if (stringAt(task, "type") !== "download") return [];
		const data = JSON.parse(text.slice(task.start, task.end));
		const file = data.extract ? undefined : destination(task);
		const { os: _os, checksum: _checksum, ...rest } = data;
		const key = file?.toLowerCase() ?? JSON.stringify(rest);
		const os = osOf(data);
		const first = seen.find(
			(other) =>
				other.key === key &&
				(!os || !other.os || os.some((name) => other.os?.includes(name))),
		);
		seen.push({ key, os, index });
		return first
			? [
					{
						path: [...path, index],
						message: `downloads ${file ? `to the same file (${file})` : "the same files"} as [${first.index}] of the same list`,
					},
				]
			: [];
	});
};

/** What a download's checksum is missing, or has wrong. */
const checksumWarnings = (
	root: JsonNode,
	node: JsonNode,
	path: JsonPath,
): Problem[] => {
	if (stringAt(node, "type") !== "download") return [];
	const source = stringAt(node, "source") ?? "";
	const checksum = child(node, "checksum");
	if (!checksum) {
		if (refreshedAtLaunch(root, path)) return [];
		// Steam and BitTorrent check what they download themselves
		const why: Record<string, string> = {
			https: "`yarn registry-fill` adds it",
			page: "file hosts show ads, and only a checksum tells their downloads from the file",
			release:
				"GitHub's own hash is used when it gives one, which a replaced file changes too",
			request: "nothing tells a wrong file from the right one",
		};
		return why[source]
			? [
					{
						path,
						message: `${source} download without a checksum: ${why[source]}`,
					},
				]
			: [];
	}
	const wrong = (at: JsonPath, value: unknown): Problem[] =>
		typeof value === "string" && isHash(value)
			? []
			: [
					{
						path: at,
						message: "not a SHA-256 hash (64 hex digits): it is ignored",
					},
				];
	const at = [...path, "checksum"];
	if (checksum.type === "object")
		return checksum.entries.flatMap((entry) =>
			wrong(
				[...at, entry.key],
				entry.value.type === "value" ? entry.value.value : undefined,
			),
		);
	if (checksum.type !== "value") return [];
	return /^https?:/i.test(String(checksum.value))
		? []
		: wrong(at, checksum.value);
};

/** A magnet link whose size the launcher can't show before installing. */
const sizeWarnings = (node: JsonNode, path: JsonPath): Problem[] => {
	const url = stringAt(node, "url")?.trim() ?? "";
	return stringAt(node, "source") === "torrent" &&
		/^magnet:/i.test(url) &&
		!child(node, "size") &&
		(child(node, "files") || !/[?&]xl=[1-9]\d*(&|$)/i.test(url))
		? [
				{
					path,
					message:
						"magnet link without a size: the install dialog can't tell how much it downloads",
				},
			]
		: [];
};

/** What the raw file shows, whether or not it matches the format. */
const fileWarnings = (text: string, root: JsonNode): Problem[] => {
	const found: Problem[] = [];
	for (const { node, path } of walk(root)) {
		const key = path.at(-1);
		if (node.type === "value") {
			if (typeof node.value === "string" && /^http:\/\//i.test(node.value))
				found.push({
					path,
					message: "plain http: anyone on the way can read or change it",
				});
			continue;
		}
		if (node.type === "object") {
			const keys = new Set<string>();
			for (const entry of node.entries) {
				if (keys.has(entry.key))
					found.push({
						path: [...path, entry.key],
						message: "set twice in one object: only the last one counts",
					});
				keys.add(entry.key);
			}
			found.push(...checksumWarnings(root, node, path));
			found.push(...sizeWarnings(node, path));
			continue;
		}
		if (key === "tasks") found.push(...repeatedDownloads(text, node, path));
		if (!SETS.has(String(key))) continue;
		const values = new Set<string>();
		for (const [index, item] of node.items.entries()) {
			if (item.type !== "value") continue;
			const value = String(item.value);
			if (values.has(value))
				found.push({ path: [...path, index], message: `lists ${value} twice` });
			values.add(value);
		}
	}
	return found;
};

const isUnknownTask = (task: unknown): boolean =>
	isObject(task) &&
	task.type !== "choice" &&
	(task.type === "patch"
		? !isKnownTask(task as never)
		: !isDownloadTask(task as never));

/** Tasks a later launcher may know: they keep a game from installing here. */
const unknownTasks = (root: JsonNode, parsed: unknown): Problem[] => {
	const found: Problem[] = [];
	const known = new Set(["download", "patch", "choice"]);
	for (const { node, path } of walk(root)) {
		if (path.at(-2) !== "tasks" || node.type !== "object") continue;
		let value = parsed;
		for (const key of path) value = (value as never)?.[key];
		if (!isUnknownTask(value)) continue;
		const type = stringAt(node, "type") ?? "";
		const name = !known.has(type)
			? `type "${type}"`
			: type === "download"
				? `source "${stringAt(node, "source") ?? ""}"`
				: `kind "${stringAt(node, "kind") ?? ""}"`;
		found.push({
			path,
			message: `unknown task ${name}: the launcher asks players to update it instead of installing this`,
		});
	}
	return found;
};

/** Checks a registry file's text. */
const validateRegistry = (text: string): Report => {
	let root: JsonNode;
	try {
		root = parseJson(text);
	} catch (error) {
		return {
			errors: [
				{ line: 1, path: "", message: `not JSON: ${(error as Error).message}` },
			],
			warnings: [],
		};
	}
	const lineAt = lineFinder(text);
	const place = ({ path, message }: Problem): Finding => ({
		line: lineAt(nodeAt(root, path).start),
		path: formatPath(path),
		message,
	});

	const raw = JSON.parse(text);
	const result = registrySchema.safeParse(raw);
	const warnings = fileWarnings(text, root);
	if (!result.success)
		return {
			errors: result.error.issues.flatMap((issue) => flatten(issue)).map(place),
			warnings: warnings.map(place),
		};

	// These rules name the app or tool they are about, not its place
	const registry = result.data;
	const owners = [
		...registry.apps.map((app, index) => [app.id, ["apps", index]] as const),
		...(registry.tools ?? []).map(
			(tool, index) => [tool.id, ["tools", index]] as const,
		),
	].sort(([a], [b]) => b.length - a.length);
	const owned = (message: string): Problem => ({
		path: owners.find(([id]) => message.startsWith(`${id}: `))?.[1] ?? [],
		message,
	});
	return {
		errors: registryProblems(registry).map(owned).map(place),
		warnings: [
			...unknownFields(raw, registry),
			...unknownTasks(root, registry),
			...registryWarnings(registry).map(owned),
			...warnings,
		].map(place),
	};
};

export type { Finding, Report };
export { validateRegistry };
