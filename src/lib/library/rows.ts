/*
 * Which rows of a long grid of cards are in the page: the ones in view and a
 * little around them. Every row is as high as the others, so the rest is only
 * empty space of the right height (components/shell/lazyGrid).
 */

/** How the cards of a grid are laid out, in pixels. */
interface RowLayout {
	columns: number;
	// One card, and the space between two rows
	height: number;
	gap: number;
}

/** The rows [first, end) of a grid. */
interface RowRange {
	first: number;
	end: number;
}

const rowCount = (items: number, { columns }: RowLayout) =>
	Math.ceil(items / columns);

/** How high a grid of this many cards is. */
const gridHeight = (items: number, layout: RowLayout) => {
	const rows = rowCount(items, layout);
	return rows ? rows * layout.height + (rows - 1) * layout.gap : 0;
};

/** Where a row starts, from the top of its grid. */
const rowTop = (row: number, { height, gap }: RowLayout) =>
	row * (height + gap);

/**
 * The rows to show of a grid whose top is `top` below the top of the view,
 * which is `view` high: those in view and up to half a view before and after
 * it. Empty when none is that near.
 */
const rowsInView = (
	items: number,
	layout: RowLayout,
	top: number,
	view: number,
): RowRange => {
	const rows = rowCount(items, layout);
	const stride = layout.height + layout.gap;
	const around = view / 2;
	const within = (row: number) => Math.min(rows, Math.max(0, row));
	const first = within(Math.floor((-around - top) / stride));
	const end = within(Math.ceil((view + around - top) / stride));
	return { first, end: Math.max(first, end) };
};

export type { RowLayout, RowRange };
export { gridHeight, rowsInView, rowTop };
