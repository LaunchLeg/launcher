import type { RemixiconComponentType } from "@remixicon/react";
import type { ReactNode } from "react";
import type { CardLayout } from "#lib/instance/cards.js";

/** What every card is given: the size it has to fill, in columns and rows. */
type CardSize = Pick<CardLayout, "width" | "height">;

interface CardProps {
	icon: RemixiconComponentType;
	title: string;
	// Next to the title
	mark?: ReactNode;
	// The whole card opens something, named by `label`
	onOpen?: () => void;
	label?: string;
	children: ReactNode;
}

/** The inside of a card on the game's page. */
const Card = ({
	icon: Icon,
	title,
	mark,
	onOpen,
	label,
	children,
}: CardProps) => (
	<div
		className={`relative flex size-full flex-col gap-1.5 overflow-hidden rounded-card border border-line-overlay bg-surface px-3 py-2.5 transition-colors duration-150 ease-out-quint ${onOpen ? "hover:border-line-hover hover:bg-raised" : ""}`}
	>
		{/* The card's own buttons sit above it */}
		{onOpen && (
			<button
				type="button"
				aria-label={label ?? title}
				onClick={onOpen}
				className="absolute inset-0 cursor-pointer rounded-card outline-none focus-visible:ring-2 focus-visible:ring-focus/60 focus-visible:ring-inset"
			/>
		)}
		<h2 className="pointer-events-none flex shrink-0 flex-row items-center gap-1.5 text-xs text-fg-subtle">
			<Icon className="size-3.5 shrink-0" />
			<span className="truncate">{title}</span>
			{mark}
		</h2>
		<div className="pointer-events-none relative flex min-h-0 grow flex-col gap-0.5">
			{children}
		</div>
	</div>
);

/** The figure a card is about. */
const CardFigure = ({ children }: { children: ReactNode }) => (
	<span className="shrink-0 truncate text-xl leading-7 font-medium text-fg-strong tabular-nums">
		{children}
	</span>
);

/** A card's main line and the smaller one under it. */
const CardText = ({
	value,
	detail,
}: {
	value: ReactNode;
	detail?: ReactNode;
}) => (
	<>
		<span className="truncate text-sm font-medium text-fg-strong tabular-nums">
			{value}
		</span>
		{detail && (
			<span className="truncate text-xs text-fg-muted tabular-nums">
				{detail}
			</span>
		)}
	</>
);

export type { CardSize };
export { CardFigure, CardText };
export default Card;
