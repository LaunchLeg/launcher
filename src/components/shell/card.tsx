import {
	RiCheckLine,
	RiGamepadLine,
	RiPlayFill,
	RiStarFill,
	RiStarLine,
} from "@remixicon/react";
import {
	type CSSProperties,
	Fragment,
	type MouseEventHandler,
	type ReactNode,
	type Ref,
	useState,
} from "react";
import { useTranslations } from "use-intl";
import { Link } from "wouter";
import SmallImage from "#components/ui/smallImage.js";
import { platformName } from "#lib/library/platforms.js";
import { matchRanges } from "#lib/library/search.js";
import type { AppDetails } from "#schema/registry.js";

/** A name with the parts a search found marked. */
const Highlighted = ({ name, query }: { name: string; query: string }) => {
	const ranges = matchRanges(name, query);
	const parts = ranges.map(([start, end], index) => (
		<Fragment key={start}>
			{name.slice(index ? ranges[index - 1][1] : 0, start)}
			<mark className="rounded-chip bg-match px-px text-fg-strong">
				{name.slice(start, end)}
			</mark>
		</Fragment>
	));
	return (
		<>
			{parts}
			{name.slice(ranges.at(-1)?.[1] ?? 0)}
		</>
	);
};

/** A small label over a card's art, like "In library" or "Playing". */
const Badge = ({
	children,
	strong = false,
}: {
	children: ReactNode;
	strong?: boolean;
}) => (
	<span
		className={`absolute top-1.5 left-1.5 inline-flex h-5.5 max-w-[calc(100%-0.75rem)] flex-row items-center gap-1 truncate rounded-chip px-2 text-[11px] font-medium shadow-(--shadow-overlay) [&>svg]:size-3.5 [&>svg]:shrink-0 ${
			strong
				? "bg-button-primary text-button-primary-fg"
				: "bg-surface/90 text-fg-soft ring-1 ring-line-overlay ring-inset backdrop-blur-sm"
		}`}
	>
		{children}
	</span>
);

interface GameCardProps {
	app: AppDetails;
	href: string;
	// The line under the name
	sub?: ReactNode;
	// A short note after the name, on its line
	note?: ReactNode;
	badge?: ReactNode;
	// A line over the art while the card is pointed at or has the focus. The
	// game's page says the same, so it isn't read out as part of the link.
	details?: ReactNode;
	// How far its download is, 0 to 100
	percent?: number;
	// Greyed out, for a game this machine cannot run
	dim?: boolean;
	// The search to mark in the name
	query?: string;
	// Launches the game; the card shows a Launch button on hover
	onLaunch?: () => void;
	// Whether it is a favourite, and what changes that: a star over the art
	favourite?: boolean;
	onFavourite?: () => void;
	// While games are being selected: whether this one is. A click selects
	// it then, and with Ctrl at any time.
	selected?: boolean;
	onSelect?: () => void;
	// Its right-click menu (see useContextMenu)
	onContextMenu?: MouseEventHandler<HTMLElement>;
}

/** A game's tile: its card art and name, opening its page. */
const GameCard = ({
	app,
	href,
	sub,
	note,
	badge,
	details,
	percent,
	dim = false,
	query = "",
	onLaunch,
	favourite = false,
	onFavourite,
	selected,
	onSelect,
	onContextMenu,
}: GameCardProps) => {
	const t = useTranslations();
	// The art that failed to load, so a new address is tried again
	const [failed, setFailed] = useState<string>();
	const selecting = selected !== undefined;
	// Caught first: the link's own handler leaves a click with Ctrl alone
	const onClick: MouseEventHandler = (event) => {
		if (!onSelect || !(selecting || event.ctrlKey || event.metaKey)) return;
		event.preventDefault();
		onSelect();
	};
	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: a right-click menu; the Menu key opens it from the card's link, which it bubbles from
		<div
			className="group flex min-w-0 flex-col gap-2"
			onContextMenu={onContextMenu}
		>
			<div className="relative">
				<Link
					to={href}
					onClickCapture={onClick}
					className="relative block overflow-hidden rounded-app-card outline-0 outline-offset-3 outline-focus/60 focus-visible:outline-2"
				>
					{!app.assets.card || failed === app.assets.card ? (
						<span
							role="img"
							aria-label={app.name}
							className="flex aspect-app-card w-full items-center justify-center bg-(image:--art-fallback) text-fg-faint transition-colors duration-150 ease-out-quint group-hover:text-fg-subtle"
						>
							<RiGamepadLine className="size-8" />
						</span>
					) : (
						<SmallImage
							src={app.assets.card}
							alt={app.name}
							loading="lazy"
							decoding="async"
							onFail={() => setFailed(app.assets.card)}
							className={`aspect-app-card w-full bg-(image:--art-fallback) object-cover transition-[filter] duration-150 ease-out-quint group-hover:brightness-110 ${dim ? "brightness-70 grayscale-85" : ""}`}
						/>
					)}
					<span className="pointer-events-none absolute inset-0 rounded-app-card ring-1 ring-line ring-inset group-hover:ring-line-bright" />
					{badge}
					{selecting && (
						<span
							className={`absolute inset-0 flex items-end rounded-app-card p-2 ${selected ? "bg-canvas/40 ring-2 ring-accent-400 ring-inset" : ""}`}
						>
							<span
								className={`flex size-6 items-center justify-center rounded-chip border shadow-(--shadow-overlay) ${selected ? "border-transparent bg-button-primary text-button-primary-fg" : "border-line-hover bg-surface/90"}`}
							>
								{selected && (
									<RiCheckLine
										aria-label={t("selection.selected")}
										className="size-4"
									/>
								)}
							</span>
						</span>
					)}
					{app.platform && (
						<span className="absolute top-1.5 right-1.5 inline-flex h-5.5 max-w-[calc(50%-0.75rem)] flex-row items-center truncate rounded-chip bg-surface/90 px-2 text-[11px] font-medium text-fg-soft shadow-(--shadow-overlay) ring-1 ring-line-overlay ring-inset backdrop-blur-sm">
							{platformName(app.platform)}
						</span>
					)}
					{details && (
						<span
							aria-hidden="true"
							className="absolute inset-x-0 bottom-0 flex flex-row items-center gap-2 bg-linear-to-t from-canvas/95 to-transparent px-2.5 pt-7 pb-2 text-xs text-fg-soft opacity-0 transition-opacity duration-150 ease-out-quint group-focus-within:opacity-100 group-hover:opacity-100 empty:hidden"
						>
							{details}
						</span>
					)}
					{percent !== undefined && (
						<span className="absolute inset-x-0 bottom-0 h-1 bg-track">
							<span
								className="block h-full origin-left bg-progress transition-transform duration-300 ease-out-quint"
								style={{ transform: `scaleX(${percent / 100})` }}
							/>
						</span>
					)}
				</Link>
				{onLaunch && !selecting && (
					<button
						type="button"
						data-controller-skip
						onClick={onLaunch}
						className="absolute right-2 bottom-2 inline-flex h-8 translate-y-1 cursor-pointer flex-row items-center gap-1 rounded-button border-(length:--button-border-width) border-button-primary-border bg-button-primary pr-3 pl-2.5 text-[13px] text-button-primary-fg opacity-0 shadow-(--shadow-overlay) transition-[opacity,translate,scale,background-color] duration-150 ease-out-quint type-button outline-none active:scale-97 group-focus-within:translate-y-0 group-focus-within:opacity-100 group-hover:translate-y-0 group-hover:opacity-100 hover:bg-button-primary-hover focus-visible:ring-2 focus-visible:ring-focus/60"
					>
						<RiPlayFill className="size-4" />
						{t("version.launch")}
					</button>
				)}
				{onFavourite && !selecting && (
					<button
						type="button"
						aria-pressed={favourite}
						aria-label={t("favourites.star", { name: app.name })}
						title={favourite ? t("favourites.remove") : t("favourites.add")}
						onClick={onFavourite}
						className={`absolute bottom-2 left-2 inline-flex size-8 cursor-pointer items-center justify-center rounded-button bg-surface/90 shadow-(--shadow-overlay) ring-1 ring-line-overlay backdrop-blur-sm transition-[opacity,color,scale] duration-150 ease-out-quint outline-none ring-inset hover:text-fg-strong active:scale-97 focus-visible:ring-2 focus-visible:ring-focus/60 ${
							favourite
								? "text-highlight"
								: "text-fg-soft opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
						}`}
					>
						{favourite ? (
							<RiStarFill className="size-4" />
						) : (
							<RiStarLine className="size-4" />
						)}
					</button>
				)}
			</div>
			<Link
				to={href}
				onClickCapture={onClick}
				tabIndex={-1}
				className="flex min-w-0 flex-col gap-px px-0.5 outline-none"
			>
				<span className="flex min-w-0 flex-row items-baseline justify-between gap-2">
					<span className="truncate text-sm font-medium text-fg">
						<Highlighted name={app.name} query={query} />
					</span>
					{note && (
						<span className="shrink-0 text-xs text-fg-faint">{note}</span>
					)}
				</span>
				{sub && <span className="truncate text-xs text-fg-faint">{sub}</span>}
			</Link>
		</div>
	);
};

/** The room a card without a line under its name takes, for LazyCardGrid. */
const CardSpace = ({ ref }: { ref?: Ref<HTMLDivElement> }) => (
	<div ref={ref} className="flex min-w-0 flex-col gap-2">
		<div className="aspect-app-card w-full" />
		<span className="text-sm">&nbsp;</span>
	</div>
);

/**
 * Cards in as many columns as fit, each at least 13rem and wider in a large
 * window (up to 20rem; past that, more columns), so a maximized launcher
 * shows bigger art rather than more empty columns. `--card-min` sets another
 * least width.
 */
const CardGrid = ({
	children,
	className = "",
	style,
	ref,
}: {
	children: ReactNode;
	className?: string;
	style?: CSSProperties;
	ref?: Ref<HTMLDivElement>;
}) => (
	<div
		ref={ref}
		style={style}
		className={`grid grid-cols-[repeat(auto-fill,minmax(var(--card-min,clamp(13rem,15cqi,20rem)),1fr))] gap-x-3 gap-y-4 @min-[80rem]:gap-x-4 @min-[80rem]:gap-y-5 ${className}`}
	>
		{children}
	</div>
);

export { Badge, CardGrid, CardSpace, GameCard };
