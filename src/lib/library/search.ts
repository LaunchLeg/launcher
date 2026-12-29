/*
 * Finding games, mods and tags by name, the way names are typed: without
 * accents, trademark signs, apostrophes or hyphens, or as initials.
 */

// Letters that are not a plain letter with an accent, so NFD leaves them be
const LETTERS: Record<string, string> = {
	ł: "l",
	đ: "d",
	ð: "d",
	ø: "o",
	ħ: "h",
	ı: "i",
	ß: "ss",
	æ: "ae",
	œ: "oe",
	þ: "th",
};

/** A name without case or accents, to compare and search. */
const foldName = (name: string) =>
	name
		.normalize("NFD")
		.replace(/\p{Diacritic}/gu, "")
		.toLowerCase()
		.replace(/[łđðøħıßæœþ]/g, (letter) => LETTERS[letter]);

// Part of a word, not a gap in one: "Baldur's" is typed "baldurs"
const DROPPED = /^['’‘`´™®©]$/;
const HYPHEN = /^[-‐‑–—]$/;
const WORD_CHAR = /[\p{L}\p{N}]/u;

/** A name as it is searched, and where each of its characters came from. */
interface Folded {
	text: string;
	// The [start, end) in the name behind each character of the text
	origin: [number, number][];
}

/** Words of plain letters and digits, one space apart; `hyphen` takes a hyphen's place. */
const foldWords = (name: string, hyphen: "" | " "): Folded => {
	let text = "";
	const origin: Folded["origin"] = [];
	let at = 0;
	for (const char of name) {
		const range: [number, number] = [at, at + char.length];
		at = range[1];
		if (DROPPED.test(char) || (!hyphen && HYPHEN.test(char))) continue;
		const folded = char === "&" ? " and " : foldName(char);
		// An accent written on its own, after its letter
		if (!folded) continue;
		for (const part of folded) {
			const next = WORD_CHAR.test(part) ? part : " ";
			if (next === " " && (!text || text.endsWith(" "))) continue;
			text += next;
			for (let i = 0; i < next.length; i++) origin.push(range);
		}
	}
	return { text, origin };
};

// Signs that fold to nothing, all at once
const DROPPED_SIGNS = /['’‘`´™®©]/g;
const HYPHENS = /[-‐‑–—]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the ASCII range
const ASCII = /^[\x00-\x7f]*$/;

/** The text of foldWords alone, which most names get without a look at every character. */
const foldText = (name: string, hyphen: "" | " "): string => {
	const kept = name.replace(DROPPED_SIGNS, "");
	const plain = hyphen ? kept : kept.replace(HYPHENS, "");
	return ASCII.test(plain)
		? plain
				.toLowerCase()
				.replaceAll("&", " and ")
				.replace(/[^a-z0-9]+/g, " ")
				.trimStart()
		: foldWords(name, hyphen).text;
};

// "Spider-Man" as "spider man", and as "spiderman"
const FORMS = { apart: " ", joined: "" } as const;
type Form = keyof typeof FORMS;
type Searched = Record<Form, string>;

const foldForms = (name: string): Searched => ({
	apart: foldText(name, FORMS.apart),
	joined: foldText(name, FORMS.joined),
});

// Every key typed searches every name again. Registries can list tens of
// thousands: with room for fewer, each search would fold them all anew.
const searched = new Map<string, Searched>();
const MOST_SEARCHED = 200_000;

const searchedName = (name: string): Searched => {
	let known = searched.get(name);
	if (!known) {
		known = foldForms(name);
		if (searched.size >= MOST_SEARCHED) searched.clear();
		searched.set(name, known);
	}
	return known;
};

interface Typed extends Searched {
	words: string[];
}

// One search is looked for in every name before the next one is
let lastTyped: { query: string; typed: Typed } | undefined;

const typedQuery = (query: string): Typed => {
	if (lastTyped?.query !== query) {
		const { apart, joined } = foldForms(query);
		const typed = { apart: apart.trim(), joined: joined.trim() };
		lastTyped = {
			query,
			typed: { ...typed, words: typed.apart.split(" ") },
		};
	}
	return lastTyped.typed;
};

type Range = [number, number];

// A part of a form of the name
interface Part {
	form: Form;
	at: number;
	length: number;
}

/** Where a word that starts with this one begins. */
const wordStart = (text: string, word: string) => {
	if (text.startsWith(word)) return 0;
	const at = text.indexOf(` ${word}`);
	return at < 0 ? -1 : at + 1;
};

// The first letters of a name that spell the search: "gta" in "Grand Theft
// Auto V". Two letters only when they are all of the name's, as they would
// find too much.
const findInitials = (name: string, query: string): Part[] | undefined => {
	const letters = query.replaceAll(" ", "");
	if (letters.length < 2 || !name.startsWith(letters.charAt(0)))
		return undefined;
	const starts = [...name.matchAll(/(^| )([^ ])/gu)].map(
		({ 1: gap, 2: letter, index }) => ({ letter, at: index + gap.length }),
	);
	if (letters.length === 2 && starts.length !== 2) return undefined;
	const initials = starts.map(({ letter }) => letter).join("");
	if (!initials.startsWith(letters)) return undefined;
	const parts: Part[] = [];
	let spelled = "";
	for (const { letter, at } of starts) {
		if (spelled.length >= letters.length) break;
		spelled += letter;
		parts.push({ form: "apart", at, length: letter.length });
	}
	return parts;
};

/**
 * The parts of a name a search finds: the search as it is typed, else each of
 * its words at the start of one of the name's, else the name's initials.
 * Undefined when it isn't found.
 */
const findInName = (name: string, typed: Typed): Part[] | undefined => {
	const forms = searchedName(name);
	for (const form of ["apart", "joined"] as const) {
		const at = forms[form].indexOf(typed[form]);
		if (at >= 0) return [{ form, at, length: typed[form].length }];
	}
	const words: Part[] = [];
	for (const word of typed.words) {
		const inApart = wordStart(forms.apart, word);
		const at = inApart < 0 ? wordStart(forms.joined, word) : inApart;
		if (at < 0) return findInitials(forms.apart, typed.apart);
		words.push({
			form: inApart < 0 ? "joined" : "apart",
			at,
			length: word.length,
		});
	}
	return words;
};

/** The ranges in order, those that touch or overlap as one. */
const merged = (ranges: Range[]): Range[] => {
	const result: Range[] = [];
	for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
		const last = result.at(-1);
		if (last && start <= last[1]) last[1] = Math.max(last[1], end);
		else result.push([start, end]);
	}
	return result;
};

/** Whether a search finds a name; an empty one finds every name. */
const matchesQuery = (name: string, query: string) => {
	const text = query.trim();
	if (!text) return true;
	const typed = typedQuery(query);
	// Only signs: as they are
	if (!typed.apart || !typed.joined) return name.includes(text);
	return !!findInName(name, typed);
};

/**
 * Where a search is found in a name, as [start, end) of the name itself, to
 * highlight it.
 */
const matchRanges = (name: string, query: string): Range[] => {
	const text = query.trim();
	if (!text) return [];
	const typed = typedQuery(query);
	if (!typed.apart || !typed.joined) {
		const at = name.indexOf(text);
		return at < 0 ? [] : [[at, at + text.length]];
	}
	return merged(
		(findInName(name, typed) ?? []).map(({ form, at, length }): Range => {
			const { origin } = foldWords(name, FORMS[form]);
			return [origin[at][0], origin[at + length - 1][1]];
		}),
	);
};

/** Whether a name starts with the search. */
const startsWithQuery = (name: string, query: string) => {
	const { apart, joined } = searchedName(name);
	const typed = typedQuery(query);
	// Only signs: as they are
	if (!typed.apart || !typed.joined) return name.startsWith(query.trim());
	return apart.startsWith(typed.apart) || joined.startsWith(typed.joined);
};

// Shorter ones start too many tags
const TAG_QUERY_LENGTH = 3;

/** Whether a search is the start of one of a game's tags, by the names shown. */
const matchesTag = (tags: readonly string[], query: string) => {
	if (query.trim().length < TAG_QUERY_LENGTH) return false;
	// Without its signs, "C++" is a single letter
	const { apart } = typedQuery(query);
	if (apart && apart.length < TAG_QUERY_LENGTH) return false;
	return tags.some((tag) => startsWithQuery(tag, query));
};

export { foldName, matchesQuery, matchesTag, matchRanges, startsWithQuery };
