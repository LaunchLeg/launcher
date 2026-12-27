import { useTranslations } from "use-intl";
import { useDownload } from "#components/providers/download.js";
import { goToLabel } from "#components/settings/goTo.js";
import Button from "#components/ui/button.js";
import Select from "#components/ui/select.js";
import { SettingRow, SettingsSection } from "#components/ui/settings.js";
import { setWhenDone, useWhenDone } from "#lib/download/whenDone.js";
import { isPending } from "#schema/download.js";

/**
 * What the computer does once the queue is empty, for once, and the way to
 * the settings of every download. `onSettings` opens the launcher's.
 */
const AfterDownloadsSection = ({ onSettings }: { onSettings: () => void }) => {
	const t = useTranslations();
	const { downloadState } = useDownload();
	const { action: whenDone } = useWhenDone();
	return (
		<SettingsSection title={t("settings.downloads.after.title")}>
			<SettingRow
				label={t("settings.downloads.when.done.label")}
				hint={t("settings.downloads.when.done.hint")}
				htmlFor="when-done"
			>
				<Select
					id="when-done"
					className="w-48"
					value={whenDone}
					// Nothing listed never ends
					disabled={whenDone === "none" && !downloadState.some(isPending)}
					options={(["none", "sleep", "shutdown"] as const).map((action) => ({
						value: action,
						label: t(`settings.downloads.when.done.options.${action}`),
					}))}
					onChange={setWhenDone}
				/>
			</SettingRow>
			<SettingRow
				label={t("settings.downloads.after.settings.label")}
				hint={t("settings.downloads.after.settings.hint")}
			>
				<Button
					size="sm"
					onClick={() => {
						onSettings();
						goToLabel(t("settings.downloads.when.continue.label"));
					}}
				>
					{t("settings.downloads.after.settings.open")}
				</Button>
			</SettingRow>
		</SettingsSection>
	);
};

export default AfterDownloadsSection;
