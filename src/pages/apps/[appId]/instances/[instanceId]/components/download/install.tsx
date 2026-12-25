import { useLibrary } from "#components/providers/library.js";
import { instanceFiles, instanceSteps } from "#lib/instance/choices.js";
import { steamVersion, useSteamGame } from "#lib/instance/steamCopy.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import type { GameOffer } from "#lib/library/groups.js";
import { NO_PICKS } from "#lib/mods/addons.js";
import { availableMods, modSteps } from "#lib/mods/core.js";
import { modVersion } from "#lib/mods/parts.js";
import { hasScripts, patchesFor } from "#lib/patches/run.js";
import AddonPicker from "#pages/apps/[appId]/instances/[instanceId]/components/download/addons.js";
import DownloadDialog from "#pages/apps/[appId]/instances/[instanceId]/components/download/dialog.js";
import ModOptionsPicker from "#pages/apps/[appId]/instances/[instanceId]/components/download/sources.js";
import SteamCopy from "#pages/apps/[appId]/instances/[instanceId]/components/download/steam.js";
import ToolPicker from "#pages/apps/[appId]/instances/[instanceId]/components/download/tool.js";
import { RegistryChoice } from "#pages/apps/[appId]/instances/[instanceId]/components/registryPicker.js";
import { RequiredModPicker } from "#pages/apps/[appId]/instances/[instanceId]/components/requiredMods.js";
import type { DownloadEstimate } from "#pages/apps/[appId]/instances/[instanceId]/hooks/estimate.js";
import type { InstallFolder } from "#pages/apps/[appId]/instances/[instanceId]/hooks/folder.js";
import useModOptions from "#pages/apps/[appId]/instances/[instanceId]/hooks/modOptions.js";
import type { ModPicks } from "#pages/apps/[appId]/instances/[instanceId]/hooks/modPicks.js";
import type { PickState } from "#pages/apps/[appId]/instances/[instanceId]/hooks/pickState.js";
import type { InstallSpace } from "#pages/apps/[appId]/instances/[instanceId]/hooks/space.js";
import type { StartInstall } from "#pages/apps/[appId]/instances/[instanceId]/hooks/startInstall.js";
import type { GameTools } from "#pages/apps/[appId]/instances/[instanceId]/hooks/tools.js";
import type { Variants } from "#pages/apps/[appId]/instances/[instanceId]/hooks/variant.js";
import { isPatchStep } from "#schema/download.js";

interface InstallDialogProps extends LaunchTarget {
	// The registries with this game
	offers: GameOffer[];
	// Whether to look for a copy of it in Steam
	steamWanted: boolean;
	folder: InstallFolder;
	space: InstallSpace;
	pickState: PickState;
	tools: GameTools;
	variants: Variants;
	mods: ModPicks;
	estimate: DownloadEstimate;
	start: StartInstall;
}

/** The download dialog of an instance, with everything there is to pick. */
const InstallDialog = ({
	appId,
	instanceId,
	appData,
	instanceData,
	offers,
	steamWanted,
	folder: { instanceDir, setInstanceDir, folderTool },
	space: { replaced, freedBytes, diskSpace },
	pickState,
	tools: { runnableTools, neededTool, missingTool, toolInstalled, pickTool },
	variants: { variants, variant, choices, choicePicks, choicesFor },
	mods,
	estimate,
	start: { shortcuts, changeShortcuts, startDownload },
}: InstallDialogProps) => {
	const library = useLibrary();
	const {
		addonPicks,
		setAddonPicks,
		setModOptions,
		withTool,
		setWithTool,
		setChosenVariant,
		setChosenOptions,
	} = pickState;
	const {
		groupChoices,
		picks,
		pickGroupMod,
		addons,
		addonIsOn,
		pickAddon,
		pickAddons,
		addonBlockers,
		addonSize,
		dialogModPicks,
		steamDownloadsFor,
		otherDownloadsFor,
	} = mods;
	const { modOptionRows, pickDialogVersion, pickModSource } = useModOptions({
		appData,
		instanceData,
		variant,
		pickState,
		mods,
		estimate,
	});
	// The updates and DLC show their versions and sources in their own rows
	const otherOptionRows = modOptionRows.filter(
		({ mod }) => !addons.includes(mod),
	);
	const steamDownloads = variant ? steamDownloadsFor(variant) : [];
	const otherDownloads = variant ? otherDownloadsFor(variant) : [];
	// Whether the instance's patches run scripts, after installing or before
	// a launch. Each is shown before it runs; the download dialog says so up
	// front.
	const installRunsScripts =
		!!variant &&
		hasScripts(
			[
				...instanceSteps(
					appData,
					instanceData,
					{ appId, instanceId, installDir: "", os: variant },
					choicesFor(variant),
				),
				// The mods' tasks, of the ones that will be on (the updates and
				// DLC checked in the dialog included)
				...modSteps(
					availableMods(appData, instanceData, variant).filter(addonIsOn),
					dialogModPicks(),
					{
						appId,
						instanceId,
						installDir: "",
						os: variant,
					},
				),
			]
				.filter(isPatchStep)
				.map((step) => step.patch)
				.concat(patchesFor(appData, instanceData, variant, "launch")),
		);

	const {
		manifestReady,
		probesDone,
		sizeUnknown,
		diskUnknown,
		downloadBytes,
		diskBytes,
		diskEstimated,
		notEnoughSpace,
	} = estimate.estimate(
		steamDownloads,
		otherDownloads,
		diskSpace,
		instanceData.size,
	);

	// The game in Steam's library, to copy rather than download. Not over an
	// older version or a download that began: its files are there already.
	const steamGame = useSteamGame(appData, instanceData, variant, steamWanted);

	return (
		<DownloadDialog
			game={instanceData.name ?? appData.name}
			registryChoice={
				offers.length > 1 && <RegistryChoice appId={appId} offers={offers} />
			}
			steam={
				steamGame && (
					<SteamCopy
						game={steamGame}
						version={
							variant &&
							steamVersion(
								steamGame,
								instanceFiles(instanceData, variant, choicePicks),
							)
						}
						diskSpace={diskSpace}
						disabled={library.loading || !variant}
						onCopy={() => startDownload(steamGame)}
					/>
				)
			}
			variants={variants}
			variant={variant}
			onVariantChange={(os) => {
				setChosenVariant(os);
				setAddonPicks(NO_PICKS);
				setModOptions({});
				estimate.loadSizes(otherDownloadsFor(os, undefined, NO_PICKS, {}));
				estimate.loadManifests(steamDownloadsFor(os, undefined, NO_PICKS, {}));
			}}
			choices={choices}
			picks={choicePicks}
			onChoiceChange={(choiceId, optionId) => {
				const wanted = { [choiceId]: optionId };
				setChosenOptions((prev) => ({ ...prev, ...wanted }));
				if (!variant) return;
				estimate.loadSizes(otherDownloadsFor(variant, wanted));
				estimate.loadManifests(steamDownloadsFor(variant, wanted));
			}}
			instanceDir={instanceDir}
			onInstanceDirChange={setInstanceDir}
			folderTool={folderTool}
			installRunsScripts={installRunsScripts}
			manifestReady={manifestReady}
			probesDone={probesDone}
			diskSpace={diskSpace}
			freedBytes={freedBytes}
			replacing={replaced.map((entry) => ({
				name:
					appData.instances.find(
						(instance) => instance.version === entry.instanceId,
					)?.name ?? entry.instanceId,
				folder: entry.installPath,
			}))}
			carriesKept={!!appData.keep?.length}
			downloadBytes={downloadBytes}
			diskBytes={diskBytes}
			sizeUnknown={sizeUnknown}
			diskUnknown={diskUnknown}
			diskEstimated={diskEstimated}
			notEnoughSpace={notEnoughSpace}
			loading={library.loading}
			requiredMods={
				groupChoices.length > 0 && (
					<RequiredModPicker
						choices={groupChoices}
						picks={picks}
						onPick={pickGroupMod}
					/>
				)
			}
			tool={
				neededTool &&
				(runnableTools.length > 1 || missingTool) && (
					<ToolPicker
						tools={runnableTools}
						picked={neededTool}
						onPick={pickTool}
						installed={toolInstalled}
						withTool={withTool}
						onWithTool={setWithTool}
					/>
				)
			}
			addons={
				addons.length > 0 && (
					<AddonPicker
						game={appData.name}
						addons={addons}
						isOn={addonIsOn}
						onToggle={pickAddon}
						onToggleAll={pickAddons}
						optionOf={(mod) =>
							modOptionRows.find((option) => option.mod.id === mod.id)
						}
						onVersion={pickDialogVersion}
						onPick={pickModSource}
						versionName={(mod) => {
							const picked = addonPicks.versions[mod.id];
							return (
								picked
									? mod.versions?.find((v) => v.id === picked)
									: variant &&
										modVersion(
											mod,
											library.getEntry(appId, instanceId),
											variant,
										)
							)?.name;
						}}
						sizeOf={addonSize}
						blockedBy={(mod) => {
							const blockers = addonBlockers(mod);
							return blockers.length
								? blockers.map((m) => m.name).join(", ")
								: undefined;
						}}
					/>
				)
			}
			modOptions={
				otherOptionRows.length > 0 && (
					<ModOptionsPicker
						options={otherOptionRows}
						onVersion={pickDialogVersion}
						onPick={pickModSource}
					/>
				)
			}
			shortcuts={shortcuts}
			onShortcutsChange={changeShortcuts}
			onDownload={() => startDownload()}
		/>
	);
};

export default InstallDialog;
