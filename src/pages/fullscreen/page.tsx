import { RiCompass3Line, RiGamepadLine, RiSearchLine } from "@remixicon/react";
import {
	type CSSProperties,
	type Ref,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useTranslations } from "use-intl";
import { Link } from "wouter";
import { useLibraryGames } from "#components/providers/libraryGames.js";
import { useRegistry } from "#components/providers/registry.js";
import { useFullscreenSettings } from "#components/settings/fullscreen.js";
import { Badge } from "#components/shell/card.js";
import {
	FullscreenFrame,
	fullscreenHref,
} from "#components/shell/fullscreen.js";
import { usePlayTime, useTimeAgo } from "#components/shell/games.js";
import { LazyCardGrid, LazyCards } from "#components/shell/lazyGrid.js";
import { fullscreenMemory } from "#components/shell/memory.js";
import { EmptyState } from "#components/shell/page.js";
import SearchField from "#components/shell/search.js";
import { buttonClass } from "#components/ui/button.js";
import SmallImage from "#components/ui/smallImage.js";
import { PHASE_KEYS } from "#lib/download/work.js";
import {
	hostOsName,
	hostVariants,
	openingInstance,
} from "#lib/instance/variants.js";
import { sortCatalog, sortLibrary } from "#lib/library/catalog.js";
import { type CatalogGame, preferredOffer } from "#lib/library/groups.js";
import { matchesQuery } from "#lib/library/search.js";
import type { AppDetails } from "#schema/registry.js";

// The least width of a cover; as many as fit are in a row
const COVERS = {
	small: "clamp(11rem, 12cqi, 18rem)",
	medium: "clamp(14rem, 17cqi, 26rem)",
	large: "clamp(18rem, 24cqi, 36rem)",
};

const Cover = ({ app, dim }: { app: AppDetails; dim: boolean }) => {
	const [failed, setFailed] = useState<string>();
	const { card } = app.assets;
	return !card || failed === card ? (
		<span className="flex aspect-app-card w-full items-center justify-center bg-(image:--art-fallback) text-fg-faint">
			<RiGamepadLine className="size-12" />
		</span>
	) : (
		<SmallImage
			src={card}
			alt=""
			loading="lazy"
			decoding="async"
			onFail={() => setFailed(card)}
			className={`aspect-app-card w-full bg-(image:--art-fallback) object-cover ${dim ? "brightness-70 grayscale-85" : ""}`}
		/>
	);
};

const NAME = "truncate text-base font-medium text-fg";
const STATUS = "truncate text-sm text-fg-subtle tabular-nums";

/** The room a cover with its two lines takes. */
const CoverSpace = ({ ref }: { ref?: Ref<HTMLDivElement> }) => (
	<div ref={ref} className="flex min-w-0 flex-col gap-2 pb-2">
		<div className="aspect-app-card w-full" />
		<span className="flex flex-col">
			<span className={NAME}>&nbsp;</span>
			<span className={STATUS}>&nbsp;</span>
		</span>
	</div>
);

/**
 * The library for a couch: its games as large covers, and the ones that can
 * be downloaded. One game of several registries is one cover, as in Browse.
 */
const Fullscreen = () => {
	const t = useTranslations();
	const timeAgo = useTimeAgo();
	const playTime = usePlayTime();
	const settings = useFullscreenSettings();
	const { catalog } = useRegistry();
	const {
		games,
		byApp,
		downloads,
		isPlaying,
		isStarting,
		isInstalled,
		loading,
	} = useLibraryGames();
	const [tab, setTab] = useState(fullscreenMemory.tab);
	const [query, setQuery] = useState(fullscreenMemory.query);
	const [picked, setPicked] = useState(fullscreenMemory.game);
	const scroller = useRef<HTMLDivElement>(null);

	// What this machine can run, worked out once per registry change
	const playable = useMemo(
		() =>
			new Set(
				catalog.flatMap(({ offers }) =>
					offers
						.filter(({ app }) =>
							app.instances.some(
								(instance) =>
									!instance.hidden && hostVariants(app, instance).length > 0,
							),
						)
						.map(({ app }) => app.id),
				),
			),
		[catalog],
	);
	// The games of the open list. Those of the registries leave out what has
	// no version to open.
	const all = useMemo<CatalogGame[]>(() => {
		const listed = catalog.flatMap((game) => {
			const offers = game.offers.filter(
				({ app }) => byApp.has(app.id) || openingInstance(app),
			);
			return offers.length ? [{ ...game, offers }] : [];
		});
		if (tab === "browse")
			return listed.filter(({ offers }) =>
				offers.every(({ app }) => !byApp.has(app.id)),
			);
		const gameOf = new Map(
			listed.flatMap((game) => game.offers.map(({ app }) => [app.id, game])),
		);
		const owned = sortLibrary(games, settings.sort).map(
			({ app }) =>
				gameOf.get(app.id) ?? {
					// The player's own game, or one no registry lists any more
					key: `id:${app.id}`,
					id: app.id,
					name: app.name,
					offers: [{ registryId: "", registryName: "", app }],
				},
		);
		// Where the first of its copies is
		return [...new Map(owned.map((game) => [game.key, game])).values()];
	}, [tab, games, catalog, byApp, settings.sort]);
	const shown = useMemo(() => {
		const found = all.filter(({ offers }) =>
			offers.some(({ app }) => matchesQuery(app.name, query)),
		);
		return tab === "browse" ? sortCatalog(found, "name", query) : found;
	}, [all, tab, query]);

	const offerOf = ({ offers }: CatalogGame) =>
		preferredOffer(offers, {
			isPlaying,
			isInstalled,
			byApp,
			downloads,
			playable,
		}).app;
	const current = shown.find(({ key }) => key === picked) ?? shown[0];

	useEffect(() => {
		Object.assign(fullscreenMemory, { tab, query, game: picked });
	}, [tab, query, picked]);

	// The list where it was left, with the focus on its game: what a
	// controller or the arrows go on from
	const filled = !loading && all.length > 0;
	useLayoutEffect(() => {
		if (filled && scroller.current)
			scroller.current.scrollTop = fullscreenMemory.scroll;
	}, [filled]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: once a list fills, not with each pick
	useEffect(() => {
		if (!filled) return;
		// Once the covers at that place are there
		const frame = requestAnimationFrame(() => {
			if (document.querySelector("dialog[open]")) return;
			const covers = [
				...(scroller.current?.querySelectorAll<HTMLElement>("[data-game]") ??
					[]),
			];
			const cover =
				covers.find(({ dataset }) => dataset.game === picked) ?? covers[0];
			cover?.focus({ preventScroll: true });
			cover?.scrollIntoView({ block: "nearest" });
		});
		return () => cancelAnimationFrame(frame);
	}, [filled, tab]);

	const open = (next: typeof tab) => {
		if (next === tab) return;
		fullscreenMemory.scroll = 0;
		if (scroller.current) scroller.current.scrollTop = 0;
		setPicked(undefined);
		setTab(next);
	};

	const statusOf = (app: AppDetails): string => {
		const { id } = app;
		if (isPlaying(id)) return t("library.playing_now");
		if (isStarting(id)) return t("version.starting");
		const download = downloads.get(id);
		if (download) {
			const doing = download.phase
				? t(PHASE_KEYS[download.phase])
				: t("version.status.downloading");
			return download.percent === undefined
				? doing
				: `${doing} · ${download.percent}%`;
		}
		const game = byApp.get(id);
		if (!game && !playable.has(id))
			return t("version.unavailable", { os: hostOsName() });
		if (!isInstalled(id)) return t("library.status.not_installed");
		return [
			playTime(game?.playedSeconds),
			game?.lastLaunched
				? t("library.played", { when: timeAgo(game.lastLaunched) })
				: t("library.never_played"),
		]
			.filter(Boolean)
			.join(" · ");
	};

	const card = (game: CatalogGame) => {
		const app = offerOf(game);
		const instanceId =
			byApp.get(app.id)?.instanceId ?? openingInstance(app)?.version ?? "";
		const percent = downloads.get(app.id)?.percent;
		const status = [
			statusOf(app),
			tab === "browse" &&
				game.offers.length > 1 &&
				t("browse.registries", { count: game.offers.length }),
		]
			.filter(Boolean)
			.join(" · ");
		return (
			<Link
				key={game.key}
				to={fullscreenHref(app.id, instanceId)}
				data-game={game.key}
				data-focus-first={game === current ? "" : undefined}
				aria-label={`${app.name}, ${status}`}
				onFocus={() => setPicked(game.key)}
				className="group flex min-w-0 cursor-pointer flex-col gap-2 rounded-app-card pb-2 outline-0 outline-offset-4 outline-focus focus-visible:outline-4"
			>
				<span className="relative block overflow-hidden rounded-app-card">
					<Cover app={app} dim={!byApp.has(app.id) && !playable.has(app.id)} />
					<span className="pointer-events-none absolute inset-0 rounded-app-card ring-1 ring-line ring-inset group-hover:ring-2 group-hover:ring-line-bright" />
					{isPlaying(app.id) && (
						<Badge strong>{t("library.status.playing")}</Badge>
					)}
					{percent !== undefined && (
						<span className="absolute inset-x-0 bottom-0 h-2 bg-track">
							<span
								className="block h-full origin-left bg-progress"
								style={{ transform: `scaleX(${percent / 100})` }}
							/>
						</span>
					)}
				</span>
				<span className="flex min-w-0 flex-col px-0.5">
					<span className={NAME}>{app.name}</span>
					<span className={STATUS}>{status}</span>
				</span>
			</Link>
		);
	};

	const tabs = [
		{ value: "library" as const, label: t("nav.library") },
		{ value: "browse" as const, label: t("fullscreen.more") },
	];

	return (
		<FullscreenFrame
			background={current && offerOf(current).assets.background}
			action={t("fullscreen.open")}
			sections={t("fullscreen.sections")}
			search={filled}
			scrollRef={scroller}
			onScroll={(top) => {
				fullscreenMemory.scroll = top;
			}}
			head={
				<>
					{tabs.map(({ value, label }) => (
						<button
							key={value}
							type="button"
							data-section
							aria-current={tab === value ? "page" : undefined}
							onClick={() => open(value)}
							className={`type-heading cursor-pointer rounded-button px-4 py-1.5 text-xl outline-none focus-visible:ring-2 focus-visible:ring-focus/60 ${tab === value ? "bg-tint-strong text-fg-strong" : "text-fg-subtle hover:text-fg"}`}
						>
							{label}
						</button>
					))}
					{filled && (
						<SearchField
							value={query}
							onChange={setQuery}
							placeholder={t("fullscreen.search")}
							shortcut
							className="ml-auto w-72"
						/>
					)}
				</>
			}
		>
			<h1 className="sr-only">
				{tabs.find(({ value }) => value === tab)?.label}
			</h1>
			{loading ? null : !filled ? (
				<EmptyState
					icon={<RiGamepadLine />}
					header={
						tab === "library"
							? t("library.empty.header")
							: t("fullscreen.nothing")
					}
				>
					{tab === "library" && (
						<button
							type="button"
							data-focus-first
							className={buttonClass("primary", "lg")}
							onClick={() => open("browse")}
						>
							<RiCompass3Line />
							{t("fullscreen.more")}
						</button>
					)}
				</EmptyState>
			) : shown.length ? (
				<div
					className="px-12 pt-3 pb-10"
					style={{ "--card-min": COVERS[settings.covers] } as CSSProperties}
				>
					<LazyCards space={CoverSpace}>
						<LazyCardGrid items={shown}>{card}</LazyCardGrid>
					</LazyCards>
				</div>
			) : (
				<EmptyState
					icon={<RiSearchLine />}
					header={t("fullscreen.not_found", { query })}
				/>
			)}
		</FullscreenFrame>
	);
};

export default Fullscreen;
