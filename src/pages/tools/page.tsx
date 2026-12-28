import {
	RiArrowRightSLine,
	RiCompass3Line,
	RiPlayFill,
	RiSearchLine,
	RiSettings3Line,
	RiToolsLine,
} from "@remixicon/react";
import { type ReactNode, useState } from "react";
import { useTranslations } from "use-intl";
import { Link } from "wouter";
import { useLibraryGames } from "#components/providers/libraryGames.js";
import { useDeepLinks } from "#components/providers/links.js";
import { useRegistry } from "#components/providers/registry.js";
import { useUpdates } from "#components/providers/updates.js";
import useGameMenu from "#components/shell/gameMenu.js";
import { gameHref } from "#components/shell/games.js";
import { EmptyState, PageHead, ShellPage } from "#components/shell/page.js";
import SearchField from "#components/shell/search.js";
import { useToolGames } from "#components/shell/tools.js";
import { buttonClass } from "#components/ui/button.js";
import { useContextMenu } from "#components/ui/contextMenu.js";
import AppLogo from "#components/ui/logo.js";
import { readSimpleText } from "#lib/core/simpleText.js";
import { PHASE_KEYS } from "#lib/download/work.js";
import { compareNames, type LibraryGame } from "#lib/library/catalog.js";
import { platformName } from "#lib/library/platforms.js";
import { matchesQuery } from "#lib/library/search.js";
import { toolApp } from "#lib/tools/core.js";
import type { AppDetails, ToolDetails } from "#schema/registry.js";

// How many of a tool's games show as logos before "+N"
const SHOWN_GAMES = 4;

const focusRing =
	"outline-none focus-visible:ring-2 focus-visible:ring-focus/60";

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
		<ul className="flex flex-col overflow-hidden rounded-card border border-line bg-surface">
			{children}
		</ul>
	</section>
);

const platformsOf = (tool: ToolDetails | undefined) =>
	(tool?.platforms ?? []).map(platformName).join(", ");

/** What a tool is for: its description's first paragraph, without formatting. */
const Description = ({ tool }: { tool: ToolDetails | undefined }) => {
	const [first] = readSimpleText(tool?.description ?? "");
	if (!first) return null;
	const text = first.spans.map((span) => span.text).join("");
	return (
		<span title={text} className="truncate text-xs leading-4.5 text-fg-subtle">
			{text}
		</span>
	);
};

/** The installed games that open in a tool, as a row of their logos. */
const GameStack = ({ games }: { games: AppDetails[] }) => {
	if (!games.length) return null;
	const shown = games.slice(0, SHOWN_GAMES);
	const more = games.length - shown.length;
	return (
		<span
			className="flex shrink-0 flex-row items-center -space-x-1.5"
			title={games.map((game) => game.name).join("\n")}
		>
			{shown.map((game) => (
				<AppLogo
					key={game.id}
					src={game.assets.logo}
					name={game.name}
					framed={false}
					className="size-6 bg-raised ring-2 ring-surface"
				/>
			))}
			{more > 0 && (
				<span className="flex h-6 min-w-6 items-center justify-center rounded-logo bg-raised px-1 text-[11px] font-medium text-fg-soft tabular-nums ring-2 ring-surface">
					+{more}
				</span>
			)}
		</span>
	);
};

/**
 * The registries' tools: the installed ones to launch on their own, with the
 * games each opens, then the others to install.
 */
const Tools = () => {
	const t = useTranslations();
	const menu = useContextMenu();
	const gameMenu = useGameMenu();
	const { tools: registryTools, loading: registryLoading } = useRegistry();
	const { tools, downloads, isPlaying, isStarting, isInstalled, loading } =
		useLibraryGames();
	const toolGames = useToolGames();
	const { updates } = useUpdates();
	const { requestLaunch } = useDeepLinks();
	const [query, setQuery] = useState("");

	// The frame stands from the start, so the window is never blank
	if (loading || registryLoading)
		return (
			<ShellPage page="tools">
				<PageHead
					title={t("tools.title")}
					description={t("tools.page.description")}
				/>
			</ShellPage>
		);

	const searching = !!query.trim();
	const found = (name: string) => matchesQuery(name, query);
	const installed = tools
		.filter((game) => found(game.app.name))
		.sort((a, b) => compareNames(a.app.name, b.app.name));
	// One tool listed by two registries is one to install
	const available = registryTools
		.filter(
			(tool, index) =>
				!tools.some((game) => game.app.id === tool.id) &&
				registryTools.findIndex((other) => other.id === tool.id) === index &&
				found(tool.name),
		)
		.sort((a, b) => compareNames(a.name, b.name));
	const total = tools.length + available.length;

	const status = (appId: string, games: number) => {
		const download = downloads.get(appId);
		if (isPlaying(appId))
			return (
				<span className="text-highlight">{t("library.status.playing")}</span>
			);
		if (download)
			return (
				<span className="text-highlight">
					{download.queued
						? t("library.status.queued")
						: download.moving
							? t("version.status.moving")
							: download.phase
								? t(PHASE_KEYS[download.phase])
								: download.percent === undefined
									? t("version.status.downloading")
									: t("library.status.downloading", {
											percent: download.percent,
										})}
				</span>
			);
		if (!isInstalled(appId)) return t("library.status.not_installed");
		// A tool has one version, which means nothing to the player
		const parts = t("tools.games", { count: games });
		return updates.some((update) => update.appId === appId) ? (
			<>
				{parts} ·{" "}
				<span className="text-highlight">{t("version.update_available")}</span>
			</>
		) : (
			parts
		);
	};

	const installedRow = (game: LibraryGame) => {
		const { app, instanceId } = game;
		const href = gameHref(app, game);
		const playing = isPlaying(app.id);
		const download = downloads.get(app.id);
		const ready = isInstalled(app.id) && !download;
		const games = toolGames(app.id);
		const tool = registryTools.find(({ id }) => id === app.id);
		const platforms = platformsOf(tool);
		return (
			<li
				key={app.id}
				onContextMenu={menu(() => gameMenu(app))}
				className="relative flex min-h-16 flex-row items-center gap-3 border-line pr-3 not-first:border-t"
			>
				<Link
					to={href}
					className={`flex min-w-0 grow flex-row items-center gap-3 self-stretch py-2.5 pl-3 transition-colors duration-150 ease-out-quint hover:bg-raised ${focusRing} focus-visible:ring-inset`}
				>
					<AppLogo
						src={app.assets.logo}
						name={app.name}
						className={`size-10 ${ready || playing ? "" : "opacity-60"}`}
					/>
					<span className="flex min-w-0 flex-col">
						<span className="truncate text-sm leading-5 font-medium text-fg-strong">
							{app.name}
						</span>
						<Description tool={tool} />
						<span className="truncate text-xs leading-4 text-fg-faint tabular-nums">
							{status(app.id, games.length)}
							{platforms && ` · ${platforms}`}
						</span>
					</span>
				</Link>
				<GameStack games={games} />
				<div className="flex shrink-0 flex-row items-center gap-1.5">
					{playing ? (
						<Link to={href} className={buttonClass("secondary", "sm")}>
							{t("common.open")}
						</Link>
					) : (
						<button
							type="button"
							disabled={!ready || isStarting(app.id)}
							className={buttonClass("primary", "sm")}
							onClick={() => requestLaunch(app.id, instanceId)}
						>
							<RiPlayFill />
							{isStarting(app.id) ? t("version.starting") : t("version.launch")}
						</button>
					)}
					<Link
						to={`${href}/settings`}
						title={t("version.actions.settings")}
						aria-label={t("version.actions.settings")}
						className={`flex size-8 items-center justify-center rounded-icon-button text-fg-subtle transition-colors duration-150 ease-out-quint hover:bg-tint-strong hover:text-fg-strong ${focusRing}`}
					>
						<RiSettings3Line className="size-4.5" />
					</Link>
				</div>
				{download?.percent !== undefined && (
					<span className="absolute inset-x-3 bottom-0 h-0.5 overflow-hidden rounded-progress bg-track">
						<span
							className="block h-full origin-left bg-progress transition-transform duration-300 ease-out-quint"
							style={{ transform: `scaleX(${download.percent / 100})` }}
						/>
					</span>
				)}
			</li>
		);
	};

	const availableRow = (tool: ToolDetails) => {
		const app = toolApp(tool);
		const platforms = platformsOf(tool);
		return (
			<li
				key={tool.id}
				onContextMenu={menu(() => gameMenu(app))}
				className="border-line not-first:border-t"
			>
				<Link
					to={`~/apps/${tool.id}`}
					className={`flex min-h-14 flex-row items-center gap-3 px-3 py-2 transition-colors duration-150 ease-out-quint hover:bg-raised ${focusRing} focus-visible:ring-inset`}
				>
					<AppLogo
						src={app.assets.logo}
						name={app.name}
						className="size-8 opacity-60"
					/>
					<span className="flex min-w-0 grow flex-col">
						<span className="truncate text-sm leading-5 text-fg-muted">
							{tool.name}
						</span>
						<Description tool={tool} />
						{platforms && (
							<span className="truncate text-xs leading-4 text-fg-faint">
								{platforms}
							</span>
						)}
					</span>
					<RiArrowRightSLine className="size-4.5 shrink-0 text-fg-faint" />
				</Link>
			</li>
		);
	};

	return (
		<ShellPage page="tools">
			<PageHead
				title={t("tools.title")}
				count={tools.length}
				description={t("tools.page.description")}
				actions={
					total > 0 && (
						<SearchField
							value={query}
							onChange={setQuery}
							placeholder={t("tools.page.search")}
							shortcut
							className="w-56 @4xl:w-72"
						/>
					)
				}
			/>
			{total === 0 ? (
				<EmptyState
					icon={<RiToolsLine />}
					header={t("tools.page.empty.header")}
					description={t("tools.page.empty.description")}
				>
					<Link to="~/browse" className={buttonClass("primary")}>
						<RiCompass3Line />
						{t("library.empty.browse")}
					</Link>
				</EmptyState>
			) : installed.length === 0 && available.length === 0 ? (
				<EmptyState
					icon={<RiSearchLine />}
					header={t("tools.page.search_empty", { query: query.trim() })}
				>
					<button
						type="button"
						className={buttonClass("secondary")}
						onClick={() => setQuery("")}
					>
						{t("browse.search.clear")}
					</button>
				</EmptyState>
			) : (
				<div className="flex max-w-4xl flex-col gap-6 pt-5 pr-10 pb-16 pl-6">
					{tools.length === 0 && !searching && (
						<p className="text-sm leading-5 text-fg-subtle">
							{t("tools.page.none_installed")}
						</p>
					)}
					{installed.length > 0 && (
						<Section title={t("tools.page.installed")} count={installed.length}>
							{installed.map(installedRow)}
						</Section>
					)}
					{available.length > 0 && (
						<Section title={t("tools.page.available")} count={available.length}>
							{available.map(availableRow)}
						</Section>
					)}
				</div>
			)}
		</ShellPage>
	);
};

export default Tools;
