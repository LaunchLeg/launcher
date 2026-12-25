import { createHash } from "node:crypto";
import { refreshedAtLaunch } from "../../src/schema/registry/report/downloads.ts";
import {
	child,
	formatPath,
	type JsonNode,
	type JsonPath,
	lineFinder,
	parseJson,
	stringAt,
	walk,
} from "../../src/schema/registry/report/json.ts";

/*
 * Writes the checksums of a registry's HTTPS downloads into it, leaving the
 * rest of the text as it is. See scripts/registry-fill.mjs.
 */

/** A download to hash, and the text to put its checksum in. */
interface Target {
	line: number;
	path: string;
	url: string;
	/** What the registry has now */
	current: string | undefined;
	/** Its extract and parts change what the hash covers */
	note: string | undefined;
	node: JsonNode;
}

interface Skipped {
	line: number;
	path: string;
	reason: string;
}

interface Edit {
	start: number;
	end: number;
	text: string;
}

const HASH = /^(sha256:)?[0-9a-f]{64}$/i;

/** Why a download is left as it is, or nothing when it is one to fill. */
const skipReason = (node: JsonNode, refreshed: boolean): string | undefined => {
	const source = stringAt(node, "source");
	if (source !== "https")
		return `${source ?? "unknown"} downloads are not fetched here`;
	const checksum = child(node, "checksum");
	if (checksum) {
		const text = stringAt(node, "checksum");
		if (text === undefined) return "has a map of checksums (`yarn checksums`)";
		if (!HASH.test(text)) return "takes its checksum from an address";
	} else if (refreshed)
		return "its mod downloads it fresh before every launch, so its file may change";
	return undefined;
};

/** The instance a value belongs to: its version, and its app's id with it. */
const instanceOf = (root: JsonNode, path: JsonPath): string[] => {
	if (path[0] !== "apps" || path[2] !== "instances") return [];
	const app = child(child(root, "apps"), path[1]);
	const version = stringAt(child(child(app, "instances"), path[3]), "version");
	return version === undefined
		? []
		: [version, `${stringAt(app, "id")}/${version}`];
};

/**
 * The downloads to fetch and the ones left alone. With `only`, just the ones
 * of the instances of that version ("1.0", or "app.id/1.0" for one app's).
 */
const findDownloads = (
	text: string,
	only?: string,
): { targets: Target[]; skipped: Skipped[] } => {
	const root = parseJson(text);
	const lineAt = lineFinder(text);
	const targets: Target[] = [];
	const skipped: Skipped[] = [];
	for (const { node, path } of walk(root)) {
		if (node.type !== "object" || stringAt(node, "type") !== "download")
			continue;
		if (path.at(-2) !== "tasks") continue;
		if (only !== undefined && !instanceOf(root, path).includes(only)) continue;
		const at = { line: lineAt(node.start), path: formatPath(path) };
		const reason = skipReason(node, refreshedAtLaunch(root, path));
		if (reason) {
			skipped.push({ ...at, reason });
			continue;
		}
		const extract = child(node, "extract");
		const extracts = !!extract && !(extract.type === "value" && !extract.value);
		targets.push({
			...at,
			url: stringAt(node, "url") ?? "",
			current: stringAt(node, "checksum"),
			note: child(node, "parts")
				? "a hash covers only the first part: a map covers the files"
				: extracts
					? "of the archive, not the files in it"
					: undefined,
			node,
		});
	}
	return { targets, skipped };
};

/** The edit that gives a download this checksum; none when it has it. */
const checksumEdit = (
	text: string,
	node: JsonNode,
	hash: string,
): Edit | undefined => {
	const current = child(node, "checksum");
	const written = stringAt(node, "checksum");
	if (written?.replace(/^sha256:/i, "").toLowerCase() === hash)
		return undefined;
	const value = JSON.stringify(`sha256:${hash}`);
	if (current) return { start: current.start, end: current.end, text: value };
	if (node.type !== "object") return undefined;
	const last = node.entries.at(-1);
	if (!last) return undefined;
	// As the entry before it: on a line of its own, or after a space
	const before = text.slice(0, last.start).match(/\s*$/)?.[0] ?? "";
	const gap = before.includes("\n") || node.entries.length > 1 ? before : " ";
	return {
		start: last.value.end,
		end: last.value.end,
		text: `,${gap}"checksum": ${value}`,
	};
};

const applyEdits = (text: string, edits: Edit[]): string =>
	[...edits]
		.sort((a, b) => b.start - a.start)
		.reduce(
			(result, edit) =>
				result.slice(0, edit.start) + edit.text + result.slice(edit.end),
			text,
		);

const MAX_REDIRECTS = 10;
const STALL_MS = 60_000;

/**
 * The hash and size of the file at an https:// address, read as it arrives:
 * nothing is kept. Every address it is sent on to has to be https:// too.
 */
const hashUrl = async (
	url: string,
	request: typeof fetch = fetch,
): Promise<{ hash: string; size: number }> => {
	const abort = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	const alive = () => {
		clearTimeout(timer);
		timer = setTimeout(
			() => abort.abort(new Error("no data for a minute")),
			STALL_MS,
		);
	};
	const open = async (address: string, left: number): Promise<Response> => {
		if (!URL.canParse(address) || new URL(address).protocol !== "https:")
			throw new Error(`not an https:// address: ${address}`);
		alive();
		const response = await request(address, {
			redirect: "manual",
			signal: abort.signal,
			// The file's own bytes, not a compressed copy
			headers: { "Accept-Encoding": "identity" },
		});
		const next = response.headers.get("location");
		if (response.status < 300 || response.status > 399 || !next)
			return response;
		await response.body?.cancel();
		if (!left) throw new Error("too many redirects");
		return open(new URL(next, address).href, left - 1);
	};
	try {
		const response = await open(url, MAX_REDIRECTS);
		if (response.status !== 200 || !response.body) {
			await response.body?.cancel();
			throw new Error(`the server answered ${response.status}`);
		}
		// A sign-in or an error page in place of the file
		const type = response.headers.get("content-type") ?? "";
		if (/^text\/html/i.test(type) && !/\.html?$/i.test(new URL(url).pathname)) {
			await response.body.cancel();
			throw new Error("the server answered with a web page, not the file");
		}
		const hash = createHash("sha256");
		let size = 0;
		for await (const chunk of response.body) {
			alive();
			hash.update(chunk);
			size += chunk.byteLength;
		}
		const expected = response.headers.get("content-length");
		if (
			expected !== null &&
			!response.headers.get("content-encoding") &&
			Number(expected) !== size
		)
			throw new Error(`got ${size} of ${expected} bytes`);
		return { hash: hash.digest("hex"), size };
	} finally {
		clearTimeout(timer);
	}
};

export type { Edit, Skipped, Target };
export { applyEdits, checksumEdit, findDownloads, hashUrl };
