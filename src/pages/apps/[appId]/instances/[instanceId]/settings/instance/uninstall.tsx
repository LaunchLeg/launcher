import { RiDeleteBinLine } from "@remixicon/react";
import { useTranslations } from "use-intl";
import { openUninstallGame } from "#components/dialogs/uninstallGame.js";
import Button from "#components/ui/button.js";
import { SettingRow, SettingsSection } from "#components/ui/settings.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails } from "#schema/registry.js";

interface UninstallSectionProps {
	appData: AppDetails;
	entry: LibraryEntry;
	gameRunning: boolean;
	// A new install folder is picked but not applied yet
	folderPending: boolean;
}

/** Deleting the game, last on the page and apart from the rest. */
const UninstallSection = ({
	appData,
	entry,
	gameRunning,
	folderPending,
}: UninstallSectionProps) => {
	const t = useTranslations();
	return (
		<SettingsSection
			title={
				entry.own
					? t("library.own.remove.label")
					: t("settings.sections.uninstall")
			}
		>
			<SettingRow
				label={
					entry.own
						? t("library.own.remove.label")
						: t("settings.instance.uninstall.label")
				}
				hint={
					entry.own
						? t("library.own.remove.hint")
						: t("settings.instance.uninstall.hint")
				}
			>
				<Button
					variant="destructive"
					size="sm"
					onClick={() => openUninstallGame(appData, entry)}
					disabled={gameRunning || folderPending}
				>
					<RiDeleteBinLine className="size-4" />
					{entry.own
						? t("library.own.remove.button")
						: t("version.uninstall.button")}
				</Button>
			</SettingRow>
		</SettingsSection>
	);
};

export default UninstallSection;
