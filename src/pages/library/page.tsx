import {
	RiAddLine,
	RiCheckboxMultipleLine,
	RiCheckLine,
	RiCompass3Line,
	RiDeleteBinLine,
	RiFullscreenLine,
	RiGamepadLine,
	RiHistoryLine,
	RiMoreLine,
	RiPlayFill,
	RiRefreshLine,
	RiSearchLine,
	RiSettings3Line,
	RiStarLine,
} from "@remixicon/react";
import { type ReactNode, useCallback, useEffect, useId, useState } from "react";
import { useTranslations } from "use-intl";
import { Link, Redirect, useLocation } from "wouter";
import { openCollectionDelete } from "#components/dialogs/collections.js";
import { openOwnGame } from "#components/dialogs/ownGame.js";
import PlayHistoryDialog, {
	openPlayHistory,
} from "#components/dialogs/playHistory.js";
import { useLibrary } from "#components/providers/library.js";
import { useLibraryGames } from "#components/providers/libraryGames.js";
import { useDeepLinks } from "#components/providers/links.js";
import { useRegistry } from "#components/providers/registry.js";
import { useUpdates } from "#components/providers/updates.js";
import { Badge, CardGrid, GameCard } from "#components/shell/card.js";
import CollectionFilters, {
	FAVOURITES,
	INSTALLED,
	UPDATES,
} from "#components/shell/collections.js";
import { FULLSCREEN, hasFullscreen } from "#components/shell/fullscreen.js";
import useGameMenu from "#components/shell/gameMenu.js";
import { gameHref, usePlayTime, useTimeAgo } from "#components/shell/games.js";
import browseMemory, { libraryMemory } from "#components/shell/memory.js";
import { EmptyState, PageHead, ShellPage } from "#components/shell/page.js";
import SearchField from "#components/shell/search.js";
import SelectionBar from "#components/shell/selection.js";
import useShelf from "#components/shell/shelf.js";
import useFolderSizes from "#components/shell/sizes.js";
import UnlistedGames from "#components/shell/unlisted.js";
import Button, { buttonClass } from "#components/ui/button.js";
import { useContextMenu } from "#components/ui/contextMenu.js";
import AppLogo from "#components/ui/logo.js";
import Select from "#components/ui/select.js";
import { TabList, tabPanel } from "#components/ui/tabs.js";
import { useTagLabel } from "#components/ui/tags.js";
import BRAND from "#lib/core/brand.js";
import { bytesToSize } from "#lib/core/utils.js";
import { PHASE_KEYS } from "#lib/download/work.js";
import { newerVersion } from "#lib/instance/upgrade.js";
import {
	gameSize,
	type LibraryGame,
	type LibrarySort,
	matchesGame,
	sortLibrary,
} from "#lib/library/catalog.js";
import { registryLabels } from "#lib/library/groups.js";
import { newsFeed } from "#lib/library/news.js";
import { canAddGames, isOwnGame } from "#lib/library/own.js";
import {
	isForPlatform,
	pickPlatforms,
	platformName,
	samePlatform,
} from "#lib/library/platforms.js";
import { shownVersion } from "#lib/library/renamed.js";
import { matchesQuery } from "#lib/library/search.js";
import { favouritesFirst } from "#lib/library/shelf.js";
import { unlistedEntries } from "#lib/library/unlisted.js";
import {
	getLibrarySort,
	getLibraryView,
	setLibrarySort,
	setLibraryView,
} from "#lib/settings/preferences.js";
import LibraryNews from "#pages/library/news.js";

const Section = ({
	title,
	count,
	children,
}: {
	title: ReactNode;
	count: number;
	children: ReactNode;
}) => (
	<section className="flex flex-col gap-2.5">
		<div className="flex flex-row items-baseline gap-2.5">
			<h2 className="type-heading text-base text-fg-strong">{title}</h2>
			<span className="text-[13px] text-fg-faint tabular-nums">{count}</span>
		</div>
		<CardGrid>{children}</CardGrid>
	</section>
);

/** The installed games, the last played one first and large. */
const Library = () => {
	const t = useTranslations();
	const {
		games,
		tools,
		downloads,
		isPlaying,
		isStarting,
		isInstalled,
		loading,
	} = useLibraryGames();
	const { apps, toolOf, catalog, isUnlisted } = useRegistry();
	const { entries, appSettings } = useLibrary();
	const { requestLaunch } = useDeepLinks();
	const [, setLocation] = useLocation();
	const timeAgo = useTimeAgo();
	const playTime = usePlayTime();
	const { updates } = useUpdates();
	const [query, setQuery] = useState("");
	const [sort, setSort] = useState<LibrarySort>("played");
	const [{ filter, platform }, setView] = useState({ ...libraryMemory });
	const { collections, isFavourite, isIn, toggleFavourite } = useShelf();
	const menu = useContextMenu();
	const gameMenu = useGameMenu();
	const tagLabel = useTagLabel();
	const [tab, setTab] = useState(libraryMemory.tab);
	const tabs = useId();
	const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
	const clearSelected = useCallback(() => setSelected(new Set()), []);
	const toggleSelected = (appId: string) => {
		const next = new Set(selected);
		if (!next.delete(appId)) next.add(appId);
		setSelected(next);
	};

	useEffect(() => {
		getLibrarySort().then(setSort);
		if (libraryMemory.read) return;
		getLibraryView()
			.then((saved) => {
				Object.assign(libraryMemory, saved, { read: true });
				setView({ ...libraryMemory });
			})
			.catch((err) => console.warn("Reading the filters failed:", err));
	}, []);
	const narrow = (change: { filter?: string; platform?: string }) => {
		Object.assign(libraryMemory, change);
		setView({ ...libraryMemory });
		setLibraryView(libraryMemory).catch(() => {});
	};
	// Measured only when they are asked for
	const sizes = useFolderSizes(
		sort === "size" && !loading
			? [...games, ...tools].flatMap((game) =>
					game.entries.map((entry) => entry.installPath),
				)
			: [],
	);

	// Only the library layout has one
	if (BRAND.layout !== "library") return <Redirect to="~/apps" />;
	// The frame stands from the start, so the window is never blank
	if (loading)
		return (
			<ShellPage page="library">
				<PageHead title={t("nav.library")} />
			</ShellPage>
		);

	// The same game installed from two registries
	const labels = registryLabels(
		catalog,
		games.map((game) => game.app.id),
	);
	const searching = !!query.trim();
	// The platforms of the games in it, to show one
	const platforms = pickPlatforms(games.map((game) => game.app));
	const listedPlatform =
		platforms.find((listed) => samePlatform(listed, platform)) ?? "";
	// A deleted collection filters nothing
	const shelf =
		[INSTALLED, UPDATES, FAVOURITES].includes(filter) ||
		collections.some(({ id }) => id === filter)
			? filter
			: "";
	const openCollection = collections.find(({ id }) => id === shelf);
	const isOutdated = ({ app }: LibraryGame) =>
		updates.some((update) => update.appId === app.id);
	const inFilter = (game: LibraryGame) => {
		const { id } = game.app;
		if (!shelf) return true;
		if (shelf === INSTALLED) return isInstalled(id);
		if (shelf === UPDATES) return isOutdated(game);
		return shelf === FAVOURITES ? isFavourite(id) : isIn(shelf, id);
	};
	const inLibrary = [...games, ...tools];
	// One uninstalled meanwhile is no longer selected
	const selection = inLibrary.filter(({ app }) => selected.has(app.id));
	// What no registry lists has no platform, and is in no collection
	const unlisted = unlistedEntries(apps, entries);
	const shownUnlisted =
		listedPlatform || (shelf && shelf !== INSTALLED)
			? []
			: unlisted.filter((entry) => matchesQuery(entry.appName, query));
	const shown = games.filter(
		(game) =>
			inFilter(game) &&
			matchesGame(game.app, query, tagLabel) &&
			isForPlatform(game.app.platform, listedPlatform),
	);
	// The tools in it, apart: those opening the platform shown, if one is
	const shownTools = tools.filter(
		(game) =>
			inFilter(game) &&
			matchesGame(game.app, query, tagLabel) &&
			(!listedPlatform ||
				(toolOf(game.app.id)?.platforms ?? []).some((listed) =>
					samePlatform(listed, listedPlatform),
				)),
	);
	const nothing = shown.length + shownTools.length + shownUnlisted.length === 0;
	// An installed game that moves to another folder stays with the installed
	const isDownloading = ({ app }: LibraryGame) =>
		downloads.has(app.id) && !downloads.get(app.id)?.moving;
	const downloading = shown.filter(isDownloading);
	const rest = favouritesFirst(
		sortLibrary(
			shown.filter((game) => !isDownloading(game)),
			sort,
			sizes,
		),
		(game) => isFavourite(game.app.id),
	);
	// A download that was stopped before it finished
	const installed = rest.filter((game) => isInstalled(game.app.id));
	const unfinished = rest.filter((game) => !isInstalled(game.app.id));
	// The game being played, or else the last one played
	const lastPlayed = sortLibrary(games, "played").filter(
		(game) => game.lastLaunched,
	);
	const hero =
		searching || listedPlatform || shelf
			? undefined
			: (games.find((game) => isPlaying(game.app.id)) ?? lastPlayed[0]);
	// The ones played before it, beside it
	const recent = lastPlayed
		.filter((game) => game !== hero && isInstalled(game.app.id))
		.slice(0, 2);

	const card = (game: LibraryGame) => {
		const appId = game.app.id;
		const download = downloads.get(appId);
		const playing = isPlaying(appId);
		const ready = isInstalled(appId);
		const registry = labels.get(appId);
		const outdated = isOutdated(game);
		const size = sort === "size" ? gameSize(game, sizes) : 0;
		const played = playTime(game.playedSeconds);
		const status = playing
			? t("library.playing_now")
			: download
				? download.moving
					? t("version.status.moving")
					: download.phase
						? t(PHASE_KEYS[download.phase])
						: t("version.status.downloading")
				: !ready
					? t("library.status.not_installed")
					: game.lastLaunched
						? t("library.played", { when: timeAgo(game.lastLaunched) })
						: t("library.never_played");
		return (
			<GameCard
				key={appId}
				app={game.app}
				href={gameHref(game.app, game)}
				query={searching ? query : ""}
				percent={download?.percent}
				badge={
					playing ? (
						<Badge strong>{t("library.status.playing")}</Badge>
					) : download ? (
						<Badge>
							{download.phase && download.percent === undefined
								? t(PHASE_KEYS[download.phase])
								: download.queued || download.percent === undefined
									? t("library.status.queued")
									: `${download.percent}%`}
						</Badge>
					) : isStarting(appId) ? (
						<Badge strong>{t("version.starting")}</Badge>
					) : outdated ? (
						<Badge>
							<RiRefreshLine />
							{t("version.update")}
						</Badge>
					) : ready && newerVersion(game.app, entries, isUnlisted) ? (
						<Badge>{t("version.newer_available")}</Badge>
					) : undefined
				}
				sub={[registry, size ? bytesToSize(size) : ready && played, status]
					.filter(Boolean)
					.join(" · ")}
				onLaunch={
					playing || download || !ready || isStarting(appId)
						? undefined
						: () => requestLaunch(appId, game.instanceId)
				}
				favourite={isFavourite(appId)}
				onFavourite={() => toggleFavourite(appId)}
				selected={selection.length ? selected.has(appId) : undefined}
				onSelect={() => toggleSelected(appId)}
				onContextMenu={menu(() =>
					gameMenu(game.app, {
						extra: [
							{
								label: selected.has(appId)
									? t("selection.deselect")
									: t("selection.select"),
								icon: RiCheckboxMultipleLine,
								onSelect: () => toggleSelected(appId),
							},
						],
					}),
				)}
			/>
		);
	};

	const feed = newsFeed(
		inLibrary.map(({ app }) => app),
		(appId) => appSettings[appId]?.newsSeen,
	);
	const unread = feed.filter(({ unseen }) => unseen).length;
	const tabList = feed.length > 0 && (
		<TabList
			base={tabs}
			label={t("nav.library")}
			value={tab}
			onChange={(next) => {
				libraryMemory.tab = next;
				setTab(next);
			}}
			tabs={[
				{ id: "games", label: t("library.tabs.games") },
				{
					id: "news",
					label: t("news.title"),
					badge: unread || undefined,
				},
			]}
			className="px-6"
		/>
	);
	if (tab === "news" && feed.length > 0)
		return (
			<ShellPage page="library">
				<PageHead title={t("nav.library")}>{tabList}</PageHead>
				<div {...tabPanel(tabs, tab)}>
					<LibraryNews feed={feed} games={inLibrary} />
				</div>
			</ShellPage>
		);

	const sortOptions: { value: LibrarySort; label: string }[] = [
		{ value: "played", label: t("library.sort.played") },
		{ value: "time", label: t("library.sort.time") },
		{ value: "name", label: t("library.sort.name") },
		{ value: "added", label: t("library.sort.added") },
		{ value: "size", label: t("library.sort.size") },
	];

	return (
		<ShellPage page="library">
			<PlayHistoryDialog />
			<PageHead
				title={t("nav.library")}
				count={games.length}
				actions={
					<>
						{games.length > 0 && (
							<SearchField
								value={query}
								onChange={setQuery}
								placeholder={t("library.search")}
								shortcut
								className="w-56 @4xl:w-72"
							/>
						)}
						{games.length > 0 && (
							<Select
								value={sort}
								options={sortOptions}
								onChange={(value) => {
									setSort(value);
									setLibrarySort(value).catch(() => {});
								}}
								aria-label={t("library.sort.label")}
								className="w-48 min-w-28"
							/>
						)}
						{canAddGames && (
							<Button
								size="icon"
								title={t("library.own.title")}
								aria-label={t("library.own.title")}
								onClick={() => openOwnGame()}
							>
								<RiAddLine />
							</Button>
						)}
						{games.length > 0 && (
							<Button
								variant="ghost"
								size="icon"
								title={t("version.actions.more")}
								aria-label={t("version.actions.more")}
								aria-haspopup="menu"
								onClick={menu([
									{
										label: t("history.title"),
										icon: RiHistoryLine,
										onSelect: openPlayHistory,
									},
									...(hasFullscreen
										? [
												{
													label: t("fullscreen.enter"),
													icon: RiFullscreenLine,
													hint: "F11",
													onSelect: () => setLocation(`~${FULLSCREEN}`),
												},
											]
										: []),
								])}
							>
								<RiMoreLine />
							</Button>
						)}
					</>
				}
			>
				{tabList}
				{/* Collections outlive their games, and are deleted from here */}
				{inLibrary.length + collections.length > 0 && (
					<CollectionFilters
						value={shelf}
						installed={
							inLibrary.filter(({ app }) => isInstalled(app.id)).length +
							unlisted.length
						}
						updates={inLibrary.filter(isOutdated).length}
						onChange={(next) => narrow({ filter: next })}
					>
						{games.length > 0 && platforms.length > 0 && (
							<Select
								value={listedPlatform}
								options={[
									{ value: "", label: t("browse.filter.any_platform") },
									...platforms.map((listed) => ({
										value: listed,
										label: platformName(listed),
									})),
								]}
								onChange={(value) => narrow({ platform: value })}
								aria-label={t("browse.filter.platform")}
								className="max-w-44 min-w-0 grow basis-28"
							/>
						)}
					</CollectionFilters>
				)}
			</PageHead>
			{inLibrary.length + unlisted.length === 0 && !openCollection ? (
				<EmptyState
					icon={<RiGamepadLine />}
					header={t("library.empty.header")}
					description={t("library.empty.description")}
				>
					<Link to="~/browse" className={buttonClass("primary")}>
						<RiCompass3Line />
						{t("library.empty.browse")}
					</Link>
					{canAddGames && (
						<Button onClick={() => openOwnGame()}>
							<RiAddLine />
							{t("library.own.title")}
						</Button>
					)}
				</EmptyState>
			) : nothing &&
				!searching &&
				listedPlatform &&
				inLibrary.some(inFilter) ? (
				<EmptyState
					icon={<RiGamepadLine />}
					header={t("library.platform_empty")}
				>
					<Button onClick={() => narrow({ platform: "" })}>
						{t("library.show_all")}
					</Button>
				</EmptyState>
			) : nothing && !searching && shelf === UPDATES ? (
				<EmptyState icon={<RiCheckLine />} header={t("library.updates_empty")}>
					<Button onClick={() => narrow({ filter: "" })}>
						{t("library.show_all")}
					</Button>
				</EmptyState>
			) : nothing && !searching && shelf === INSTALLED ? (
				<EmptyState icon={<RiGamepadLine />} header={t("library.empty.header")}>
					<Button onClick={() => narrow({ filter: "", platform: "" })}>
						{t("library.show_all")}
					</Button>
				</EmptyState>
			) : nothing && !searching ? (
				<EmptyState
					icon={<RiStarLine />}
					header={t("collections.empty.header")}
					description={
						shelf === FAVOURITES
							? t("favourites.empty")
							: t("collections.empty.description")
					}
				>
					{openCollection && !listedPlatform && (
						<Button onClick={openCollectionDelete}>
							<RiDeleteBinLine />
							{t("collections.delete")}
						</Button>
					)}
				</EmptyState>
			) : nothing ? (
				<EmptyState
					icon={<RiSearchLine />}
					header={t("library.search_empty.header", { query: query.trim() })}
				>
					<button
						type="button"
						className={buttonClass("secondary")}
						onClick={() => setQuery("")}
					>
						{t("browse.search.clear")}
					</button>
					<button
						type="button"
						className={buttonClass("primary")}
						onClick={() => {
							browseMemory.query = query;
							setLocation("~/browse");
						}}
					>
						<RiCompass3Line />
						{t("library.search_empty.browse")}
					</button>
				</EmptyState>
			) : (
				<div className="flex flex-col gap-6 pt-5 pr-10 pb-16 pl-6">
					{hero && (
						<div className="flex shrink-0 flex-row gap-3">
							<Hero
								game={hero}
								registry={labels.get(hero.app.id)}
								playing={isPlaying(hero.app.id)}
								starting={isStarting(hero.app.id)}
							/>
							{recent.length > 0 && (
								<ul
									aria-label={t("library.recent")}
									className="hidden w-72 shrink-0 flex-col gap-3 @min-[56rem]:flex @min-[80rem]:w-88"
								>
									{recent.map((game) => (
										<RecentGame
											key={game.app.id}
											game={game}
											busy={
												isPlaying(game.app.id) ||
												isStarting(game.app.id) ||
												downloads.has(game.app.id)
											}
										/>
									))}
								</ul>
							)}
						</div>
					)}
					{downloading.length > 0 && (
						<Section
							title={t("version.status.downloading")}
							count={downloading.length}
						>
							{downloading.map(card)}
						</Section>
					)}
					{installed.length > 0 && (
						<Section title={t("library.installed")} count={installed.length}>
							{installed.map(card)}
						</Section>
					)}
					{unfinished.length > 0 && (
						<Section
							title={t("library.not_installed")}
							count={unfinished.length}
						>
							{unfinished.map(card)}
						</Section>
					)}
					{shownTools.length > 0 && (
						<Section title={t("tools.title")} count={shownTools.length}>
							{shownTools.map(card)}
						</Section>
					)}
					{shownUnlisted.length > 0 && (
						<UnlistedGames entries={shownUnlisted} />
					)}
				</div>
			)}
			{selection.length > 0 && (
				<SelectionBar games={selection} onClear={clearSelected} />
			)}
		</ShellPage>
	);
};

/** The last played game, large, with its Launch button. */
const Hero = ({
	game,
	registry,
	playing,
	starting,
}: {
	game: LibraryGame;
	// Its registry's name, when another registry's copy is there too
	registry?: string;
	playing: boolean;
	starting: boolean;
}) => {
	const t = useTranslations();
	const { requestLaunch } = useDeepLinks();
	const menu = useContextMenu();
	const gameMenu = useGameMenu();
	const played = usePlayTime()(game.playedSeconds);
	const href = gameHref(game.app, game);
	const instance = game.app.instances.find(
		(item) => item.version === game.instanceId,
	);
	const versionLabel = isOwnGame(game.app.id)
		? t("library.own.label")
		: t("version.label", {
				version: instance ? shownVersion(instance) : game.instanceId,
			});
	// The art that failed to load: the fallback behind it shows instead
	const [failed, setFailed] = useState<string>();
	const background = game.app.assets.background;

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: a right-click menu; the Menu key opens it from the hero's buttons, which it bubbles from
		<section
			onContextMenu={menu(() => gameMenu(game.app))}
			className="relative h-40 min-w-0 grow overflow-hidden rounded-hero bg-(image:--art-fallback) shadow-(--shadow-card) @max-[40rem]:h-16"
		>
			{background && failed !== background && (
				<img
					src={background}
					alt=""
					onError={() => setFailed(background)}
					className="absolute inset-0 size-full object-cover object-[center_30%]"
				/>
			)}
			<span className="absolute inset-0 bg-linear-to-r from-canvas/85 via-canvas/40 via-45% to-transparent to-70%" />
			<span className="pointer-events-none absolute inset-0 rounded-hero ring-1 ring-line ring-inset" />
			{/* In a narrow window only its name and button are left */}
			<div className="absolute inset-x-5 bottom-4.5 flex flex-row items-end justify-between gap-6 @max-[40rem]:inset-y-0 @max-[40rem]:right-3 @max-[40rem]:left-4 @max-[40rem]:items-center">
				<div className="flex min-w-0 flex-col gap-1">
					<span className="text-[13px] text-fg-muted @max-[40rem]:hidden">
						{playing ? t("library.playing_now") : t("library.continue")}
					</span>
					<h2 className="line-clamp-2 type-heading text-2xl leading-tight text-fg-strong @max-[40rem]:line-clamp-1 @max-[40rem]:text-base">
						{game.app.name}
					</h2>
					<span className="truncate text-[13px] text-fg-subtle tabular-nums @max-[40rem]:hidden">
						{registry && `${registry} · `}
						{instance?.name
							? `${instance.name}, ${versionLabel}`
							: versionLabel}
						{played && ` · ${t("library.play_time", { time: played })}`}
					</span>
				</div>
				<div data-focus-first className="flex shrink-0 flex-row gap-2">
					{playing ? (
						<Link to={href} className={buttonClass("secondary", "lg")}>
							{t("common.open")}
						</Link>
					) : (
						<button
							type="button"
							className={buttonClass(
								"primary",
								"lg",
								"shadow-(--shadow-overlay)",
							)}
							disabled={starting}
							onClick={() => requestLaunch(game.app.id, game.instanceId)}
						>
							<RiPlayFill />
							{starting ? t("version.starting") : t("version.launch")}
						</button>
					)}
					<Link
						to={`${href}/settings`}
						title={t("version.actions.settings")}
						aria-label={t("version.actions.settings")}
						className="flex size-(--button-lg-height) items-center justify-center rounded-icon-button border border-line-overlay bg-surface/85 text-fg-soft shadow-(--shadow-overlay) transition-colors duration-150 ease-out-quint outline-none hover:border-line-hover hover:bg-raised focus-visible:ring-2 focus-visible:ring-focus/60"
					>
						<RiSettings3Line className="size-5" />
					</Link>
				</div>
			</div>
		</section>
	);
};

/**
 * A game played before the last one, beside it: opens it, or launches it. Alone
 * there, it's as tall as the hero, so its logo goes above its name.
 */
const RecentGame = ({ game, busy }: { game: LibraryGame; busy: boolean }) => {
	const t = useTranslations();
	const { requestLaunch } = useDeepLinks();
	const menu = useContextMenu();
	const gameMenu = useGameMenu();
	const timeAgo = useTimeAgo();
	const { app, instanceId, lastLaunched } = game;
	return (
		<li
			onContextMenu={menu(() => gameMenu(app))}
			className="group relative flex min-h-0 flex-1 flex-row items-center gap-3 rounded-card border border-line bg-surface p-2 pr-3 only:flex-col only:items-start only:justify-between only:p-4 shadow-(--shadow-card) transition-colors duration-150 ease-out-quint hover:border-line-hover hover:bg-raised"
		>
			<AppLogo
				src={app.assets.logo}
				cover={app.assets.card}
				name={app.name}
				className="size-12"
			/>
			<Link
				to={gameHref(app, game)}
				className="flex min-w-0 grow flex-col outline-none group-only:w-full group-only:grow-0 group-only:pr-12 after:absolute after:inset-0 after:rounded-card focus-visible:after:ring-2 focus-visible:after:ring-focus/60"
			>
				<span className="truncate text-sm font-medium text-fg">{app.name}</span>
				{lastLaunched && (
					<span className="truncate text-xs text-fg-faint">
						{t("library.played", { when: timeAgo(lastLaunched) })}
					</span>
				)}
			</Link>
			{!busy && (
				<Button
					size="icon"
					className="relative group-only:absolute group-only:right-4 group-only:bottom-4"
					title={t("version.launch")}
					aria-label={t("library.launch_game", { name: app.name })}
					onClick={() => requestLaunch(app.id, instanceId)}
				>
					<RiPlayFill />
				</Button>
			)}
		</li>
	);
};

export default Library;
