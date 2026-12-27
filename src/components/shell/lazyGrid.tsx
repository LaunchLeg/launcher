import {
	type ComponentType,
	type CSSProperties,
	createContext,
	type FocusEvent,
	type ReactElement,
	type ReactNode,
	type Ref,
	useContext,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { CardGrid, CardSpace } from "#components/shell/card.js";
import {
	gridHeight,
	type RowLayout,
	type RowRange,
	rowsInView,
	rowTop,
} from "#lib/library/rows.js";

/*
 * Card grids for lists of thousands of games. Only the rows near the view are
 * in the page, so only their images load, and going through the list or
 * narrowing it costs the same however long it is. The rest is empty space of
 * the same height: places to scroll to are where they would be.
 */

// The layout measured last, so a page opened again has its height, and can
// go back to where it was scrolled, before it is measured
let lastLayout: RowLayout | undefined;

const LayoutContext = createContext<RowLayout | undefined>(undefined);

/**
 * Measures how cards are laid out, for the LazyCardGrids in it: they all have
 * to be as wide as it is.
 */
const LazyCards = ({
	space: Space = CardSpace,
	children,
}: {
	// The room one card takes, when they are not GameCards
	space?: ComponentType<{ ref?: Ref<HTMLDivElement> }>;
	children: ReactNode;
}) => {
	const [layout, setLayout] = useState(lastLayout);
	const gridRef = useRef<HTMLDivElement>(null);
	const cardRef = useRef<HTMLDivElement>(null);

	useLayoutEffect(() => {
		const grid = gridRef.current;
		const card = cardRef.current;
		if (!grid || !card) return;
		const measure = () => {
			const style = getComputedStyle(grid);
			const next: RowLayout = {
				columns: style.gridTemplateColumns.split(" ").length,
				height: card.getBoundingClientRect().height,
				gap: Number.parseFloat(style.rowGap) || 0,
			};
			// Not laid out, as in a hidden window
			if (!next.height) return;
			if (
				lastLayout?.columns !== next.columns ||
				lastLayout.height !== next.height ||
				lastLayout.gap !== next.gap
			)
				lastLayout = next;
			setLayout(lastLayout);
		};
		measure();
		// The width sets the columns and the card's height
		const observer = new ResizeObserver(measure);
		observer.observe(grid);
		observer.observe(card);
		return () => observer.disconnect();
	}, []);

	return (
		<LayoutContext value={layout}>
			<div aria-hidden className="invisible h-0 overflow-hidden">
				<CardGrid ref={gridRef}>
					<Space ref={cardRef} />
				</CardGrid>
			</div>
			{children}
		</LayoutContext>
	);
};

/** The element that scrolls `element`. */
const scrollerOf = (element: HTMLElement): HTMLElement => {
	let parent = element.parentElement;
	while (parent) {
		const { overflowY } = getComputedStyle(parent);
		if (overflowY === "auto" || overflowY === "scroll") return parent;
		parent = parent.parentElement;
	}
	return document.documentElement;
};

const NO_ROWS: RowRange = { first: 0, end: 0 };

/**
 * A CardGrid with only the rows near the view in the page, and the card that
 * has the focus: without it the keys that scroll would have nothing to scroll.
 * Its cards are all as high as the `space` of LazyCards: with CardSpace, none
 * has a line under its name.
 */
const LazyCardGrid = <T,>({
	items,
	children,
}: {
	items: T[];
	// The item's card, with a key
	children: (item: T) => ReactElement;
}) => {
	const layout = useContext(LayoutContext);
	const ref = useRef<HTMLDivElement>(null);
	const scrollerRef = useRef<HTMLElement>(undefined);
	const [range, setRange] = useState(NO_ROWS);
	const [focused, setFocused] = useState<{ item: T; index: number }>();
	const count = items.length;

	// Looks which rows are near the view; the range stays the same object
	// while they are the same, which renders nothing
	const look = useRef(() => {});
	look.current = () => {
		const element = ref.current;
		if (!element || !layout) return;
		scrollerRef.current ??= scrollerOf(element);
		const scroller = scrollerRef.current;
		const top =
			element.getBoundingClientRect().top -
			scroller.getBoundingClientRect().top;
		const next = rowsInView(count, layout, top, scroller.clientHeight);
		setRange((current) =>
			current.first === next.first && current.end === next.end ? current : next,
		);
	};

	// After every render of the page, whose card function is new each time: the
	// lists above this one may have changed height. Never after a new range:
	// rows that change what is in view would be looked at again and again.
	// biome-ignore lint/correctness/useExhaustiveDependencies: these change when the page or the layout does
	useLayoutEffect(() => look.current(), [items, children, layout]);

	useLayoutEffect(() => {
		const element = ref.current;
		if (!element) return;
		const scroller = scrollerOf(element);
		// At once, so a jump far down the list never shows it empty
		const onScroll = () => flushSync(() => look.current());
		const observer = new ResizeObserver(() => look.current());
		observer.observe(scroller);
		scroller.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			observer.disconnect();
			scroller.removeEventListener("scroll", onScroll);
		};
	}, []);

	const onFocus = (event: FocusEvent) => {
		const card = event.target.closest<HTMLElement>("[data-index]");
		const index = Number(card?.dataset.index);
		if (card && index < count) setFocused({ item: items[index], index });
	};
	const onBlur = (event: FocusEvent) => {
		// It keeps the focus while another window is in front
		if (document.activeElement !== event.target) setFocused(undefined);
	};

	const shown: number[] = [];
	if (layout) {
		const start = range.first * layout.columns;
		const end = Math.min(count, range.end * layout.columns);
		for (let index = start; index < end; index++) shown.push(index);
		if (focused) {
			// A refreshed registry has new items, mostly in the same places
			const found = items.indexOf(focused.item);
			const kept = found < 0 ? focused.index : found;
			// In the list's order, which Tab follows
			if (kept < Math.min(start, count)) shown.unshift(kept);
			else if (kept >= end && kept < count) shown.push(kept);
		}
	}

	// Out of the rows shown, a card is put where its own row would be
	const placeOf = (index: number, layout: RowLayout): CSSProperties => {
		const row = Math.floor(index / layout.columns);
		if (row >= range.first && row < range.end) return {};
		return {
			position: "absolute",
			insetInline: 0,
			gridColumn: (index % layout.columns) + 1,
			top: rowTop(row - range.first, layout),
		};
	};

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: only notes which card has the focus
		<div
			ref={ref}
			className="relative"
			style={{ height: layout && gridHeight(count, layout) }}
			onFocus={onFocus}
			onBlur={onBlur}
		>
			{layout && shown.length > 0 && (
				<CardGrid
					className="absolute inset-x-0"
					style={{ top: rowTop(range.first, layout) }}
				>
					{shown.map((index) => {
						const card = children(items[index]);
						return (
							<div
								key={card.key}
								data-index={index}
								className="min-w-0"
								style={placeOf(index, layout)}
							>
								{card}
							</div>
						);
					})}
				</CardGrid>
			)}
		</div>
	);
};

export { LazyCardGrid, LazyCards };
