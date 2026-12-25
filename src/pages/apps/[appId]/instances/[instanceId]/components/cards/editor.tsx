import { RiAddLine, RiCloseLine } from "@remixicon/react";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import { useErrors } from "#lib/core/hooks.js";
import {
	type CardLayout,
	DEFAULT_CARDS,
	MAX_HEIGHT,
	MAX_WIDTH,
	moveCard,
	placeCard,
	resizeCard,
	setCardHidden,
} from "#lib/instance/cards.js";
import { updateCards, useCardLayout } from "#lib/settings/cards.js";

/** Changes the cards, telling the player when it can't be saved. */
const useCardChange = () => {
	const { showError } = useErrors();
	return (change: (cards: CardLayout[]) => CardLayout[]) => {
		updateCards(change).catch((err) => showError(err));
	};
};

/** Over the cards while they are arranged: hidden ones to add, and Done. */
const EditorBar = ({
	cards,
	onDone,
}: {
	cards: CardLayout[];
	onDone: () => void;
}) => {
	const t = useTranslations();
	const change = useCardChange();
	return (
		<div className="flex flex-row flex-wrap items-center gap-1.5 pb-2">
			<p className="me-auto text-[13px] text-fg-muted">{t("cards.hint")}</p>
			{cards
				.filter((card) => card.hidden)
				.map(({ id }) => (
					<Button
						key={id}
						size="sm"
						onClick={() => change((all) => setCardHidden(all, id, false))}
						aria-label={t("cards.show", { card: t(`cards.names.${id}`) })}
					>
						<RiAddLine />
						{t(`cards.names.${id}`)}
					</Button>
				))}
			<Button
				size="sm"
				variant="ghost"
				onClick={() => change(() => DEFAULT_CARDS)}
			>
				{t("cards.reset")}
			</Button>
			<Button size="sm" variant="primary" onClick={onDone}>
				{t("common.done")}
			</Button>
		</div>
	);
};

/** The columns the grid has now, and how far apart its cells are. */
const measureGrid = (grid: Element) => {
	const style = getComputedStyle(grid);
	const gap = Number.parseFloat(style.columnGap) || 0;
	const columns = Number(style.getPropertyValue("--card-columns")) || MAX_WIDTH;
	return {
		columns,
		x: (grid.clientWidth + gap) / columns,
		y: (Number.parseFloat(style.gridAutoRows) || 1) + gap,
	};
};

const ARROWS: Record<string, [number, number]> = {
	ArrowLeft: [-1, 0],
	ArrowRight: [1, 0],
	ArrowUp: [0, -1],
	ArrowDown: [0, 1],
};

// How close to the page's edge a held card scrolls it, and how fast
const SCROLL_EDGE = 56;
const SCROLL_STEP = 8;

// What sizes a card: its right and bottom edges, and the corner between them
const EDGES = [
	{ x: 1, y: 0, className: "inset-y-0 right-0 w-2.5 cursor-ew-resize" },
	{ x: 0, y: 1, className: "inset-x-0 bottom-0 h-2.5 cursor-ns-resize" },
	{ x: 1, y: 1, className: "right-0 bottom-0 size-7 cursor-nwse-resize" },
];

/**
 * A card being arranged: dragged to its place, sized by its edges. With the
 * keyboard, arrows move it and Shift with them sizes it.
 */
const CardEditor = ({
	card: { id, width, height },
	empty,
	children,
}: {
	card: CardLayout;
	// The open game has nothing for it
	empty: boolean;
	children: ReactNode;
}) => {
	const t = useTranslations();
	const change = useCardChange();
	const layout = useCardLayout();
	const name = t(`cards.names.${id}`);
	const slot = useRef<HTMLDivElement>(null);
	const held = useRef<HTMLDivElement>(null);
	// Where the pointer is, and where on the card it took hold
	const pointer = useRef({ x: 0, y: 0, left: 0, top: 0 });
	const [dragging, setDragging] = useState(false);
	const [sizing, setSizing] = useState(false);
	const before = useRef<CardLayout[]>(undefined);
	const sized = useRef({ x: 0, y: 0, width: 0, height: 0 });

	const gridOf = () => {
		const grid = slot.current?.closest("ul");
		return grid ? { element: grid, ...measureGrid(grid) } : undefined;
	};

	// The held card stays under the pointer, wherever its place moves to
	const follow = useCallback(() => {
		if (!slot.current || !held.current) return;
		const at = slot.current.getBoundingClientRect();
		const { x, y, left, top } = pointer.current;
		held.current.style.transform = `translate(${x - left - at.left}px, ${y - top - at.top}px)`;
	}, []);
	const drag = useEffectEvent(() => {
		const grid = gridOf();
		if (!grid) return;
		const at = grid.element.getBoundingClientRect();
		const { x, y, left, top } = pointer.current;
		const place = {
			column: (x - left - at.left) / grid.x,
			row: (y - top - at.top) / grid.y,
		};
		if (placeCard(layout, id, place, grid.columns) !== layout)
			change((cards) => placeCard(cards, id, place, grid.columns));
		follow();
	});
	const cancelDrag = useEffectEvent(() => {
		const cards = before.current;
		if (cards) change(() => cards);
		setDragging(false);
	});
	useEffect(() => {
		if (!dragging) return;
		const card = held.current;
		const scroller = slot.current?.closest(".overflow-y-auto");
		let frame = requestAnimationFrame(function scroll() {
			frame = requestAnimationFrame(scroll);
			if (!scroller) return;
			const { top, bottom } = scroller.getBoundingClientRect();
			const { y } = pointer.current;
			const by =
				y < top + SCROLL_EDGE
					? -SCROLL_STEP
					: y > bottom - SCROLL_EDGE
						? SCROLL_STEP
						: 0;
			const was = scroller.scrollTop;
			scroller.scrollTop += by;
			if (scroller.scrollTop !== was) drag();
		});
		const cancel = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			cancelDrag();
		};
		window.addEventListener("keydown", cancel);
		return () => {
			cancelAnimationFrame(frame);
			window.removeEventListener("keydown", cancel);
			if (!card) return;
			// Slides into its place
			const from = card.style.transform;
			card.style.transform = "";
			if (from && !matchMedia("(prefers-reduced-motion: reduce)").matches)
				card.animate([{ transform: from }, { transform: "none" }], {
					duration: 180,
					easing: "cubic-bezier(0.22, 1, 0.36, 1)",
				});
		};
	}, [dragging]);
	// Its place may have changed
	useLayoutEffect(() => {
		if (dragging) follow();
	});

	const resize = (newWidth: number, newHeight: number, columns: number) => {
		// As wide as it shows: a narrow page has fewer columns than it may take
		const shown = Math.min(width, columns);
		const wanted = Math.min(Math.max(newWidth, 1), columns);
		const tall = Math.min(Math.max(newHeight, 1), MAX_HEIGHT);
		// The width a wider page would show stays until it is changed
		const wide = wanted === shown ? width : wanted;
		if (wide === width && tall === height) return;
		change((cards) => resizeCard(cards, id, wide, tall));
	};

	return (
		<div
			ref={slot}
			data-held={dragging || undefined}
			className={`relative size-full rounded-card ${dragging ? "outline-2 -outline-offset-2 outline-accent-400/60 outline-dashed" : ""}`}
		>
			<div
				ref={held}
				className={`group relative size-full rounded-card ${dragging ? "opacity-90 shadow-(--shadow-overlay)" : ""}`}
			>
				<div inert className="size-full">
					{empty ? (
						<div className="flex size-full flex-col gap-1.5 overflow-hidden rounded-card border border-line-strong border-dashed bg-canvas px-3 py-2.5">
							<span className="text-xs text-fg-subtle">{name}</span>
							<span className="mt-auto text-xs text-fg-faint">
								{t("cards.empty")}
							</span>
						</div>
					) : (
						children
					)}
				</div>
				{/* Its arrow keys would hold a controller here */}
				<button
					type="button"
					data-controller-skip
					aria-label={t("cards.move", { card: name })}
					className={`absolute inset-0 touch-none rounded-card border outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-focus/60 ${dragging ? "cursor-grabbing" : "cursor-grab"} ${dragging || sizing ? "border-accent-400" : "border-line-hover hover:border-accent-400"}`}
					onPointerDown={(event) => {
						if (event.button !== 0) return;
						const at = event.currentTarget.getBoundingClientRect();
						event.currentTarget.setPointerCapture(event.pointerId);
						pointer.current = {
							x: event.clientX,
							y: event.clientY,
							left: event.clientX - at.left,
							top: event.clientY - at.top,
						};
						before.current = layout;
						setDragging(true);
					}}
					onPointerMove={(event) => {
						if (!dragging) return;
						pointer.current.x = event.clientX;
						pointer.current.y = event.clientY;
						drag();
					}}
					onPointerUp={() => setDragging(false)}
					onPointerCancel={() => setDragging(false)}
					onKeyDown={(event) => {
						const by = ARROWS[event.key];
						const grid = gridOf();
						if (!by || !grid || dragging) return;
						event.preventDefault();
						if (event.shiftKey)
							resize(
								Math.min(width, grid.columns) + by[0],
								height + by[1],
								grid.columns,
							);
						else
							change((cards) =>
								moveCard(cards, id, by[0] + by[1] < 0 ? -1 : 1),
							);
					}}
				/>
				{EDGES.map(({ x, y, className }) => (
					<span
						key={`${x}${y}`}
						aria-hidden="true"
						data-edge={`${x}${y}`}
						className={`absolute touch-none ${className}`}
						onPointerDown={(event) => {
							const grid = gridOf();
							if (event.button !== 0 || !grid) return;
							event.currentTarget.setPointerCapture(event.pointerId);
							sized.current = {
								x: event.clientX,
								y: event.clientY,
								width: Math.min(width, grid.columns),
								height,
							};
							setSizing(true);
						}}
						onPointerMove={(event) => {
							const grid = gridOf();
							if (!sizing || !grid) return;
							const from = sized.current;
							resize(
								from.width + x * Math.round((event.clientX - from.x) / grid.x),
								from.height + y * Math.round((event.clientY - from.y) / grid.y),
								grid.columns,
							);
						}}
						onPointerUp={() => setSizing(false)}
						onPointerCancel={() => setSizing(false)}
					>
						{/* The corner shows where to pull */}
						{x + y === 2 && (
							<span className="absolute right-1.5 bottom-1.5 size-3 rounded-br-chip border-accent-400 border-r-2 border-b-2" />
						)}
					</span>
				))}
				<button
					type="button"
					className="absolute top-1.5 right-1.5 flex size-7 cursor-pointer items-center justify-center rounded-button border border-line-overlay bg-raised text-fg-soft outline-none transition-colors duration-150 hover:border-line-hover hover:text-fg-strong focus-visible:ring-2 focus-visible:ring-focus/60"
					title={t("cards.hide", { card: name })}
					aria-label={t("cards.hide", { card: name })}
					onClick={() => change((cards) => setCardHidden(cards, id, true))}
				>
					<RiCloseLine className="size-4" />
				</button>
			</div>
		</div>
	);
};

export { EditorBar, measureGrid };
export default CardEditor;
