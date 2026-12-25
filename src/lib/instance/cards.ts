import * as z from "zod";

/*
 * The cards under a game's name on its page: which ones show, in what order
 * and how big. One arrangement for every game; a card with nothing to say
 * about the open game is left out by the page.
 */

const CARD_IDS = [
	"activity",
	"mods",
	"saves",
	"news",
	"screenshots",
	"folder",
] as const;
type CardId = (typeof CARD_IDS)[number];

/** The most columns the page has, and the most rows a card takes. */
const MAX_WIDTH = 4;
const MAX_HEIGHT = 2;

const cardSchema = z.object({
	id: z.enum(CARD_IDS),
	// In columns and rows of the page's grid
	width: z.number().int().min(1).max(MAX_WIDTH),
	height: z.number().int().min(1).max(MAX_HEIGHT),
	hidden: z.boolean().optional(),
});
type CardLayout = z.infer<typeof cardSchema>;

const DEFAULT_CARDS: CardLayout[] = [
	{ id: "activity", width: 2, height: 1 },
	{ id: "mods", width: 1, height: 1 },
	{ id: "saves", width: 1, height: 1 },
	{ id: "news", width: 2, height: 2 },
	{ id: "screenshots", width: 2, height: 1 },
	{ id: "folder", width: 1, height: 1 },
];

/** As saved: what can't be read is as it is by default, a new card is last. */
const parseCards = (saved: unknown): CardLayout[] => {
	const cards: CardLayout[] = [];
	for (const item of Array.isArray(saved) ? saved : []) {
		const card = cardSchema.safeParse(item).data;
		if (card && !cards.some(({ id }) => id === card.id)) cards.push(card);
	}
	return [
		...cards,
		...DEFAULT_CARDS.filter(({ id }) => !cards.some((card) => card.id === id)),
	];
};

const clamp = (value: number, most: number) =>
	Math.min(most, Math.max(1, Math.round(value)));

const resizeCard = (
	cards: CardLayout[],
	id: CardId,
	width: number,
	height: number,
): CardLayout[] =>
	cards.map((card) =>
		card.id === id
			? {
					...card,
					width: clamp(width, MAX_WIDTH),
					height: clamp(height, MAX_HEIGHT),
				}
			: card,
	);

/** Swaps a card with the shown one before (-1) or after it (1). */
const moveCard = (
	cards: CardLayout[],
	id: CardId,
	by: -1 | 1,
): CardLayout[] => {
	const from = cards.findIndex((card) => card.id === id);
	let to = from + by;
	while (cards[to]?.hidden) to += by;
	if (from < 0 || !cards[to]) return cards;
	const next = [...cards];
	[next[from], next[to]] = [next[to], next[from]];
	return next;
};

interface Cell {
	column: number;
	row: number;
}

/** Where the page's grid puts cards: each in the first gap it fits in. */
const packCards = (
	cards: Pick<CardLayout, "width" | "height">[],
	columns: number,
): Cell[] => {
	const taken = new Set<string>();
	return cards.map((card) => {
		const width = Math.min(card.width, columns);
		for (let row = 0; ; row++)
			for (let column = 0; column + width <= columns; column++) {
				const cells = Array.from(
					{ length: width * card.height },
					(_, at) => `${column + (at % width)} ${row + Math.floor(at / width)}`,
				);
				if (cells.some((cell) => taken.has(cell))) continue;
				for (const cell of cells) taken.add(cell);
				return { column, row };
			}
	});
};

/**
 * Stretches cards over the gaps the page would show between and after them:
 * wider first, the narrowest before others, then taller. None changes its
 * row, and no row is added.
 */
const fillCards = <Size extends Pick<CardLayout, "width" | "height">>(
	cards: Size[],
	columns: number,
): Size[] => {
	let filled = cards.map((card) => ({
		...card,
		width: Math.min(card.width, columns),
	}));
	const rows = packCards(filled, columns).map(({ row }) => row);
	const end = Math.max(...rows.map((row, at) => row + cards[at].height));
	const stretch = (side: "width" | "height", most: number) => {
		const smallest = filled
			.map((card, at) => ({ at, size: card[side] }))
			.filter(({ size }) => size < most)
			.sort((a, b) => a.size - b.size);
		for (const { at, size } of smallest) {
			const next = filled.map((card, index) =>
				index === at ? { ...card, [side]: size + 1 } : card,
			);
			const fits = packCards(next, columns).every(
				({ row }, card) => row === rows[card] && row + next[card].height <= end,
			);
			if (!fits) continue;
			filled = next;
			return true;
		}
		return false;
	};
	while (stretch("width", columns) || stretch("height", MAX_HEIGHT));
	return filled;
};

// How much nearer, in cells, another place has to be: a card held between two
// doesn't jump back and forth
const STICKY = 0.1;

/**
 * Puts a card in the place that brings it nearest to where it is held:
 * `held` is its top left corner, in columns and rows of the grid.
 */
const placeCard = (
	cards: CardLayout[],
	id: CardId,
	held: Cell,
	columns: number,
): CardLayout[] => {
	const shown = cards.filter((card) => !card.hidden);
	const from = shown.findIndex((card) => card.id === id);
	if (from < 0) return cards;
	const others = shown.filter((card) => card.id !== id);
	const orderAt = (at: number) => [
		...others.slice(0, at),
		shown[from],
		...others.slice(at),
	];
	const distance = (at: number) => {
		const { column, row } = packCards(orderAt(at), columns)[at];
		return Math.hypot(column - held.column, row - held.row);
	};
	let best = from;
	let nearest = distance(from) - STICKY;
	for (let at = 0; at <= others.length; at++) {
		const away = distance(at);
		if (away < nearest) {
			best = at;
			nearest = away;
		}
	}
	return best === from
		? cards
		: [...orderAt(best), ...cards.filter((card) => card.hidden)];
};

const setCardHidden = (
	cards: CardLayout[],
	id: CardId,
	hidden: boolean,
): CardLayout[] =>
	cards.map((card) => (card.id === id ? { ...card, hidden } : card));

export type { CardId, CardLayout };
export {
	DEFAULT_CARDS,
	fillCards,
	MAX_HEIGHT,
	MAX_WIDTH,
	moveCard,
	packCards,
	parseCards,
	placeCard,
	resizeCard,
	setCardHidden,
};
