import {
	RiErrorWarningLine,
	RiInformationLine,
	RiStickyNoteLine,
} from "@remixicon/react";
import { useTranslations } from "use-intl";
import { Link, useLocation } from "wouter";
import PlayHistoryDialog from "#components/dialogs/playHistory.js";
import { useAppSettings, useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import useBrowseFor from "#components/shell/browseFor.js";
import {
	listedInstances,
	useNoSidebar,
	useWithoutBrowse,
} from "#components/shell/games.js";
import { NoticeBox, RegistryNotices } from "#components/shell/notices.js";
import { useToolGames } from "#components/shell/tools.js";
import Select from "#components/ui/select.js";
import { TagList } from "#components/ui/tags.js";
import { useErrors } from "#lib/core/hooks.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import type { GameOffer } from "#lib/library/groups.js";
import { currentNotices } from "#lib/library/notices.js";
import { isOwnGame } from "#lib/library/own.js";
import { platformName, samePlatform } from "#lib/library/platforms.js";
import { shownVersion } from "#lib/library/renamed.js";
import { gameTags } from "#lib/library/tags.js";
import Description from "#pages/apps/[appId]/instances/[instanceId]/components/description.js";
import { RegistryPicker } from "#pages/apps/[appId]/instances/[instanceId]/components/registryPicker.js";
import type { InstanceDownloads } from "#pages/apps/[appId]/instances/[instanceId]/hooks/downloads.js";
import useFacts from "#pages/apps/[appId]/instances/[instanceId]/hooks/facts.js";
import type { InstallCheck } from "#pages/apps/[appId]/instances/[instanceId]/hooks/installCheck.js";
import type { Play } from "#pages/apps/[appId]/instances/[instanceId]/hooks/play.js";
import type { Upgrade } from "#pages/apps/[appId]/instances/[instanceId]/hooks/upgrade.js";

interface InstanceInfoProps extends LaunchTarget {
	downloads: InstanceDownloads;
	install: InstallCheck;
	play: Play;
	upgrade: Upgrade;
	// The registries with this game
	offers: GameOffer[];
	// Where a download that stopped left its files
	unfinishedDir: string | undefined;
}

/** The game's name, figures and tags, in the instance's dock. */
const InstanceInfo = ({
	appId,
	instanceId,
	appData,
	instanceData,
	downloads: { activeDownload, failedDownload },
	install: { installed, installUnknown },
	play: { gameRunning, gamePreparing, updateAvailable },
	upgrade: { delisted, options, newer },
	offers,
	unfinishedDir,
}: InstanceInfoProps) => {
	const t = useTranslations();
	const { errorText } = useErrors();
	const { apps, games, registryOf, toolOf } = useRegistry();
	const { entries } = useLibrary();
	const { note } = useAppSettings(appId).settings;
	const [, setLocation] = useLocation();
	const tool = toolOf(appId);
	const toolGames = useToolGames();
	const gameCount = tool ? toolGames(appId).length : 0;
	const gamesText = gameCount
		? t("tools.games", { count: gameCount })
		: undefined;
	// Before it is installed, another version can be picked here
	const versions =
		tool || installed || installUnknown
			? []
			: listedInstances(appData, entries, instanceId);
	// Those there are games for lead to them, as the tags do
	const platforms = (
		tool ? (tool.platforms ?? []) : appData.platform ? [appData.platform] : []
	).map((platform) => ({
		platform,
		name: platformName(platform),
		linked: games.some((game) => samePlatform(game.platform, platform)),
	}));
	// The game's tags and platform open Browse with the games that have them
	const browseFor = useBrowseFor();
	const facts = useFacts({
		appId,
		instanceId,
		// A tool's page is its only instance's, as an own game's: no version
		// to name
		version: tool || isOwnGame(appId) ? undefined : shownVersion(instanceData),
		developer: appData.developer,
		releasedAt: appData.releasedAt,
		running: gameRunning,
		unfinishedDir,
	});

	// The version's own name, under the game's. A launcher of one game with one
	// version has nothing to tell it from.
	const onlyVersion = useNoSidebar(instanceId);
	const versionName =
		!tool && !onlyVersion && instanceData.name !== appData.name
			? instanceData.name
			: undefined;
	// Tags and platforms sort games: a launcher of one game goes without
	const withoutBrowse = useWithoutBrowse();
	const onlyGame = withoutBrowse && apps.length === 1;
	const description = (
		instanceData.description ??
		appData.description ??
		""
	).trim();
	// Every registry's tags for the game
	const tags = gameTags(
		offers.length ? offers.map(({ app }) => app) : [appData],
	);

	return (
		<div className="dock-info min-w-0">
			<PlayHistoryDialog appId={appId} name={appData.name} />
			<div className="flex min-w-0 flex-col gap-2">
				<h1 className="line-clamp-2 type-heading text-(length:--instance-title-size) leading-tight text-fg-strong">
					{appData.name}
				</h1>
				{versionName && (
					<p className="truncate text-base text-fg-soft @min-[80rem]:text-lg">
						{versionName}
					</p>
				)}
				{description && <Description key={instanceId} text={description} />}
				<RegistryNotices registries={[registryOf(appId)]} />
				{currentNotices([appData.notice, instanceData.notice]).map((notice) => (
					<NoticeBox key={notice.text} notice={notice} />
				))}
				{note && (
					<p className="flex max-w-prose flex-row items-start gap-1.5 text-sm text-fg-soft">
						<RiStickyNoteLine
							aria-label={t("look.note")}
							className="mt-0.5 size-4 shrink-0 text-fg-subtle"
						/>
						<span className="line-clamp-4 min-w-0 whitespace-pre-line select-text wrap-anywhere">
							{note}
						</span>
					</p>
				)}
				{delisted && (
					<p className="flex max-w-prose flex-row items-start gap-1.5 text-sm text-fg-soft">
						<RiInformationLine className="mt-0.5 size-4 shrink-0" />
						<span className="min-w-0">
							{[
								installed || installUnknown
									? t("version.unlisted.notice")
									: t("version.unlisted.unfinished"),
								!options.length && t("version.unlisted.no_current"),
							]
								.filter(Boolean)
								.join(" ")}
						</span>
					</p>
				)}
				{failedDownload && !activeDownload && (
					<p
						role="alert"
						className="flex max-w-prose flex-row items-start gap-1.5 text-sm text-danger-fg"
					>
						<RiErrorWarningLine className="mt-0.5 size-4 shrink-0" />
						<span className="min-w-0 wrap-anywhere">
							{errorText(failedDownload.error, {
								params: { game: appData.name },
							})}
						</span>
					</p>
				)}
				{facts.length > 0 && (
					<dl className="flex flex-row flex-wrap gap-x-7 gap-y-2 pt-0.5">
						{facts.map((fact) => (
							<div
								key={fact.label}
								title={fact.title}
								className={`min-w-0 flex-col gap-0.5 ${fact.inCards ? "[display:var(--instance-played-display)]" : "flex"}`}
							>
								<dt className="text-xs text-fg-subtle">{fact.label}</dt>
								<dd className="truncate text-sm font-medium text-fg tabular-nums @min-[80rem]:text-base">
									{fact.version && versions.length > 1 ? (
										<Select
											size="sm"
											value={instanceId}
											options={versions.map((instance) => ({
												value: instance.version,
												label: instance.name
													? `${instance.name} (${shownVersion(instance)})`
													: shownVersion(instance),
											}))}
											onChange={(version) =>
												setLocation(`~/apps/${appId}/instances/${version}`)
											}
											aria-label={t("details.pick_version")}
											className="w-52"
										/>
									) : fact.onOpen ? (
										<button
											type="button"
											aria-label={`${fact.label}: ${fact.value}. ${t("history.open")}`}
											onClick={fact.onOpen}
											className="cursor-pointer rounded-chip underline decoration-line-strong decoration-dotted underline-offset-2 outline-none transition-colors duration-150 hover:text-fg-strong hover:decoration-fg-subtle focus-visible:ring-2 focus-visible:ring-focus/60"
										>
											{fact.value}
										</button>
									) : (
										fact.value
									)}
								</dd>
							</div>
						))}
					</dl>
				)}
				{(gamesText ||
					updateAvailable ||
					gamePreparing ||
					(installed && newer)) && (
					<span className="text-sm text-fg-muted tabular-nums">
						{[
							gamesText,
							updateAvailable && (
								<span key="update" className="text-highlight">
									{t("version.update_available")}
								</span>
							),
							installed && newer && (
								<Link
									key="newer"
									to={`~/apps/${appId}/instances/${newer.version}`}
									title={newer.name ?? shownVersion(newer)}
									className="rounded-chip text-highlight underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-focus/60"
								>
									{t("version.newer_available")}
								</Link>
							),
							gamePreparing && t("version.preparing_runtime"),
						]
							.filter(Boolean)
							.flatMap((part, index) => (index ? [" · ", part] : [part]))}
					</span>
				)}
				{!onlyGame && (
					<TagList
						platforms={platforms}
						tags={tool ? [] : tags}
						onPlatform={browseFor && ((platform) => browseFor({ platform }))}
						onTag={browseFor && ((tag) => browseFor({ tag }))}
					/>
				)}
				{offers.length > 1 && (
					<RegistryPicker appId={appId} offers={offers} installed={installed} />
				)}
			</div>
		</div>
	);
};

export default InstanceInfo;
