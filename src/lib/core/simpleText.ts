/*
 * The formatting of the texts registries give: paragraphs, lists, bold and
 * https links. Anyone can write a registry, so there is no HTML, no pictures
 * and nothing else that Markdown has: the rest stays as it is written.
 */

import type { Block, Span } from "#lib/mods/sites/text.js";

const BOLD = /\*\*(?=\S)([^\n]*?\S)\*\*/;
const LINK =
	/\[([^[\]\n]+)\]\((https:\/\/[^\s()<>]+)\)|https:\/\/[^\s<>()[\]"'`*]+/i;

const links = (text: string, style: Omit<Span, "text">): Span[] => {
	const spans: Span[] = [];
	let rest = text;
	for (;;) {
		const found = LINK.exec(rest);
		if (!found) break;
		const [whole, label, target] = found;
		// A sentence's end isn't the address's
		const end = label ? "" : (/[.,;:!?]+$/.exec(whole)?.[0] ?? "");
		const address = target ?? whole.slice(0, whole.length - end.length);
		const before = rest.slice(0, found.index);
		if (before) spans.push({ ...style, text: before });
		spans.push({ ...style, link: address, text: label ?? address });
		if (end) spans.push({ ...style, text: end });
		rest = rest.slice(found.index + whole.length);
	}
	if (rest) spans.push({ ...style, text: rest });
	return spans;
};

const inline = (text: string): Span[] => {
	const spans: Span[] = [];
	let rest = text;
	for (;;) {
		const found = BOLD.exec(rest);
		if (!found) break;
		spans.push(...links(rest.slice(0, found.index), {}));
		spans.push(...links(found[1], { bold: true }));
		rest = rest.slice(found.index + found[0].length);
	}
	spans.push(...links(rest, {}));
	return spans;
};

/** A registry's text as paragraphs, which keep their line breaks, and list items. */
const readSimpleText = (text: string): Block[] => {
	const blocks: Block[] = [];
	let lines: string[] = [];
	let kind: Block["kind"] = "text";
	const flush = () => {
		const content = lines.join("\n").trim();
		if (content) blocks.push({ kind, spans: inline(content) });
		lines = [];
		kind = "text";
	};
	for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
		const item = /^\s*[-*•]\s+(.*)$/.exec(line);
		if (item) {
			flush();
			kind = "item";
			lines = [item[1]];
		} else if (!line.trim()) flush();
		// An item goes on in the lines indented under it
		else if (kind === "item" && !/^\s/.test(line)) {
			flush();
			lines = [line];
		} else lines.push(kind === "item" ? line.trim() : line);
	}
	flush();
	return blocks;
};

export { readSimpleText };
