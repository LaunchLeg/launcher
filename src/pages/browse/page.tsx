import {
	RiAddLine,
	RiCheckLine,
	RiCloseLine,
	RiComputerLine,
	RiEyeOffLine,
	RiFilter3Line,
	RiPuzzle2Line,
	RiSearchLine,
	RiSparklingLine,
	RiStackLine,
} from "@remixicon/react";
import {
	type ComponentType,
	type CSSProperties,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useTranslations } from "use-intl";
import { Redirect, useLocation, useParams } from "wouter";
import AddRegistryDialog from "#components/dialogs/addRegistry.js";
import { useLibraryGames } from "#components/providers/libraryGames.js";
import { useRegistry } from "#components/providers/registry.js";
import { Badge, CardGrid, GameCard } from "#components/shell/card.js";
import useGameMenu from "#components/shell/gameMenu.js";
import { gameHref, useWithoutBrowse } from "#components/shell/games.js";
import { LazyCardGrid, LazyCards } from "#components/shell/lazyGrid.js";
import browseMemory from "#components/shell/memory.js";
import { RegistryNotices } from "#components/shell/notices.js";
import { EmptyState, PageHead, ShellPage } from "#components/shell/page.js";
import SearchField from "#components/shell/search.js";
import Button from "#components/ui/button.js";
import { useContextMenu } from "#components/ui/contextMenu.js";
import { openDialog } from "#components/ui/dialog.js";
import Select from "#components/ui/select.js";
import { useTagLabel } from "#components/ui/tags.js";
import BRAND from "#lib/core/brand.js";
import { markSeen, useFresh } from "#lib/data/fresh.js";
import { PHASE_KEYS } from "#lib/download/work.js";
import { hostOsName, hostVariants } from "#lib/instance/variants.js";
import {
	type BrowseSort,
	countTags,
	filterCatalog,
	type GameDownload,
	groupByLetter,
	indexLetters,
	offerPasses,
	releaseDate,
	sortCatalog,
	type TagMatch,
} from "#lib/library/catalog.js";
import {
	type CatalogGame,
	groupGames,
	preferredOffer,
} from "#lib/library/groups.js";
import {
	pickPlatforms,
	platformName,
	samePlatform,
} from "#lib/library/platforms.js";
import { matchesQuery } from "#lib/library/search.js";
import { gameTags, sameTag } from "#lib/library/tags.js";
import {
	getBrowsePlatform,
	getBrowseSort,
	setBrowsePlatform,
	setBrowseSort,
} from "#lib/settings/preferences.js";
import { toolApp } from "#lib/tools/core.js";
import CardDetails from "#pages/browse/components/cardDetails.js";
import TagFilter from "#pages/browse/components/tagFilter.js";
import type { ToolDetails } from "#schema/registry.js";

// Up to this many games fit a screen or two: no filters (the search box is
// always there)
const TOOLS_FROM = 9;
// From this many games on, the list is split by letter with a jump index
const LETTERS_FROM = 60;

interface ChipProps {
	label: string;
	// In place of the label in a narrow window
	short?: string;
	icon: ComponentType<{ className?: string }>;
	pressed: boolean;
	onToggle: () => void;
}

// A filter that is on or off.
const Chip = ({ label, short, icon: Icon, pressed, onToggle }: ChipProps) => (
	<button
		type="button"
		aria-pressed={pressed}
		onClick={onToggle}
		title={label}
		aria-label={label}
		className={`inline-flex h-9 shrink-0 cursor-pointer flex-row items-center gap-1.5 rounded-field border px-2.5 text-[13px] whitespace-nowrap transition-colors duration-150 ease-out-quint outline-none focus-visible:ring-2 focus-visible:ring-focus/60 @4xl:px-3 ${
			pressed
				? "border-focus/60 bg-tint-strong text-fg-strong"
				: "border-line-field bg-well text-fg-muted hover:border-line-hover hover:text-fg"
		}`}
	>
		<Icon
			className={`size-4 shrink-0 ${pressed ? "text-highlight" : "text-fg-faint"}`}
		/>
		{short !== undefined && <span className="@4xl:hidden">{short}</span>}
		<span className={short === undefined ? "" : "hidden @4xl:inline"}>
			{label}
		</span>
	</button>
);

/** Every game the registries offer, or one registry's, to find and open. */
const Browse = () => {
	const t = useTranslations();
	const menu = useContextMenu();
	const gameMenu = useGameMenu();
	const tagLabel = useTagLabel();
	const { registryId } = useParams<{ registryId?: string }>();
	const [, navigate] = useLocation();
	const withoutBrowse = useWithoutBrowse();
	const {
		registries,
		apps: allApps,
		catalog,
		tools: allTools,
		loading,
	} = useRegistry();
	const { byApp, downloads, isPlaying, isInstalled } = useLibraryGames();
	const registry = registryId
		? registries.find((r) => r.id === registryId)
		: undefined;
	// A registry with no games is not one to pick, unless it is open
	const listedRegistries = registries.filter(
		(r) => r.apps.length > 0 || r.id === registry?.id,
	);
	// One registry's page lists its own apps, whatever others offer
	const games = useMemo(
		() => (registry ? groupGames([registry]) : catalog),
		[registry, catalog],
	);
	const scrollKey = registry?.id ?? "";
	// The tools, listed after the games: one registry's on its page
	const toolList = useMemo(
		() => (registry ? (registry.tools ?? []) : allTools),
		[registry, allTools],
	);

	const [query, setQueryState] = useState(browseMemory.query);
	const [hideLibrary, setHideLibrary] = useState(browseMemory.hideLibrary);
	const [mods, setMods] = useState(browseMemory.mods);
	const [playable, setPlayable] = useState(browseMemory.playable);
	const [fresh, setFresh] = useState(browseMemory.fresh);
	const freshIds = useFresh();
	const [showFilters, setShowFilters] = useState(false);
	const moreId = useId();
	const [chosenTags, setChosenTags] = useState(browseMemory.tags);
	const [tagMatch, setTagMatchState] = useState(browseMemory.tagMatch);
	const [platform, setPlatform] = useState(browseMemory.platform ?? "");
	const [chosenSort, setSort] = useState<BrowseSort>("name");
	const dated = useMemo(() => games.some(releaseDate), [games]);
	// Nothing to sort by when no game here says when it came out
	const sort = chosenSort === "released" && !dated ? "name" : chosenSort;
	const scrollRef = useRef<HTMLElement>(null);
	const headRef = useRef<HTMLDivElement>(null);
	const [headHeight, setHeadHeight] = useState(0);
	const [current, setCurrent] = useState<string>();
	// The letter jumped to, marked until the list is scrolled by hand
	const jumped = useRef<string>(undefined);

	const setQuery = (value: string) => {
		browseMemory.query = value;
		setQueryState(value);
	};
	const setTags = (value: string[]) => {
		browseMemory.tags = value;
		setChosenTags(value);
	};
	const choosePlatform = (value: string) => {
		browseMemory.platform = value;
		setPlatform(value);
		setBrowsePlatform(value).catch(() => {});
	};
	const setTagMatch = (value: TagMatch) => {
		browseMemory.tagMatch = value;
		setTagMatchState(value);
	};
	useEffect(() => {
		getBrowseSort().then(setSort);
		if (browseMemory.platform !== undefined) return;
		getBrowsePlatform()
			.then((saved) => {
				browseMemory.platform ??= saved;
				setPlatform(browseMemory.platform);
			})
			.catch((err) => console.warn("Reading the platform failed:", err));
	}, []);

	// What can run here and what is in the library, worked out once per
	// registry change rather than per card
	const playableIds = useMemo(
		() =>
			new Set(
				allApps
					.filter((app) =>
						app.instances.some(
							(instance) =>
								!instance.hidden && hostVariants(app, instance).length > 0,
						),
					)
					.map((app) => app.id),
			),
		[allApps],
	);
	const libraryIds = useMemo(() => new Set(byApp.keys()), [byApp]);
	const anyMods = useMemo(
		() =>
			games.some(({ offers }) =>
				offers.some(({ app }) => (app.mods?.length ?? 0) > 0),
			),
		[games],
	);

	// The tags of the games listed, to filter by
	const tags = useMemo(
		() => gameTags(games.flatMap(({ offers }) => offers.map(({ app }) => app))),
		[games],
	);
	// Ones no game here has (another registry's page) filter nothing
	const listedTags = useMemo(
		() =>
			chosenTags
				.map((chosen) => tags.find((listed) => sameTag(listed, chosen)))
				.filter((listed): listed is string => !!listed),
		[chosenTags, tags],
	);
	const platforms = useMemo(
		() =>
			pickPlatforms(
				games.flatMap(({ offers }) => offers.map(({ app }) => app)),
			),
		[games],
	);
	const listedPlatform =
		platforms.find((listed) => samePlatform(listed, platform)) ?? "";

	const tools = games.length >= TOOLS_FROM;
	const filter = useMemo(
		() =>
			tools
				? {
						query,
						hideLibrary,
						mods: mods && anyMods,
						playable,
						tags: listedTags,
						tagMatch,
						platform: listedPlatform,
						fresh,
					}
				: {
						query,
						hideLibrary: false,
						mods: false,
						playable: false,
						tags: [],
						tagMatch,
						platform: "",
						fresh: false,
					},
		[
			tools,
			query,
			hideLibrary,
			mods,
			anyMods,
			playable,
			listedTags,
			tagMatch,
			listedPlatform,
			fresh,
		],
	);
	const facts = useMemo(
		() => ({
			inLibrary: libraryIds,
			playable: playableIds,
			fresh: freshIds,
		}),
		[libraryIds, playableIds, freshIds],
	);
	// Not again on every step of a download, which renders the page too
	const filtered = useMemo(
		() => filterCatalog(games, filter, facts, tagLabel),
		[games, filter, facts, tagLabel],
	);
	const results = useMemo(
		() => sortCatalog(filtered, sort, filter.query),
		[filtered, sort, filter.query],
	);
	// How many games each tag would leave: with all of them needed, among
	// the games found now; with any, among those found without the tags
	const tagCounts = useMemo(
		() =>
			countTags(
				filter.tagMatch === "all" || filter.tags.length === 0
					? filtered
					: filterCatalog(games, { ...filter, tags: [] }, facts, tagLabel),
			),
		[games, filter, facts, tagLabel, filtered],
	);
	// How many of the filters behind the button are on, and of all
	const moreOn = [
		filter.hideLibrary,
		filter.mods,
		filter.playable,
		filter.tags.length > 0,
	].filter(Boolean).length;
	const filtersOn =
		moreOn + [!!filter.platform, filter.fresh].filter(Boolean).length;
	const freshCount = useMemo(
		() =>
			games.filter(({ offers }) =>
				offers.some(({ app }) => Object.hasOwn(freshIds, app.id)),
			).length,
		[games, freshIds],
	);
	const byLetter =
		!filter.query.trim() && sort === "name" && results.length >= LETTERS_FROM;
	const groups = useMemo(
		() => (byLetter ? groupByLetter(results, (game) => game.name) : []),
		[byLetter, results],
	);
	const firstLetter = groups[0]?.letter;

	// The sticky letter headings sit under the page head, whatever its height
	// biome-ignore lint/correctness/useExhaustiveDependencies: the head is rendered once loading ends
	useLayoutEffect(() => {
		const head = headRef.current;
		if (!head) return;
		const observer = new ResizeObserver(() => setHeadHeight(head.offsetHeight));
		observer.observe(head);
		return () => observer.disconnect();
	}, [loading]);

	// Back where the list was left, once its games are there
	const restored = useRef<string>(undefined);
	useLayoutEffect(() => {
		if (loading || restored.current === scrollKey || !scrollRef.current) return;
		restored.current = scrollKey;
		scrollRef.current.scrollTop = browseMemory.scroll.get(scrollKey) ?? 0;
	}, [loading, scrollKey]);

	// Remembers the place, and marks the letter the list is at
	useEffect(() => {
		const scroller = scrollRef.current;
		if (!scroller) return;
		let frame = 0;
		const onScroll = () => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				browseMemory.scroll.set(scrollKey, scroller.scrollTop);
				if (!byLetter) return;
				if (jumped.current) {
					setCurrent(jumped.current);
					return;
				}
				const top = scroller.getBoundingClientRect().top + headHeight + 24;
				// The last groups can't scroll up to the top: at the bottom of
				// the list it is at the last one
				const atEnd =
					scroller.scrollTop + scroller.clientHeight >=
					scroller.scrollHeight - 2;
				let at: string | undefined;
				for (const group of scroller.querySelectorAll<HTMLElement>(
					"[data-letter]",
				)) {
					if (atEnd || group.getBoundingClientRect().top <= top)
						at = group.dataset.letter;
					else break;
				}
				setCurrent(at ?? firstLetter);
			});
		};
		// Scrolling by hand follows the list again
		const release = () => {
			jumped.current = undefined;
		};
		const manual = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
		onScroll();
		scroller.addEventListener("scroll", onScroll, { passive: true });
		for (const type of manual)
			scroller.addEventListener(type, release, { passive: true });
		return () => {
			cancelAnimationFrame(frame);
			scroller.removeEventListener("scroll", onScroll);
			for (const type of manual) scroller.removeEventListener(type, release);
		};
	}, [scrollKey, byLetter, headHeight, firstLetter]);

	if (withoutBrowse) return <Redirect to="~/apps" />;
	if (registryId && !loading && !registry) return <Redirect to="~/browse" />;
	// The frame stands from the start, so the window is never blank
	if (loading)
		return (
			<ShellPage page="browse">
				<PageHead title={t("browse.all")} />
			</ShellPage>
		);

	const jumpTo = (letter: string) => {
		// The last letters may not reach the top: the one picked stays marked
		jumped.current = letter;
		setCurrent(letter);
		scrollRef.current
			?.querySelector(`[data-letter="${CSS.escape(letter)}"]`)
			?.scrollIntoView({ block: "start" });
	};
	const clearFilters = () => {
		browseMemory.hideLibrary = false;
		browseMemory.mods = false;
		browseMemory.playable = false;
		browseMemory.fresh = false;
		setTags([]);
		choosePlatform("");
		setHideLibrary(false);
		setMods(false);
		setPlayable(false);
		setFresh(false);
	};

	// A card's badge: playing, downloading, in the library or not for here
	const badgeFor = (
		appId: string,
		inLibrary: boolean,
		download: GameDownload | undefined,
		runsHere: boolean,
	) =>
		isPlaying(appId) ? (
			<Badge strong>{t("library.status.playing")}</Badge>
		) : download ? (
			<Badge>
				{download.phase && download.percent === undefined
					? t(PHASE_KEYS[download.phase])
					: download.queued || download.percent === undefined
						? t("library.status.queued")
						: `${download.percent}%`}
			</Badge>
		) : Object.hasOwn(freshIds, appId) ? (
			<Badge strong>
				{freshIds[appId].length ? t("browse.new_version") : t("browse.new")}
			</Badge>
		) : inLibrary ? (
			<Badge>
				<RiCheckLine className="text-highlight" />
				{t("browse.in_library")}
			</Badge>
		) : !runsHere ? (
			<Badge>{t("version.unavailable", { os: hostOsName() })}</Badge>
		) : undefined;

	// The tools the search finds; the filters are the games'
	// Tools have no tags or mods, and aren't watched for news: those filters leave them out; the others
	// apply to them as to games
	const shownTools =
		filter.tags.length > 0 || filter.mods || filter.fresh
			? []
			: toolList.filter((tool) => {
					const id = toolApp(tool).id;
					return (
						matchesQuery(tool.name, filter.query) &&
						!(filter.hideLibrary && libraryIds.has(id)) &&
						!(filter.playable && !playableIds.has(id)) &&
						(!filter.platform ||
							(tool.platforms ?? []).some((listed) =>
								samePlatform(listed, filter.platform),
							))
					);
				});
	const toolCard = (tool: ToolDetails) => {
		const app = toolApp(tool);
		const game = byApp.get(app.id);
		const download = downloads.get(app.id);
		const runsHere = playableIds.has(app.id);
		return (
			<GameCard
				key={app.id}
				app={app}
				href={gameHref(app, game)}
				query={filter.query}
				sub={(tool.platforms ?? []).map(platformName).join(" · ")}
				dim={!runsHere}
				percent={download?.percent}
				badge={badgeFor(app.id, !!game, download, runsHere)}
				onContextMenu={menu(() => gameMenu(app))}
			/>
		);
	};

	const card = ({ id, offers }: CatalogGame) => {
		const { app } = preferredOffer(
			offers,
			{ isPlaying, isInstalled, byApp, downloads, playable: playableIds },
			(offered) => offerPasses(offered, filter, facts),
		);
		const game = byApp.get(app.id);
		const download = downloads.get(app.id);
		const runsHere = playableIds.has(app.id);
		return (
			<GameCard
				key={id}
				app={app}
				href={gameHref(app, game)}
				query={filter.query}
				note={
					offers.length > 1 && t("browse.registries", { count: offers.length })
				}
				dim={!runsHere}
				percent={download?.percent}
				badge={badgeFor(app.id, !!game, download, runsHere)}
				details={<CardDetails app={app} />}
				onContextMenu={menu(() => gameMenu(app))}
			/>
		);
	};

	const sortOptions: { value: BrowseSort; label: string }[] = [
		{ value: "name", label: t("browse.sort.name") },
		{ value: "registry", label: t("browse.sort.registry") },
		...(dated
			? [{ value: "released" as const, label: t("browse.sort.released") }]
			: []),
	];
	const present = new Set(groups.map((group) => group.letter));

	return (
		<ShellPage page="browse" scrollRef={scrollRef}>
			<PageHead
				ref={headRef}
				title={registry?.name ?? t("browse.all")}
				count={games.length}
				found={results.length}
				description={registry?.description}
				actions={
					games.length > 0 && (
						<SearchField
							value={query}
							onChange={setQuery}
							placeholder={t(
								registry ||
									registries.filter((r) => r.apps.length > 0).length <= 1
									? "browse.search.games"
									: "browse.search.all",
							)}
							shortcut
							className="w-60 @4xl:w-80"
						/>
					)
				}
			>
				{(tools || listedRegistries.length > 1) && (
					<div className="flex flex-row flex-wrap items-center gap-2 pr-10 pb-2.5 pl-6">
						{listedRegistries.length > 1 && (
							<Select
								value={registry?.id ?? ""}
								options={[
									{ value: "", label: t("browse.filter.any_registry") },
									...listedRegistries.map(({ id, name, apps }) => ({
										value: id,
										label: (
											<>
												{name}{" "}
												<span className="text-fg-faint tabular-nums">
													{apps.length}
												</span>
											</>
										),
									})),
								]}
								onChange={(id) => navigate(id ? `~/browse/${id}` : "~/browse")}
								aria-label={t("browse.filter.registry")}
								className="max-w-52 min-w-0 grow basis-28"
							/>
						)}
						{tools && (
							<>
								{platforms.length > 0 && (
									<Select
										value={listedPlatform}
										options={[
											{ value: "", label: t("browse.filter.any_platform") },
											...platforms.map((listed) => ({
												value: listed,
												label: platformName(listed),
											})),
										]}
										onChange={choosePlatform}
										aria-label={t("browse.filter.platform")}
										className="max-w-44 min-w-0 grow basis-28"
									/>
								)}
								{(freshCount > 0 || fresh) && (
									<Chip
										label={t("browse.filter.fresh", { count: freshCount })}
										short={String(freshCount)}
										icon={RiSparklingLine}
										pressed={fresh}
										onToggle={() => {
											browseMemory.fresh = !fresh;
											setFresh(!fresh);
										}}
									/>
								)}
								<button
									type="button"
									title={t("browse.filter.title")}
									aria-expanded={showFilters}
									aria-controls={moreId}
									onClick={() => setShowFilters(!showFilters)}
									className={`inline-flex h-9 shrink-0 cursor-pointer flex-row items-center gap-1.5 rounded-field border px-3 text-[13px] transition-colors duration-150 ease-out-quint outline-none focus-visible:ring-2 focus-visible:ring-focus/60 ${
										moreOn || showFilters
											? "border-focus/60 bg-tint-strong text-fg-strong"
											: "border-line-field bg-well text-fg-muted hover:border-line-hover hover:text-fg"
									}`}
								>
									<RiFilter3Line className="size-4 shrink-0" />
									<span className="sr-only @2xl:not-sr-only">
										{t("browse.filter.title")}
									</span>
									{moreOn > 0 && (
										<span className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-pill bg-button-primary px-1 text-[11px] font-medium text-button-primary-fg tabular-nums">
											{moreOn}
										</span>
									)}
								</button>
								<Select
									value={sort}
									options={sortOptions}
									onChange={(value) => {
										setSort(value);
										setBrowseSort(value).catch(() => {});
									}}
									aria-label={t("browse.sort.label")}
									className="ml-auto max-w-40 min-w-0 grow basis-28"
								/>
							</>
						)}
					</div>
				)}
				{/* One row for what comes and goes, so the controls above stay in
				    place: the filters used less often, behind their button, and what
				    to do with those that are on */}
				{tools && (showFilters || filtersOn > 0) && (
					<div
						id={moreId}
						className="flex flex-row flex-wrap items-center gap-2 pr-10 pb-2.5 pl-6"
					>
						{showFilters && (
							<>
								<Chip
									label={t("browse.filter.hide_library")}
									icon={RiEyeOffLine}
									pressed={hideLibrary}
									onToggle={() => {
										browseMemory.hideLibrary = !hideLibrary;
										setHideLibrary(!hideLibrary);
									}}
								/>
								{anyMods && (
									<Chip
										label={t("browse.filter.mods")}
										icon={RiPuzzle2Line}
										pressed={mods}
										onToggle={() => {
											browseMemory.mods = !mods;
											setMods(!mods);
										}}
									/>
								)}
								<Chip
									label={t("browse.filter.playable")}
									icon={RiComputerLine}
									pressed={playable}
									onToggle={() => {
										browseMemory.playable = !playable;
										setPlayable(!playable);
									}}
								/>
								{tags.length > 0 && (
									<TagFilter
										tags={tags}
										selected={listedTags}
										match={tagMatch}
										counts={tagCounts}
										onChange={setTags}
										onMatchChange={setTagMatch}
									/>
								)}
							</>
						)}
						{listedTags.length > 0 && (
							<div className="flex flex-row flex-wrap items-center gap-1.5 text-[13px]">
								<span className="pr-0.5 text-fg-subtle">
									{t("browse.filter.tagged")}
								</span>
								{listedTags.map((listed, index) => (
									<span key={listed} className="contents">
										{index > 0 && (
											<span className="text-xs text-fg-faint">
												{t(
													tagMatch === "all"
														? "browse.filter.and"
														: "browse.filter.or",
												)}
											</span>
										)}
										<span className="inline-flex h-7 flex-row items-center gap-0.5 rounded-tag border border-line-overlay bg-tint-strong pr-0.5 pl-2.5 text-fg">
											{tagLabel(listed)}
											<button
												type="button"
												onClick={() =>
													setTags(
														listedTags.filter((other) => other !== listed),
													)
												}
												aria-label={t("browse.filter.remove", {
													name: tagLabel(listed),
												})}
												title={t("browse.filter.remove", {
													name: tagLabel(listed),
												})}
												className="flex size-6 cursor-pointer items-center justify-center rounded-tag text-fg-faint transition-colors duration-150 ease-out-quint outline-none hover:bg-tint-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus/60"
											>
												<RiCloseLine className="size-3.5" />
											</button>
										</span>
									</span>
								))}
							</div>
						)}
						{fresh && freshCount > 0 && (
							<Button variant="ghost" size="sm" onClick={() => markSeen()}>
								<RiCheckLine />
								{t("browse.mark_seen")}
							</Button>
						)}
						{filtersOn > 0 && (
							<Button variant="ghost" size="sm" onClick={clearFilters}>
								<RiCloseLine />
								{t("browse.filter.clear")}
							</Button>
						)}
					</div>
				)}
			</PageHead>
			<RegistryNotices
				registries={registry ? [registry] : registries}
				named={!registry && registries.length > 1}
				className="pt-3 pr-10 pl-6"
			/>
			{games.length === 0 && toolList.length > 0 ? null : games.length === 0 ? (
				<EmptyState
					icon={<RiStackLine />}
					header={t("apps.empty.header")}
					description={t(
						BRAND.customRegistries
							? "apps.empty.description"
							: "apps.empty.description_builtin",
					)}
				>
					{BRAND.customRegistries && (
						<Button
							variant="primary"
							onClick={() => openDialog("browse-registry-dialog")}
						>
							<RiAddLine />
							{t("settings.launcher.registry.add.button")}
						</Button>
					)}
				</EmptyState>
			) : results.length === 0 &&
				shownTools.length > 0 ? null : results.length === 0 ? (
				<EmptyState
					icon={<RiSearchLine />}
					header={
						filter.query.trim()
							? t("browse.empty.query", { query: filter.query.trim() })
							: t("browse.empty.filters")
					}
				>
					{filter.query.trim() && (
						<Button onClick={() => setQuery("")}>
							{t("browse.search.clear")}
						</Button>
					)}
					{filtersOn > 0 && (
						<Button onClick={clearFilters}>{t("browse.filter.clear")}</Button>
					)}
				</EmptyState>
			) : // The list says itself which rows are where: no card may widen the
			// page, and the web view may not move it to keep a card in place
			byLetter ? (
				<div
					className="overflow-x-clip pt-1 pr-10 pb-16 pl-6 [overflow-anchor:none]"
					style={{ "--head-height": `${headHeight}px` } as CSSProperties}
				>
					<LazyCards>
						<div className="flex flex-col gap-3">
							{groups.map((group) => (
								<section
									key={group.letter}
									data-letter={group.letter}
									aria-label={group.letter}
									className="scroll-mt-(--head-height)"
								>
									<div className="sticky top-(--head-height) z-10 mb-1 flex flex-row items-center gap-3 bg-linear-to-b from-canvas from-80% to-transparent pt-3.5 pb-2">
										<h2 className="min-w-4.5 type-heading text-(length:--index-heading-size) leading-none text-fg-strong">
											{group.letter}
										</h2>
										<span className="h-px grow bg-line" />
										<span className="text-xs text-fg-faint tabular-nums">
											{group.items.length}
										</span>
									</div>
									<LazyCardGrid items={group.items}>{card}</LazyCardGrid>
								</section>
							))}
						</div>
					</LazyCards>
				</div>
			) : (
				<div className="overflow-x-clip pt-5 pr-10 pb-16 pl-6 [overflow-anchor:none]">
					<LazyCards>
						<LazyCardGrid items={results}>{card}</LazyCardGrid>
					</LazyCards>
				</div>
			)}
			{shownTools.length > 0 && (
				<section
					aria-label={t("tools.title")}
					className="flex flex-col gap-2.5 pr-10 pb-16 pl-6"
				>
					<div className="flex flex-row items-baseline gap-2.5">
						<h2 className="type-heading text-base text-fg-strong">
							{t("tools.title")}
						</h2>
						<span className="text-[13px] text-fg-faint tabular-nums">
							{shownTools.length}
						</span>
					</div>
					<CardGrid>{shownTools.map(toolCard)}</CardGrid>
				</section>
			)}
			{/* Stuck in the list, not fixed to the window: the wheel and the keys
			    then scroll the list from a letter too. Last, so Tab comes to the
			    games before the letters. */}
			{byLetter && (
				<div
					className="sticky bottom-0 z-20 h-0 shrink-0"
					style={{ "--head-height": `${headHeight}px` } as CSSProperties}
				>
					<nav
						aria-label={t("browse.index")}
						className="absolute right-0 bottom-4 flex h-[calc(100vh-var(--head-height)-2.5rem)] w-6 flex-col justify-center-safe gap-px overflow-y-auto [scrollbar-width:none]"
					>
						{indexLetters(present).map((letter) => (
							<button
								key={letter}
								type="button"
								disabled={!present.has(letter)}
								onClick={() => jumpTo(letter)}
								aria-current={current === letter ? "true" : undefined}
								className={`min-h-3.25 shrink basis-5 cursor-pointer rounded-index text-[11px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-focus/60 disabled:cursor-default disabled:text-index-empty ${
									current === letter
										? "bg-tint-strong text-index-active"
										: "text-index not-disabled:hover:bg-tint-strong not-disabled:hover:text-fg-strong"
								}`}
							>
								{letter}
							</button>
						))}
					</nav>
				</div>
			)}
			{BRAND.customRegistries && (
				<AddRegistryDialog id="browse-registry-dialog" />
			)}
		</ShellPage>
	);
};

export default Browse;
