/*
 * What a mod's author wrote about it, in Markdown (Thunderstore, Modrinth) or
 * HTML (GameBanana), read into plain blocks for the page to show. Anyone can
 * write there, so nothing of it is ever put in the page as HTML: only text,
 * its emphasis and web links are kept, and pictures are left out.
 */

interface Span {
	text: string;
	bold?: boolean;
	code?: boolean;
	link?: string;
}

interface Block {
	kind: "heading" | "text" | "item" | "code";
	spans: Span[];
}

type Style = Omit<Span, "text">;

// Longer ones are cut: nobody reads them here
const MAX_LENGTH = 60_000;

const ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	"#39": "'",
	nbsp: " ",
};
const plainText = (text: string) =>
	text
		.replace(/&(amp|lt|gt|quot|apos|#39|nbsp);/g, (_, name) => ENTITIES[name])
		.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1");

const webLink = (address: string) =>
	/^https?:\/\//i.test(address) ? address : undefined;

// Code, a link, an address, then what is bold and what only leans
const INLINE =
	/(`+)([^`]+)\1|\[([^[\]]*)\]\(<?([^()\s<>]*)>?(?:\s+["'][^"'()]*["'])?\)|<?(https?:\/\/[^\s<>()[\]"'`*]+)>?|(\*\*|__)(?=\S)([^\n]*?\S)\6|(?<![\w*\\])([*_])(?=[^\s*_])([^\n*_]*[^\s*_])\8(?!\w)/;

const inline = (text: string, style: Style = {}): Span[] => {
	const spans: Span[] = [];
	const plain = (part: string) => {
		const shown = plainText(part.replace(/~~/g, ""));
		if (shown) spans.push({ ...style, text: shown });
	};
	let rest = text;
	for (;;) {
		const found = INLINE.exec(rest);
		if (!found) break;
		plain(rest.slice(0, found.index));
		rest = rest.slice(found.index + found[0].length);
		const [, , code, label, target, address, , bold, , leaning] = found;
		if (code !== undefined) spans.push({ ...style, code: true, text: code });
		else if (address) {
			// A sentence's end isn't the address's
			const end = /[.,;:!?]+$/.exec(address)?.[0] ?? "";
			const link = address.slice(0, address.length - end.length);
			spans.push({ ...style, link, text: link });
			plain(end);
		} else if (bold !== undefined)
			spans.push(...inline(bold, { ...style, bold: true }));
		else if (leaning !== undefined) spans.push(...inline(leaning, style));
		else spans.push(...inline(label, { ...style, link: webLink(target) }));
	}
	plain(rest);
	return spans;
};

const isEmpty = ({ spans }: Block) => !spans.some(({ text }) => text.trim());

/** Markdown as sites use it: what isn't known stays as its text. */
const readMarkdown = (markdown: string): Block[] => {
	const lines = markdown
		.slice(0, MAX_LENGTH)
		.replace(/\r\n?/g, "\n")
		// Headings are often written as HTML, to center them
		.replace(/<h[1-6](?:\s[^<>]*)?>/gi, "\n# ")
		.replace(/<\/h[1-6]>/gi, "\n")
		.split("\n");
	const blocks: Block[] = [];
	let text: string[] = [];
	let code: string[] | undefined;

	const add = (kind: Block["kind"], content: string) => {
		const cleaned = content
			.replace(/<br\s*\/?>/gi, "\n")
			.replace(/!\[[^[\]]*\](?:\([^()\n]*\)|\[[^[\]]*\])/g, "")
			.replace(/<(?:\/?[a-z][^<>]*|!--[^<>]*)>/gi, (tag) =>
				/^<https?:/i.test(tag) ? tag : "",
			);
		blocks.push({ kind, spans: inline(cleaned.trim()) });
	};
	const flush = () => {
		if (text.length) add("text", text.join(" "));
		text = [];
	};

	for (const line of lines) {
		if (/^\s*(```|~~~)/.test(line)) {
			if (code)
				blocks.push({ kind: "code", spans: [{ text: code.join("\n") }] });
			else flush();
			code = code ? undefined : [];
			continue;
		}
		if (code) {
			code.push(line);
			continue;
		}
		const content = line.replace(/^\s*(?:>\s?)+/, "").trimEnd();
		const heading = /^\s{0,3}#{1,6}\s+(.*?)[\s#]*$/.exec(content);
		const item = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(.*)$/.exec(content);
		if (/^\s*(?:[-*_]\s*){3,}$|^\s*\|?[\s:|-]*-{2,}[\s:|-]*$/.test(content))
			flush();
		else if (/^\s*=+\s*$/.test(content) && text.length) {
			add("heading", text.join(" "));
			text = [];
		} else if (heading) {
			flush();
			add("heading", heading[1]);
		} else if (item) {
			flush();
			add("item", item[1]);
		} else if (/^\s*\|.*\|\s*$/.test(content)) {
			// A table's row
			flush();
			add(
				"text",
				content
					.split("|")
					.map((cell) => cell.trim())
					.filter(Boolean)
					.join(" - "),
			);
		} else if (content.trim()) text.push(content.trim());
		else flush();
	}
	flush();
	if (code?.length)
		blocks.push({ kind: "code", spans: [{ text: code.join("\n") }] });
	return blocks.filter((block) => !isEmpty(block));
};

const SKIPPED = new Set(["SCRIPT", "STYLE", "IFRAME", "TEMPLATE", "NOSCRIPT"]);
const APART = /^(P|DIV|UL|OL|TABLE|TR|BLOCKQUOTE|SECTION|HR|DETAILS|SUMMARY)$/;

/** HTML, read in a document of its own, where nothing of it loads or runs. */
const readHtml = (html: string): Block[] => {
	const { body } = new DOMParser().parseFromString(
		html.slice(0, MAX_LENGTH),
		"text/html",
	);
	const blocks: Block[] = [];
	let current: Block = { kind: "text", spans: [] };
	const flush = (next: Block["kind"] = "text") => {
		blocks.push(current);
		current = { kind: next, spans: [] };
	};
	const walk = (node: Node, style: Style) => {
		if (node.nodeType === 3) {
			const text = (node.textContent ?? "").replace(/\s+/g, " ");
			// Space at the start of a line isn't shown
			const before = current.spans.at(-1)?.text;
			const shown =
				before === undefined || /\s$/.test(before) ? text.trimStart() : text;
			if (shown) current.spans.push({ ...style, text: shown });
			return;
		}
		if (node.nodeType !== 1) return;
		const element = node as Element;
		const name = element.tagName;
		if (SKIPPED.has(name)) return;
		if (name === "BR") {
			// Two of them part paragraphs
			if (current.spans.at(-1)?.text === "\n") flush(current.kind);
			else if (current.spans.length) current.spans.push({ text: "\n" });
			return;
		}
		if (name === "PRE") {
			flush();
			blocks.push({
				kind: "code",
				spans: [{ text: (element.textContent ?? "").trim() }],
			});
			return;
		}
		const kind = /^H[1-6]$/.test(name)
			? "heading"
			: name === "LI"
				? "item"
				: APART.test(name)
					? current.kind === "item"
						? undefined
						: "text"
					: undefined;
		if (kind) flush(kind);
		const inner: Style = {
			...style,
			...(/^(B|STRONG)$/.test(name) && { bold: true }),
			...(name === "CODE" && { code: true }),
			...(name === "A" && {
				link: webLink(element.getAttribute("href") ?? ""),
			}),
		};
		for (const child of element.childNodes) walk(child, inner);
		if (kind) flush();
	};
	walk(body, {});
	flush();
	return blocks.filter((block) => !isEmpty(block));
};

export type { Block, Span };
export { readHtml, readMarkdown };
