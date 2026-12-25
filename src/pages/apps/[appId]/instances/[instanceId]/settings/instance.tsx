import { platform } from "@tauri-apps/plugin-os";
import { useState } from "react";
import { useTranslations } from "use-intl";
import { useParams } from "wouter";
import { useInstance } from "#components/providers/instance.js";
import { useAppSettings } from "#components/providers/library.js";
import { useRunning, useRunningGuard } from "#components/providers/running.js";
import { useSaves } from "#components/providers/saves.js";
import { PendingBar } from "#components/settings/draft.js";
import { SettingRow } from "#components/ui/settings.js";
import Switch from "#components/ui/switch.js";
import { currentVariant, launchFile } from "#lib/instance/variants.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import { instanceExecutable } from "#lib/mods/core.js";
import AdvancedSection from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/advanced.js";
import { useInstanceDraft } from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/draft.js";
import { useGameFiles } from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/files.js";
import InstallSection from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/install.js";
import LaunchSection from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/launch.js";
import NotInstalled from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/notInstalled.js";
import PrefixSection from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/prefix.js";
import SavesSection from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/saves.js";
import ShortcutsSection from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/shortcuts.js";
import UninstallSection, {
	type UninstallQuestion,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/uninstall.js";
import type { LibraryEntry } from "#schema/library.js";

interface InstalledSettingsProps {
	target: LaunchTarget;
	entry: LibraryEntry;
}

/** The settings of an instance in the library, over one draft (see instance/draft). */
const InstalledSettings = ({ target, entry }: InstalledSettingsProps) => {
	const { appId, instanceId, appData, instanceData } = target;
	const t = useTranslations();
	const { settings: appSettings } = useAppSettings(appId);
	const { isRunning } = useRunning();
	const runningGuard = useRunningGuard();
	const { requestFor } = useSaves();
	const files = useGameFiles(target);

	const variant = currentVariant(appData, instanceData, entry);
	const executable =
		variant && instanceExecutable(appData, instanceData, entry, variant);

	// Verifying, moving and uninstalling all touch files a running game has
	// locked. The polled state only greys the buttons out; this scans again
	// right before acting.
	const gameRunning = isRunning(appId, instanceId);
	const blockedByRunningGame = async () =>
		!!executable &&
		runningGuard(appId, instanceId, entry.installPath, executable);

	const { draft, waiting, applying, apply } = useInstanceDraft(target, entry, {
		variant,
		appSettings,
		blockedByRunningGame,
	});
	const folderPending = draft.isPending("installPath");
	const [confirmUninstall, setConfirmUninstall] =
		useState<UninstallQuestion>(false);
	// The prefix tools use the applied prefix, and stay away from a running game
	const throughProton =
		!launchFile(appData, instanceData) &&
		platform() === "linux" &&
		variant === "windows";

	return (
		<div className="flex flex-col gap-6">
			<InstallSection
				target={target}
				entry={entry}
				variant={variant}
				executable={executable}
				files={files}
				draft={draft}
				gameRunning={gameRunning}
				folderPending={folderPending}
				blockedByRunningGame={blockedByRunningGame}
				// An open "uninstall?" question was about the folder in use
				onFolderChange={() => setConfirmUninstall(false)}
			/>

			<SavesSection
				entry={entry}
				request={requestFor(entry)}
				gameRunning={gameRunning}
				folderPending={folderPending}
			/>

			<ShortcutsSection appData={appData} instanceData={instanceData}>
				<SettingRow
					label={t("settings.instance.hidden.label")}
					hint={t("settings.instance.hidden.hint")}
					htmlFor="instance-hidden"
				>
					<Switch
						id="instance-hidden"
						checked={draft.value("hidden")}
						onCheckedChange={(hidden) => draft.set("hidden", hidden)}
					/>
				</SettingRow>
			</ShortcutsSection>

			<LaunchSection
				target={target}
				entry={entry}
				variant={variant}
				appSettings={appSettings}
				draft={draft}
			/>

			{throughProton && (
				<PrefixSection
					target={target}
					entry={entry}
					variant={variant}
					executable={executable}
					appSettings={appSettings}
					gameRunning={gameRunning}
					folderPending={folderPending}
					prefix={{
						value: draft.value("protonPrefix"),
						pending: draft.isPending("protonPrefix"),
						set: (folder) => draft.set("protonPrefix", folder),
					}}
					blockedByRunningGame={blockedByRunningGame}
					savesKept={() => files.savesKept(entry, "reset")}
				/>
			)}

			<AdvancedSection
				target={target}
				entry={entry}
				variant={variant}
				draft={draft}
				throughProton={throughProton}
				gameRunning={gameRunning}
				folderPending={folderPending}
			/>

			<UninstallSection
				target={target}
				entry={entry}
				files={files}
				draft={draft}
				confirmUninstall={confirmUninstall}
				setConfirmUninstall={setConfirmUninstall}
				gameRunning={gameRunning}
				folderPending={folderPending}
				blockedByRunningGame={blockedByRunningGame}
			/>

			<PendingBar
				count={waiting}
				applying={applying}
				onDiscard={draft.discard}
				onApply={apply}
			/>
		</div>
	);
};

/** The Instance section of the settings. */
const InstanceSettings = () => {
	const { appId, instanceId } = useParams<{
		appId: string;
		instanceId: string;
	}>();

	const { appData, instanceData, entry } = useInstance(appId, instanceId);
	if (!appId || !instanceId || !appData || !instanceData) return null;

	const target = { appId, instanceId, appData, instanceData };
	return entry ? (
		// Its open questions are about this instance: a link to another one
		// starts without them
		<InstalledSettings
			key={`${appId}/${instanceId}`}
			target={target}
			entry={entry}
		/>
	) : (
		<NotInstalled target={target} />
	);
};

export default InstanceSettings;
