import {
	RiArrowDownSLine,
	RiCloseLine,
	RiDownloadLine,
	RiEqualizerLine,
	RiFolderOpenLine,
	RiPlayFill,
	RiPlayLine,
	RiPuzzle2Line,
	RiRefreshLine,
	RiSettings3Line,
	RiStopFill,
} from "@remixicon/react";
import { useTranslations } from "use-intl";
import { Link } from "wouter";
import { openOwnGame } from "#components/dialogs/ownGame.js";
import { useDownload } from "#components/providers/download.js";
import { useLibrary } from "#components/providers/library.js";
import Button, { buttonClass } from "#components/ui/button.js";
import { useContextMenu } from "#components/ui/contextMenu.js";
import { openDialog } from "#components/ui/dialog.js";
import HoldButton from "#components/ui/holdButton.js";
import AppLogo from "#components/ui/logo.js";
import { bytesToSize } from "#lib/core/utils.js";
import { hostOsName } from "#lib/instance/variants.js";
import { REQUIRED_MOD_DIALOG } from "#pages/apps/[appId]/instances/[instanceId]/components/requiredMods.js";
import type { InstanceDownloads } from "#pages/apps/[appId]/instances/[instanceId]/hooks/downloads.js";
import type { InstallCheck } from "#pages/apps/[appId]/instances/[instanceId]/hooks/installCheck.js";
import type { ModPicks } from "#pages/apps/[appId]/instances/[instanceId]/hooks/modPicks.js";
import type { Play } from "#pages/apps/[appId]/instances/[instanceId]/hooks/play.js";
import type { GamePresets } from "#pages/apps/[appId]/instances/[instanceId]/hooks/presets.js";
import type { KnownSize } from "#pages/apps/[appId]/instances/[instanceId]/hooks/size.js";
import type { StartInstall } from "#pages/apps/[appId]/instances/[instanceId]/hooks/startInstall.js";
import type { GameTools } from "#pages/apps/[appId]/instances/[instanceId]/hooks/tools.js";
import type { Upgrade } from "#pages/apps/[appId]/instances/[instanceId]/hooks/upgrade.js";
import type { Variants } from "#pages/apps/[appId]/instances/[instanceId]/hooks/variant.js";
import { DownloadStatus } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";

// The instance's main action (Launch, Stop, Download): same edge and shadow
// as the controls around it on the artwork
const heroAction = "shrink-0 shadow-(--shadow-hero)";

interface InstanceActionsProps {
	downloads: InstanceDownloads;
	install: InstallCheck;
	tools: GameTools;
	variants: Variants;
	mods: ModPicks;
	play: Play;
	presets: GamePresets;
	start: StartInstall;
	upgrade: Upgrade;
	instanceDir: string | undefined;
	// What installing it takes, when the registry says
	size: KnownSize | undefined;
	// A download of it stopped before it finished
	unfinished: boolean;
	// The game, when the player added it from this computer
	own: LibraryEntry | undefined;
	// Only the main button, for the full screen view
	mainOnly?: boolean;
	onCancel: () => void;
}

/** The instance's buttons: what there is to do with it as it is now. */
const InstanceActions = ({
	downloads: { activeDownload, failedDownload, onHold },
	install: { installed, needsMod, installUnknown },
	tools: { runnableTools, neededTool, noTool, toolMenu },
	variants: { supported, variant },
	mods: { groupChoices },
	play: {
		busy,
		gameRunning,
		gameStarting,
		updateAvailable,
		updatesFirst,
		startGame,
		stopGame,
		startUpdate,
	},
	presets,
	start: { openDownload },
	upgrade,
	instanceDir,
	size,
	unfinished,
	own,
	mainOnly = false,
	onCancel,
}: InstanceActionsProps) => {
	const t = useTranslations();
	const { retry } = useDownload();
	const library = useLibrary();
	// The other way than the Launch button's own
	const launchMenu = useContextMenu()(() => [
		updatesFirst
			? {
					label: t("version.launch_as_is"),
					icon: RiPlayLine,
					onSelect: () => {
						startGame([], false, "none");
					},
				}
			: {
					label: t("version.launch_updated"),
					icon: RiRefreshLine,
					onSelect: () => {
						startGame([], false, "first");
					},
				},
	]);

	const presetTitle = presets.names.length
		? t("version.presets.picked", { names: presets.names.join(", ") })
		: t("version.presets.pick");

	// An installed game whose downloads all stand still can be played: a
	// launch brings what it needs itself
	const playable = installed && onHold;

	// A version no longer listed gives its place to one that is
	const upgradeButton = upgrade.delisted && upgrade.options.length > 0 && (
		<Button
			variant={installed ? "secondary" : "primary"}
			size="lg"
			className={heroAction}
			disabled={library.loading || busy || upgrade.busy}
			onClick={upgrade.ask}
		>
			<RiRefreshLine />
			<span>
				{upgrade.options.length === 1
					? t("version.unlisted.update_to", {
							version: upgrade.options[0].version,
						})
					: t("version.update")}
			</span>
		</Button>
	);

	return (
		<div
			data-focus-first
			className="dock-actions flex shrink-0 flex-row items-center gap-2"
		>
			{/* Themes that hide the icon buttons on the artwork show this */}
			{!mainOnly && (
				<span className="[display:var(--dock-settings-display)]">
					<Link
						to="/settings"
						title={t("version.actions.settings")}
						aria-label={t("version.actions.settings")}
						className={buttonClass(
							"secondary",
							"lg",
							// Only its icon in a narrow dock, which leaves the name its room
							`${heroAction} @max-[56rem]/dock:w-(--button-lg-height) @max-[56rem]/dock:px-0!`,
						)}
					>
						<RiSettings3Line />
						<span className="@max-[56rem]/dock:hidden">
							{t("version.actions.settings")}
						</span>
					</Link>
				</span>
			)}
			{activeDownload && !playable ? (
				// Themes without a Cancel inside the download card show this
				!mainOnly &&
				activeDownload.status !== DownloadStatus.Patching &&
				instanceDir && (
					<span className="[display:var(--dock-cancel-display)]">
						<Button
							size="lg"
							className={heroAction}
							title={
								activeDownload.moveTo
									? t("move.cancel")
									: activeDownload.copyFrom
										? t("steam_copy.cancel")
										: t("version.download.cancel")
							}
							aria-label={
								activeDownload.moveTo
									? t("move.cancel")
									: activeDownload.copyFrom
										? t("steam_copy.cancel")
										: t("version.download.cancel")
							}
							onClick={onCancel}
						>
							<RiCloseLine />
							<span>{t("common.cancel")}</span>
						</Button>
					</span>
				)
			) : installed && gameRunning ? (
				<HoldButton
					variant="danger"
					size="lg"
					className={heroAction}
					disabled={busy}
					onHold={stopGame}
				>
					<RiStopFill />
					<span>{t("version.stop")}</span>
				</HoldButton>
			) : failedDownload && !installed ? (
				<>
					<Button size="lg" className={heroAction} onClick={onCancel}>
						<RiCloseLine />
						<span>{t("common.cancel")}</span>
					</Button>
					<Button
						variant="primary"
						size="lg"
						className={heroAction}
						onClick={() => retry(failedDownload.installDir)}
					>
						<RiRefreshLine />
						<span>{t("version.download.retry")}</span>
					</Button>
				</>
			) : installed ? (
				<>
					{!mainOnly && upgradeButton}
					{!mainOnly && failedDownload && (
						<Button
							size="lg"
							className={heroAction}
							onClick={() => retry(failedDownload.installDir)}
						>
							<RiRefreshLine />
							<span>{t("version.download.retry")}</span>
						</Button>
					)}
					{!mainOnly && updateAvailable && !failedDownload && (
						<Button
							size="lg"
							className={heroAction}
							disabled={busy}
							onClick={startUpdate}
						>
							<RiRefreshLine />
							<span>{t("version.update")}</span>
						</Button>
					)}
					{!mainOnly && runnableTools.length > 1 && neededTool && (
						<Button
							size="lg"
							className={`${heroAction} gap-1 px-2.5!`}
							disabled={busy || gameStarting}
							title={t("version.open_with", {
								tool: neededTool.name,
							})}
							aria-label={t("version.open_with", {
								tool: neededTool.name,
							})}
							aria-haspopup="menu"
							onClick={toolMenu}
						>
							<AppLogo
								src={neededTool.assets.logo}
								name={neededTool.name}
								className="size-6"
							/>
							<RiArrowDownSLine className="size-4!" />
						</Button>
					)}
					{!mainOnly && presets.offered && (
						<span className="[display:var(--dock-presets-display)]">
							<Button
								size="lg"
								className={`${heroAction} w-(--button-lg-height) px-0!`}
								disabled={library.loading || busy || gameStarting}
								title={presetTitle}
								aria-label={presetTitle}
								aria-haspopup="menu"
								onClick={presets.presetMenu}
							>
								<RiEqualizerLine />
							</Button>
						</span>
					)}
					{!mainOnly && updateAvailable && (
						<Button
							size="lg"
							className={`${heroAction} px-2.5!`}
							disabled={library.loading || busy || gameStarting}
							title={t("version.launch_more")}
							aria-label={t("version.launch_more")}
							aria-haspopup="menu"
							onClick={launchMenu}
						>
							<RiArrowDownSLine className="size-4!" />
						</Button>
					)}
					<Button
						variant="primary"
						size="lg"
						className={heroAction}
						// Launch args come from the library, so wait for it to load
						disabled={library.loading || busy || gameStarting}
						onClick={() => startGame()}
					>
						<RiPlayFill />
						<span>
							{gameStarting ? t("version.starting") : t("version.launch")}
						</span>
					</Button>
				</>
			) : installUnknown ? (
				<Button size="lg" className={heroAction} disabled>
					{t("version.checking")}
				</Button>
			) : own ? (
				// Its file is gone, or was moved
				<>
					<span className="px-1.5 text-sm text-fg-soft">
						{t("library.own.missing")}
					</span>
					<Button
						variant="primary"
						size="lg"
						className={heroAction}
						onClick={() => openOwnGame(own)}
					>
						<RiFolderOpenLine />
						{t("library.own.pick_file")}
					</Button>
				</>
			) : upgrade.delisted && !needsMod ? (
				// Nothing downloads it any more
				upgradeButton
			) : needsMod ? (
				<Button
					variant="primary"
					size="lg"
					className={heroAction}
					disabled={library.loading || busy}
					onClick={() => openDialog(REQUIRED_MOD_DIALOG)}
				>
					<RiPuzzle2Line />
					<span>
						{t("version.required_mod.button", {
							group: groupChoices.map((c) => c.group.name).join(", "),
						})}
					</span>
				</Button>
			) : (
				<>
					{size && variant && !unfinished && (
						<span
							title={
								size.onDisk
									? t("version.download.size.disk")
									: t("version.download.size.download")
							}
							className="px-1.5 text-sm text-fg-soft tabular-nums"
						>
							{bytesToSize(size.bytes)}
						</span>
					)}
					<Button
						variant="primary"
						size="lg"
						className={heroAction}
						// Nothing in this instance runs on this machine, or this
						// launcher can't install it
						disabled={!variant || !supported}
						title={supported ? undefined : t("version.unsupported.hint")}
						onClick={openDownload}
					>
						<RiDownloadLine />
						{!supported
							? t("version.unsupported.button")
							: variant
								? unfinished
									? t("version.download.resume")
									: t("version.install")
								: noTool
									? t("version.no_tool", { os: hostOsName() })
									: t("version.unavailable", { os: hostOsName() })}
					</Button>
				</>
			)}
		</div>
	);
};

export default InstanceActions;
