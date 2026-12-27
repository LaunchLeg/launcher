import {
	child,
	formatPath,
	type JsonNode,
	lineFinder,
	parseJson,
	stringAt,
	walk,
} from "../../src/schema/registry/report/json.ts";

/*
 * Whether the addresses in a registry still answer: its downloads and their
 * mirrors, pictures, links and checksums. See scripts/registry-validate.mjs.
 */

interface Link {
	line: number;
	path: string;
	url: string;
	/** A web page there in place of a file is wrong */
	file: boolean;
}

interface Answer {
	/** "unsure": a site that asks for a check or refuses scripts */
	state: "fine" | "gone" | "unsure";
	reason?: string;
}

// Not opened by the launcher: names a page to a file host, and the schema
const NOT_OPENED = new Set(["referer", "$schema"]);

/** The registry's https:// addresses, in its order; not those in its texts. */
const findLinks = (text: string): Link[] => {
	const root = parseJson(text);
	const lineAt = lineFinder(text);
	const links: Link[] = [];
	// The https downloads, whose addresses have to give a file
	const downloads = new Set<JsonNode>();
	for (const { node, path } of walk(root)) {
		if (node.type === "object") {
			if (
				stringAt(node, "type") !== "download" ||
				stringAt(node, "source") !== "https"
			)
				continue;
			for (const key of ["url", "mirrors", "parts"]) {
				const given = child(node, key);
				if (given?.type === "array")
					for (const item of given.items) downloads.add(item);
				else if (given) downloads.add(given);
			}
			continue;
		}
		if (node.type !== "value" || typeof node.value !== "string") continue;
		if (NOT_OPENED.has(String(path.at(-1)))) continue;
		const url = node.value.trim();
		// One with something to fill in is not an address yet
		if (!/^https:\/\/[^\s{}]+$/i.test(url) || !URL.canParse(url)) continue;
		links.push({
			line: lineAt(node.start),
			path: formatPath(path),
			url,
			file: downloads.has(node) && !/\.html?$/i.test(new URL(url).pathname),
		});
	}
	return links;
};

const TIMEOUT_MS = 20_000;
const AT_ONCE = 8;

// A server that is there but doesn't let this in, or not now
const UNSURE = new Set([401, 403, 405, 408, 425, 429]);

const ask = async (
	{ url, file }: Pick<Link, "url" | "file">,
	request: typeof fetch,
): Promise<Answer> => {
	const response = await request(url, {
		// Not HEAD, which many servers answer wrongly: only the first byte
		headers: { Range: "bytes=0-0", "Accept-Encoding": "identity" },
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	await response.body?.cancel();
	const { status } = response;
	// 416: a file with nothing in it has no first byte
	if (response.ok || status === 416) {
		const type = response.headers.get("content-type") ?? "";
		return file && /^text\/html/i.test(type)
			? { state: "gone", reason: "answers with a web page, not the file" }
			: { state: "fine" };
	}
	const reason = `the server answered ${status}`;
	return {
		state: UNSURE.has(status) || status >= 500 ? "unsure" : "gone",
		reason,
	};
};

/** Asks each address once, a few at a time, and once more when it is silent. */
const checkLinks = async (
	links: readonly Pick<Link, "url" | "file">[],
	request: typeof fetch = fetch,
): Promise<Map<string, Answer>> => {
	const byUrl = new Map<string, boolean>();
	for (const { url, file } of links)
		byUrl.set(url, file || (byUrl.get(url) ?? false));
	const waiting = [...byUrl];
	const answers = new Map<string, Answer>();
	const work = async () => {
		for (;;) {
			const next = waiting.shift();
			if (!next) return;
			const [url, file] = next;
			const once = () => ask({ url, file }, request);
			const answer = await once()
				.catch(once)
				.catch((error): Answer => {
					const reason = error.cause?.message || error.message;
					return { state: "gone", reason: `doesn't answer (${reason})` };
				});
			answers.set(url, answer);
		}
	};
	await Promise.all(Array.from({ length: AT_ONCE }, work));
	return answers;
};

export type { Answer, Link };
export { checkLinks, findLinks };
