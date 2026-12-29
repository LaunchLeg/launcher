import { useRef, useState } from "react";
import { Redirect, useParams } from "wouter";
import CancelDownloadDialog from "#components/dialogs/cancelDownload.js";
import { useDownload } from "#components/providers/download.js";
import { useInstance, useMovedTo } from "#components/providers/instance.js";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { FULLSCREEN } from "#components/shell/fullscreen.js";
import { cssUrl } from "#lib/core/css.js";
import { openingInstance } from "#lib/instance/variants.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import { gameOf } from "#lib/library/groups.js";
import InstanceActions from "#pages/apps/[appId]/instances/[instanceId]/components/actions.js";
import InstanceCards from "#pages/apps/[appId]/instances/[instanceId]/components/cards/index.js";
import InstallDialog from "#pages/apps/[appId]/instances/[instanceId]/components/download/install.js";
import DownloadProgress from "#pages/apps/[appId]/instances/[instanceId]/components/download/progress.js";
import FullscreenGame from "#pages/apps/[appId]/instances/[instanceId]/components/fullscreen.js";
import InstanceInfo from "#pages/apps/[appId]/instances/[instanceId]/components/info.js";
import LaunchLinkDialog from "#pages/apps/[appId]/instances/[instanceId]/components/launchLink.js";
import { RequiredModDialog } from "#pages/apps/[appId]/instances/[instanceId]/components/requiredMods.js";
import StickyBar from "#pages/apps/[appId]/instances/[instanceId]/components/stickyBar.js";
import TopBar from "#pages/apps/[appId]/instances/[instanceId]/components/topBar.js";
import UpgradeDialog from "#pages/apps/[appId]/instances/[instanceId]/components/upgrade.js";
import useCancelDownload, {
	CANCEL_DOWNLOAD_DIALOG,
} from "#pages/apps/[appId]/instances/[instanceId]/hooks/cancelDownload.js";
import useInstanceDownloads from "#pages/apps/[appId]/instances/[instanceId]/hooks/downloads.js";
import useDownloadEstimate from "#pages/apps/[appId]/instances/[instanceId]/hooks/estimate.js";
import useInstallFolder from "#pages/apps/[appId]/instances/[instanceId]/hooks/folder.js";
import useInstallCheck from "#pages/apps/[appId]/instances/[instanceId]/hooks/installCheck.js";
import useLinkLaunch from "#pages/apps/[appId]/instances/[instanceId]/hooks/linkLaunch.js";
import useModPicks from "#pages/apps/[appId]/instances/[instanceId]/hooks/modPicks.js";
import useOutdated from "#pages/apps/[appId]/instances/[instanceId]/hooks/outdated.js";
import usePickState from "#pages/apps/[appId]/instances/[instanceId]/hooks/pickState.js";
import usePlay from "#pages/apps/[appId]/instances/[instanceId]/hooks/play.js";
import useGamePresets from "#pages/apps/[appId]/instances/[instanceId]/hooks/presets.js";
import knownSize from "#pages/apps/[appId]/instances/[instanceId]/hooks/size.js";
import useInstallSpace from "#pages/apps/[appId]/instances/[instanceId]/hooks/space.js";
import useStartInstall from "#pages/apps/[appId]/instances/[instanceId]/hooks/startInstall.js";
import useGameTools from "#pages/apps/[appId]/instances/[instanceId]/hooks/tools.js";
import useUpgrade from "#pages/apps/[appId]/instances/[instanceId]/hooks/upgrade.js";
import useVariant from "#pages/apps/[appId]/instances/[instanceId]/hooks/variant.js";
import InstanceLayout from "#pages/apps/[appId]/layout.js";

// The instance once its app and instance are known (see Instance below).
// Switching to another instance keeps it mounted: the effects keyed on
// appId and instanceId reset what belongs to the one shown before.
const InstanceView = ({
	fullscreen,
	...target
}: LaunchTarget & { fullscreen: boolean }) => {
	const { appId, instanceId, appData, instanceData } = target;
	const { catalog, registries, registryOf } = useRegistry();
	const { downloadState } = useDownload();
	const [customizing, setCustomizing] = useState(false);
	const dock = useRef<HTMLDivElement>(null);
	const library = useLibrary();

	const pickState = usePickState(appId, instanceId);
	const folder = useInstallFolder(appId, instanceId, pickState.pickedTool);
	const { savedEntry, instanceDir } = folder;
	// What the download dialog shows the download takes
	const estimate = useDownloadEstimate(appData.name);
	const downloads = useInstanceDownloads(appId, instanceId, instanceDir);
	const { downloadStatus, activeDownload, downloadsIdle } = downloads;
	const space = useInstallSpace(appData, instanceId, instanceDir);
	const install = useInstallCheck({
		...target,
		folder,
		downloadsIdle,
		// The sizes read for it no longer hold
		onCheck: estimate.reset,
	});
	const { installed } = install;
	const outdated = useOutdated({
		...target,
		installed,
		downloadsIdle,
	});

	const { cancellable, askCancel } = useCancelDownload({
		appId,
		instanceId,
		instanceDir,
		downloads,
	});

	const tools = useGameTools({
		...target,
		folder,
		pickState,
	});
	const variants = useVariant({
		...target,
		pickState,
		installed,
		noTool: tools.noTool,
	});
	const { variant } = variants;
	const presets = useGamePresets({
		...target,
		variant,
		tool: tools.neededTool,
	});
	const play = usePlay({
		...target,
		folder,
		install,
		outdated,
		variant,
	});
	const {
		busy,
		setBusy,
		gameStarting,
		startGame,
		umuDialog,
		toolDialog,
		savesDialog,
		modsDialog,
	} = play;
	const { linkArgs, setLinkArgs } = useLinkLaunch(appId, instanceId, startGame);

	const mods = useModPicks({
		...target,
		pickState,
		variants,
		estimate,
	});
	// A download that stopped before it finished: its files are still there
	const unfinished = !installed && savedEntry?.status === "incomplete";
	const start = useStartInstall({
		...target,
		folder,
		install,
		space,
		pickState,
		tools,
		variants,
		mods,
		estimate,
		setBusy,
	});

	const upgrade = useUpgrade(target);

	const size =
		installed || upgrade.delisted
			? undefined
			: knownSize(instanceData, variant, variants.choicePicks);

	// The registries with this game, when there are several. One that hides
	// every version of it has no page to open.
	const offers =
		gameOf(catalog, appId)?.offers.filter(
			({ app }) => app.id === appId || openingInstance(app),
		) ?? [];

	const actions = (
		<InstanceActions
			downloads={downloads}
			install={install}
			tools={tools}
			variants={variants}
			mods={mods}
			play={play}
			presets={presets}
			start={start}
			upgrade={upgrade}
			instanceDir={instanceDir}
			size={size}
			unfinished={unfinished}
			own={savedEntry?.own && savedEntry}
			mainOnly={fullscreen}
			onCancel={askCancel}
		/>
	);

	const progress = activeDownload && (
		<DownloadProgress
			downloadStatus={downloadStatus}
			downloadState={downloadState}
			installed={installed}
			transferRate={downloads.transferRate}
			torrentPeers={downloads.torrentPeers}
			instanceDir={instanceDir}
			large={fullscreen}
			onCancel={askCancel}
		/>
	);
	const dialogs = (
		<>
			<LaunchLinkDialog
				game={appData.name}
				linkArgs={linkArgs}
				onClose={() => setLinkArgs([])}
				disabled={library.loading || busy || gameStarting}
				onLaunch={(args) => startGame(args, true)}
			/>
			{umuDialog}
			{toolDialog}
			{savesDialog}
			{modsDialog}
			<CancelDownloadDialog
				id={CANCEL_DOWNLOAD_DIALOG}
				game={instanceData.name ?? appData.name}
				installDir={instanceDir}
				// Finished or patching meanwhile: nothing to stop any more
				onConfirm={() => cancellable}
			/>
			<InstallDialog
				{...target}
				offers={offers}
				steamWanted={
					!installed && !unfinished && !activeDownload && !space.replaced.length
				}
				folder={folder}
				space={space}
				pickState={pickState}
				tools={tools}
				variants={variants}
				mods={mods}
				estimate={estimate}
				start={start}
			/>
			<UpgradeDialog game={appData.name} upgrade={upgrade} />
			<RequiredModDialog
				appData={appData}
				instanceData={instanceData}
				variant={variant}
				pickState={pickState}
				mods={mods}
				busy={busy}
				onConfirm={start.installRequired}
			/>
		</>
	);

	if (fullscreen)
		return (
			<FullscreenGame
				{...target}
				installed={installed}
				updateAvailable={play.updateAvailable}
				size={size?.bytes}
				offers={offers}
				actions={actions}
				progress={progress}
				dialogs={dialogs}
			/>
		);

	return (
		<InstanceLayout>
			<StickyBar app={appData} dock={dock}>
				{actions}
			</StickyBar>
			<div className="flex min-h-0 grow scroll-pt-16 flex-col overflow-y-auto text-fg-strong">
				<div
					className="relative flex min-h-(--instance-hero-min-height) shrink-0 grow flex-col bg-center bg-cover"
					style={{
						// The fallback shows while the art loads, and stays when it fails
						backgroundImage: `${cssUrl(instanceData?.assets?.background ?? appData.assets.background)}, var(--art-fallback)`,
					}}
				>
					{/* Neutral shade so text and controls read on any artwork */}
					<div
						aria-hidden="true"
						className="pointer-events-none absolute inset-x-0 top-0 h-20 opacity-(--shade-top-opacity) bg-linear-to-b from-canvas/50 to-transparent"
					/>
					{dialogs}
					<TopBar
						app={appData}
						instanceId={instanceId}
						customizing={customizing}
						onCustomize={() => setCustomizing(!customizing)}
					/>

					{/* The dock: name, buttons and download, laid out by the theme
				    (see --dock-* in app.css) */}
					<div className="relative mt-auto">
						{/* As tall as the dock, whose description can be opened */}
						<div
							aria-hidden="true"
							className="pointer-events-none absolute inset-x-0 bottom-0 h-[max(18rem,100%+6rem)] opacity-(--shade-bottom-opacity) bg-linear-to-t from-canvas via-canvas/75 via-[percentage:calc(100%-9rem)] to-transparent"
						/>
						<div
							ref={dock}
							className="dock relative"
							data-busy={activeDownload ? "" : undefined}
						>
							<InstanceInfo
								{...target}
								downloads={downloads}
								install={install}
								play={play}
								upgrade={upgrade}
								offers={offers}
								unfinishedDir={
									unfinished && !activeDownload
										? savedEntry?.installPath
										: undefined
								}
							/>
							{actions}
							{progress}
						</div>
					</div>
				</div>
				<InstanceCards
					{...target}
					offer={
						installed ||
						install.installUnknown ||
						savedEntry?.own ||
						upgrade.delisted
							? undefined
							: {
									size,
									tools,
									// The page offers a pick of several under the name
									registry:
										registries.length > 1 && offers.length < 2
											? registryOf(appId)?.name
											: undefined,
								}
					}
					install={install}
					space={space}
					play={play}
					entry={savedEntry}
					customizing={customizing}
					onDone={() => setCustomizing(false)}
				/>
			</div>
		</InstanceLayout>
	);
};

// Waits for the registry, and leaves for the app list when the app or the
// instance is not in it (any more: a registry refresh can drop one). The
// view's hooks only ever run with both known.
const Instance = ({ fullscreen = false }: { fullscreen?: boolean }) => {
	const { loading } = useRegistry();
	const { appId, instanceId } = useParams();
	// The entry is read again with library.getEntry where it may have changed
	const { appData, instanceData } = useInstance(appId, instanceId);
	const movedTo = useMovedTo();
	if (!appId || !instanceId) return <Redirect to="~/apps" />;
	if (loading) return null;
	if (!appData || !instanceData)
		return (
			<Redirect
				to={fullscreen ? `~${FULLSCREEN}` : movedTo(appId, instanceId)}
			/>
		);
	return (
		<InstanceView
			// Another game is a new page; another version of it is not
			key={appId}
			appId={appId}
			instanceId={instanceId}
			appData={appData}
			instanceData={instanceData}
			fullscreen={fullscreen}
		/>
	);
};

export default Instance;
