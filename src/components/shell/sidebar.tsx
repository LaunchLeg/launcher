import {
	RiCompass3Fill,
	RiCompass3Line,
	RiDownload2Fill,
	RiDownload2Line,
	RiErrorWarningLine,
	RiGamepadFill,
	RiGamepadLine,
	RiSearchLine,
	RiSettings3Fill,
	RiSettings3Line,
	RiStarFill,
	RiToolsFill,
	RiToolsLine,
} from "@remixicon/react";
import {
	type ComponentType,
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useRef,
} from "react";
import { useTranslations } from "use-intl";
import { Link } from "wouter";
import { WhatsNewButton } from "#components/dialogs/whatsNew.js";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import { useLibraryGames } from "#components/providers/libraryGames.js";
import { useRegistry } from "#components/providers/registry.js";
import { useRunning } from "#components/providers/running.js";
import { useUpdates } from "#components/providers/updates.js";
import AuthorStatus from "#components/shell/authorStatus.js";
import useGameMenu from "#components/shell/gameMenu.js";
import { gameHref, listedInstances } from "#components/shell/games.js";
import LauncherUpdate from "#components/shell/launcherUpdate.js";
import { openPalette } from "#components/shell/palette.js";
import useShelf from "#components/shell/shelf.js";
import BrandMark from "#components/ui/brand.js";
import { useContextMenu } from "#components/ui/contextMenu.js";
import AppLogo from "#components/ui/logo.js";
import BRAND from "#lib/core/brand.js";
import { PHASE_KEYS } from "#lib/download/work.js";
import { compareNames, queuePercent } from "#lib/library/catalog.js";
import { registryLabels } from "#lib/library/groups.js";
import { isOwnGame } from "#lib/library/own.js";
import { shownVersion } from "#lib/library/renamed.js";
import { favouritesFirst } from "#lib/library/shelf.js";
import { TOOL_VERSION } from "#lib/tools/core.js";
import type { AppDetails, InstanceDetails } from "#schema/registry.js";

// Where the games list was scrolled to, while the launcher runs
let listScroll = 0;

/** Where the user is, for the sidebar to mark. */
interface SidebarProps {
	page?: "library" | "browse" | "tools" | "downloads" | "settings";
	// The registry Browse is narrowed to
	registryId?: string;
	// The game and instance whose page is open
	openAppId?: string;
	openInstanceId?: string;
}

const focusRing =
	"outline-none focus-visible:ring-2 focus-visible:ring-focus/60 focus-visible:ring-inset";

// A row's look, open or not: the same in every layout
const rowState = (active: boolean, marker: string) =>
	active
		? `bg-nav-active text-fg-strong before:absolute before:w-0.5 before:bg-nav-marker ${marker}`
		: "text-fg-subtle hover:bg-nav-hover hover:text-fg-soft";

interface NavLinkProps {
	to: string;
	label: string;
	icon: ComponentType<{ className?: string }>;
	// The same glyph filled, marking the open page
	activeIcon?: ComponentType<{ className?: string }>;
	active?: boolean;
	meta?: ReactNode;
	// Icon only, as the narrow sidebar has it; the label is its tooltip
	compact?: boolean;
}

// The same rows as the settings sidebar (pages/settings/shell)
const NavLink = ({
	to,
	label,
	icon: Icon,
	activeIcon: ActiveIcon = Icon,
	active = false,
	meta,
	compact = false,
}: NavLinkProps) => (
	<Link
		to={to}
		data-section
		aria-current={active ? "page" : undefined}
		aria-label={compact ? label : undefined}
		title={compact ? label : undefined}
		className={`relative flex h-10 w-full shrink-0 flex-row items-center gap-3 rounded-nav-item text-sm font-medium transition-colors duration-150 ease-out-quint ${focusRing} ${compact ? "justify-center" : "px-2.5"} ${rowState(
			active,
			"before:inset-y-3 before:-left-2 before:rounded-r-nav-marker",
		)}`}
	>
		{active ? (
			<ActiveIcon className="size-4.5 shrink-0" />
		) : (
			<Icon className="size-4.5 shrink-0" />
		)}
		{compact ? (
			meta !== undefined && (
				<span className="absolute top-2 right-2 size-1.5 rounded-dot bg-highlight" />
			)
		) : (
			<>
				<span className="grow truncate text-start">{label}</span>
				{meta !== undefined && (
					<span className="text-xs text-fg-faint tabular-nums">{meta}</span>
				)}
			</>
		)}
	</Link>
);

/**
 * The launcher's navigation, the same frame in every layout (BRAND_LAYOUT):
 * the brand at the top, Downloads and Settings at the bottom, and between
 * them what the layout lists:
 * - library: Library and Browse (with its registries while it is open), then
 *   the games in the library; the open game lists its versions under it
 * - versions: the registry's games, each with its versions under it; with
 *   one game, just its versions
 * - game: the registry's games alone, as icons in a narrow sidebar
 */
const Sidebar = ({
	page,
	registryId,
	openAppId,
	openInstanceId,
}: SidebarProps) => {
	const t = useTranslations();
	// The games only: the layouts that list the registry's games leave the
	// tools to the Tools page
	const {
		games: apps,
		apps: allApps,
		tools: registryTools,
		catalog,
		registries,
	} = useRegistry();
	const { entries } = useLibrary();
	const { downloadState } = useDownload();
	const {
		games,
		tools: libraryTools,
		byApp,
		downloads,
		isPlaying,
		isInstalled,
	} = useLibraryGames();
	const running = useRunning();
	const { updates } = useUpdates();
	const menu = useContextMenu();
	const gameMenu = useGameMenu();
	const { isFavourite } = useShelf();
	// The narrow sidebar has no room for versions: a game layout whose
	// registry lists several for a game is laid out as versions instead
	const layout =
		BRAND.layout === "game" &&
		apps.some(
			(app) =>
				listedInstances(
					app,
					entries,
					app.id === openAppId ? openInstanceId : undefined,
				).length > 1,
		)
			? "versions"
			: BRAND.layout;
	const compact = layout === "game";
	// With one game, its versions are the list, without the game above them
	const flatApp =
		layout === "versions" && apps.length === 1 ? apps[0] : undefined;
	// A registry with no games is not one to pick
	const listedRegistries = registries.filter((r) => r.apps.length > 0);
	const listRef = useRef<HTMLDivElement>(null);

	// The library's games and tools: playing first, then downloading, then
	// the last played. Without a library, the registry's games in its order.
	// The favourites come before the others.
	const rank = (appId: string) =>
		isPlaying(appId) ? 0 : downloads.has(appId) ? 1 : 2;
	const sorted = [...games, ...libraryTools].sort(
		(a, b) =>
			rank(a.app.id) - rank(b.app.id) ||
			(b.lastLaunched ?? -1) - (a.lastLaunched ?? -1) ||
			compareNames(a.app.name, b.app.name),
	);
	// The open game or tool is listed while it is open, in the library or not
	const openApp = openAppId
		? allApps.find((app) => app.id === openAppId)
		: undefined;
	const listed: AppDetails[] =
		layout === "library"
			? [
					...(openApp && !byApp.has(openApp.id) ? [openApp] : []),
					...favouritesFirst(
						sorted.map((game) => game.app),
						(app) => isFavourite(app.id),
					),
				]
			: favouritesFirst(apps, (app) => isFavourite(app.id));
	const labels = registryLabels(
		catalog,
		listed.map((app) => app.id),
	);

	// Each page has its own sidebar: the list starts where the last one was
	useLayoutEffect(() => {
		if (listRef.current) listRef.current.scrollTop = listScroll;
	}, []);
	// Keeps the open game in sight when it moves in the list
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs when another game or version opens
	useEffect(() => {
		listRef.current
			?.querySelector('[aria-current="page"]')
			?.scrollIntoView({ block: "nearest" });
	}, [openAppId, openInstanceId]);

	const queue = queuePercent(downloadState);
	// Failed downloads wait for a retry on the Downloads page
	const failed = downloadState.some((item) => !!item.error);

	const status = (app: AppDetails) => {
		const game = byApp.get(app.id);
		const download = downloads.get(app.id);
		if (isPlaying(app.id))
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
		if (!game || !isInstalled(app.id))
			return registryTools.some((tool) => tool.id === app.id)
				? t("tools.install.missing")
				: t("library.status.not_installed");
		if (updates.some((update) => update.appId === app.id))
			return (
				<span className="text-highlight">{t("version.update_available")}</span>
			);
		const tag =
			app.id === openAppId && openInstanceId ? openInstanceId : game.instanceId;
		// A tool has one instance, whose version means nothing to the player
		if (tag === TOOL_VERSION) return t("version.tool");
		if (isOwnGame(app.id)) return t("library.own.label");
		const instance = app.instances.find(({ version }) => version === tag);
		return t("version.label", {
			version: instance ? shownVersion(instance) : tag,
		});
	};

	const appHref = (app: AppDetails) =>
		app.id === openAppId && openInstanceId
			? `~/apps/${app.id}/instances/${openInstanceId}`
			: gameHref(app, byApp.get(app.id));

	const progress = (percent: number | undefined, inset: string) =>
		percent !== undefined && (
			<span
				className={`absolute bottom-1 h-0.5 overflow-hidden rounded-progress bg-track ${inset}`}
			>
				<span
					className="block h-full origin-left bg-progress transition-transform duration-300 ease-out-quint"
					style={{ transform: `scaleX(${percent / 100})` }}
				/>
			</span>
		);

	// A game as an icon, in the narrow sidebar
	const appIcon = (app: AppDetails) => {
		const open = app.id === openAppId;
		const download = downloads.get(app.id);
		const registry = labels.get(app.id);
		const name = registry ? `${app.name} · ${registry}` : app.name;
		return (
			<Link
				key={app.id}
				to={appHref(app)}
				aria-current={open ? "page" : undefined}
				onContextMenu={menu(() =>
					gameMenu(app, {
						instanceId: open && openInstanceId ? openInstanceId : undefined,
					}),
				)}
				aria-label={name}
				title={name}
				className={`relative flex h-12 shrink-0 items-center justify-center rounded-nav-item transition-colors duration-150 ease-out-quint ${focusRing} ${
					open
						? "bg-nav-active before:absolute before:inset-y-3 before:-left-2 before:w-0.5 before:rounded-r-nav-marker before:bg-nav-marker"
						: "hover:bg-nav-hover"
				}`}
			>
				<AppLogo
					src={app.assets.logo}
					cover={app.assets.card}
					name={app.name}
					className={`size-8 ${open || isInstalled(app.id) || download ? "" : "opacity-60"}`}
				/>
				{progress(download?.percent, "inset-x-2")}
			</Link>
		);
	};

	// A version as a row of its own, when the game has the list to itself
	const versionRow = (app: AppDetails, instance: InstanceDetails) => {
		const active = app.id === openAppId && instance.version === openInstanceId;
		const installed = isInstalled(app.id, instance.version);
		const playing = running.isRunning(app.id, instance.version);
		return (
			<Link
				key={instance.version}
				to={`~/apps/${app.id}/instances/${instance.version}`}
				aria-current={active ? "page" : undefined}
				onContextMenu={menu(() =>
					gameMenu(app, { instanceId: instance.version }),
				)}
				className={`relative flex h-10 shrink-0 flex-row items-center gap-2 rounded-nav-item px-2.5 text-sm transition-colors duration-150 ease-out-quint ${focusRing} ${rowState(
					active,
					"before:inset-y-3 before:-left-2 before:rounded-r-nav-marker",
				)}`}
			>
				<span className={`grow truncate ${active ? "font-medium" : ""}`}>
					{instance.name ??
						t("version.label", { version: shownVersion(instance) })}
				</span>
				{playing ? (
					<span className="shrink-0 text-xs text-highlight">
						{t("library.status.playing")}
					</span>
				) : (
					instance.name && (
						<span className="shrink-0 text-xs text-fg-faint tabular-nums">
							{shownVersion(instance)}
						</span>
					)
				)}
				{installed && (
					<span
						role="img"
						aria-label={t("library.status.installed")}
						title={t("library.status.installed")}
						className="size-1.5 shrink-0 rounded-dot bg-highlight"
					/>
				)}
			</Link>
		);
	};

	// A game with its name and status, and its versions under it when they
	// are listed
	const appRow = (app: AppDetails) => {
		const open = app.id === openAppId;
		const download = downloads.get(app.id);
		const versions =
			open || layout === "versions"
				? listedInstances(app, entries, open ? openInstanceId : undefined)
				: [];
		return (
			<div key={app.id} className="flex flex-col gap-0.5">
				<Link
					to={appHref(app)}
					aria-current={open && versions.length <= 1 ? "page" : undefined}
					onContextMenu={menu(() =>
						gameMenu(app, {
							instanceId: open && openInstanceId ? openInstanceId : undefined,
						}),
					)}
					className={`relative flex h-12 shrink-0 flex-row items-center gap-2.5 rounded-nav-item px-2 transition-colors duration-150 ease-out-quint ${focusRing} ${
						open
							? "bg-nav-active before:absolute before:inset-y-3 before:left-0 before:w-0.5 before:rounded-nav-marker before:bg-nav-marker"
							: "hover:bg-nav-hover"
					}`}
				>
					<AppLogo
						src={app.assets.logo}
						cover={app.assets.card}
						name={app.name}
						className={`size-8 ${byApp.has(app.id) && (isInstalled(app.id) || download) ? "" : "opacity-60"}`}
					/>
					<div className="flex min-w-0 grow flex-col">
						<span
							className={`truncate text-sm leading-5 font-medium ${open ? "text-fg-strong" : "text-fg-muted"}`}
						>
							{app.name}
						</span>
						<span className="truncate text-xs leading-4 text-fg-faint tabular-nums">
							{labels.has(app.id) && `${labels.get(app.id)} · `}
							{status(app)}
						</span>
					</div>
					{isFavourite(app.id) && (
						<RiStarFill
							role="img"
							aria-label={t("favourites.mark")}
							className="size-3.5 shrink-0 text-fg-faint"
						/>
					)}
					{progress(download?.percent, "inset-x-2 ml-10.5")}
				</Link>
				{versions.length > 1 &&
					versions.map((instance) => {
						const active = open && instance.version === openInstanceId;
						const installed = isInstalled(app.id, instance.version);
						return (
							<Link
								key={instance.version}
								to={`~/apps/${app.id}/instances/${instance.version}`}
								aria-current={active ? "page" : undefined}
								onContextMenu={menu(() =>
									gameMenu(app, { instanceId: instance.version }),
								)}
								className={`relative flex h-8 shrink-0 flex-row items-center gap-2 rounded-nav-item pr-2 pl-12.5 text-[13px] transition-colors duration-150 ease-out-quint ${focusRing} ${
									active
										? "text-fg-strong before:absolute before:inset-y-2 before:left-10.5 before:w-0.5 before:rounded-nav-marker before:bg-nav-marker"
										: "text-fg-subtle hover:bg-nav-hover hover:text-fg-soft"
								}`}
							>
								<span className="grow truncate">
									{instance.name ??
										t("version.label", { version: shownVersion(instance) })}
								</span>
								{instance.name && (
									<span className="shrink-0 text-xs text-fg-faint tabular-nums">
										{shownVersion(instance)}
									</span>
								)}
								{installed && (
									<span
										role="img"
										aria-label={t("library.status.installed")}
										title={t("library.status.installed")}
										className="size-1.5 shrink-0 rounded-dot bg-highlight"
									/>
								)}
							</Link>
						);
					})}
			</div>
		);
	};

	// From an instance's page, Downloads and Settings open in its own settings,
	// like the page's settings button: its other sections and the way back to
	// it stay at hand
	const settingsHref =
		openAppId && openInstanceId
			? `~/apps/${openAppId}/instances/${openInstanceId}/settings`
			: "~/settings";

	// The tools, from every layout: Library and Browse list them in the
	// library one, the others next to Downloads
	const toolsLink = (
		<NavLink
			to="~/tools"
			label={t("tools.title")}
			icon={RiToolsLine}
			activeIcon={RiToolsFill}
			active={page === "tools"}
			compact={compact}
			// A count, not news: the narrow sidebar's dot would read as one
			meta={compact ? undefined : libraryTools.length || undefined}
		/>
	);

	return (
		<nav
			aria-label={t("a11y.main_nav")}
			className={`flex shrink-0 flex-col gap-2 overflow-y-auto border-r border-line bg-sidebar px-2 py-2 text-fg-strong ${compact ? "w-16" : "w-64 max-[56rem]:w-52 max-[42rem]:w-44"}`}
		>
			<div
				className={`flex shrink-0 gap-1 ${compact ? "flex-col" : "flex-row items-center"}`}
			>
				<Link
					to="~/"
					aria-label={compact ? BRAND.name : undefined}
					title={compact ? BRAND.name : undefined}
					className={`flex h-12 min-w-0 flex-row items-center rounded-nav-item transition-colors duration-150 ease-out-quint hover:bg-nav-hover ${focusRing} ${compact ? "justify-center" : "grow px-2"}`}
				>
					{compact ? (
						<img src={BRAND.logo} alt="" className="size-7" />
					) : (
						<BrandMark imgClassName="size-7" labelClassName="text-base" />
					)}
				</Link>
				<button
					type="button"
					onClick={openPalette}
					title={t("palette.button")}
					aria-label={t("palette.button")}
					className={`flex h-10 shrink-0 cursor-pointer items-center justify-center rounded-nav-item text-fg-subtle transition-colors duration-150 ease-out-quint hover:bg-nav-hover hover:text-fg-soft ${focusRing} ${compact ? "" : "w-10"}`}
				>
					<RiSearchLine className="size-4.5" />
				</button>
			</div>
			{layout === "library" && (
				<div className="flex shrink-0 flex-col gap-0.5">
					<NavLink
						to="~/library"
						label={t("nav.library")}
						icon={RiGamepadLine}
						activeIcon={RiGamepadFill}
						active={page === "library"}
						meta={games.length || undefined}
					/>
					<NavLink
						to="~/browse"
						label={t("nav.browse")}
						icon={RiCompass3Line}
						activeIcon={RiCompass3Fill}
						active={page === "browse" && !registryId}
						meta={catalog.length || undefined}
					/>
					{page === "browse" && listedRegistries.length > 1 && (
						<div className="flex flex-col gap-0.5">
							{listedRegistries.map((registry) => {
								const active = registry.id === registryId;
								return (
									<Link
										key={registry.id}
										to={`~/browse/${registry.id}`}
										aria-current={active ? "page" : undefined}
										className={`relative flex h-8 shrink-0 flex-row items-center gap-2 rounded-nav-item pr-2.5 pl-10 text-[13px] transition-colors duration-150 ease-out-quint ${focusRing} ${rowState(
											active,
											"before:inset-y-2 before:-left-2 before:rounded-r-nav-marker",
										)}`}
									>
										<span className="grow truncate">{registry.name}</span>
										<span className="text-xs text-fg-faint tabular-nums">
											{registry.apps.length}
										</span>
									</Link>
								);
							})}
						</div>
					)}
					{registryTools.length > 0 && toolsLink}
				</div>
			)}
			{layout === "library" && listed.length > 0 && (
				<span className="shrink-0 truncate px-2.5 pt-2 text-xs text-fg-faint">
					{t("nav.your_apps")}
				</span>
			)}
			<div
				ref={listRef}
				onScroll={(event) => {
					listScroll = event.currentTarget.scrollTop;
				}}
				className={`flex min-h-24 grow flex-col gap-0.5 overflow-y-auto ${compact ? "" : "-mr-1.5 pr-1.5"}`}
			>
				{flatApp
					? listedInstances(
							flatApp,
							entries,
							flatApp.id === openAppId ? openInstanceId : undefined,
						).map((instance) => versionRow(flatApp, instance))
					: listed.map(compact ? appIcon : appRow)}
			</div>
			<div className="flex shrink-0 flex-col gap-0.5 border-t border-line pt-2">
				{layout !== "library" && registryTools.length > 0 && toolsLink}
				<AuthorStatus compact={compact} />
				<LauncherUpdate compact={compact} />
				<WhatsNewButton compact={compact} />
				<NavLink
					to={`${settingsHref}/downloads`}
					label={t("settings.tabs.downloads")}
					icon={RiDownload2Line}
					activeIcon={RiDownload2Fill}
					active={page === "downloads"}
					compact={compact}
					meta={
						queue !== undefined ? (
							<span className="text-highlight">{`${queue}%`}</span>
						) : failed ? (
							<RiErrorWarningLine
								aria-label={t("version.status.failed")}
								className="size-4 text-danger-fg"
							/>
						) : updates.length ? (
							<span
								className="text-highlight"
								title={t("updates.count", { count: updates.length })}
							>
								{updates.length}
							</span>
						) : undefined
					}
				/>
				<NavLink
					to={`${settingsHref}/launcher`}
					label={t("version.actions.settings")}
					icon={RiSettings3Line}
					activeIcon={RiSettings3Fill}
					active={page === "settings"}
					compact={compact}
				/>
			</div>
		</nav>
	);
};

export type { SidebarProps };
export default Sidebar;
