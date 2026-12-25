import { RiFileTextLine } from "@remixicon/react";
import { useTranslations } from "use-intl";
import { openLog } from "#components/dialogs/gameLog.js";
import Button from "#components/ui/button.js";
import { SettingRow, SettingsSection } from "#components/ui/settings.js";
import Switch from "#components/ui/switch.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import { versionPatches } from "#lib/patches/preview.js";
import { gameLog } from "#lib/system/logs.js";
import type { InstanceDraft } from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/draft.js";
import ExecutableField, {
	picksExecutable,
} from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/executable.js";
import PatchesRow from "#pages/apps/[appId]/instances/[instanceId]/settings/instance/patches.js";
import type { LibraryEntry } from "#schema/library.js";
import type { Os } from "#schema/registry.js";

interface AdvancedSectionProps {
	target: LaunchTarget;
	entry: LibraryEntry;
	variant: Os | undefined;
	draft: InstanceDraft;
	// Its Windows files run through Proton, which can write a log
	throughProton: boolean;
	gameRunning: boolean;
	// A new install folder is picked but not applied yet
	folderPending: boolean;
}

/** What few need: the file to start, the patches and the logs. */
const AdvancedSection = ({
	target,
	entry,
	variant,
	draft,
	throughProton,
	gameRunning,
	folderPending,
}: AdvancedSectionProps) => {
	const { appData, instanceData } = target;
	const t = useTranslations();
	const picksFile = picksExecutable(target, entry, variant);
	const patched =
		!!variant &&
		versionPatches(appData, instanceData, entry, variant).length > 0;

	return (
		<SettingsSection title={t("settings.sections.advanced")}>
			{picksFile && (
				<ExecutableField
					target={target}
					entry={entry}
					variant={variant}
					draft={draft}
					gameRunning={gameRunning}
					folderPending={folderPending}
				/>
			)}
			{patched && (
				<PatchesRow
					appData={appData}
					instanceData={instanceData}
					entry={entry}
					variant={variant}
				/>
			)}
			<SettingRow
				label={t("settings.instance.log.label")}
				hint={t("settings.instance.log.hint")}
			>
				<Button
					size="sm"
					onClick={() =>
						openLog({
							log: gameLog(entry.appId, entry.instanceId),
							name: appData.name,
						})
					}
				>
					<RiFileTextLine />
					{t("logs.show")}
				</Button>
			</SettingRow>
			{throughProton && (
				<SettingRow
					label={t("settings.instance.proton_log.label")}
					hint={t("settings.instance.proton_log.hint")}
					htmlFor="instance-proton-log"
				>
					<Switch
						id="instance-proton-log"
						checked={draft.value("protonLog")}
						onCheckedChange={(on) => draft.set("protonLog", on)}
					/>
				</SettingRow>
			)}
		</SettingsSection>
	);
};

export default AdvancedSection;
