import { useTranslations } from "use-intl";
import { GuideButton } from "#components/providers/guide.js";
import { SettingsSection } from "#components/ui/settings.js";
import type { LauncherDraft } from "#pages/settings/sections/launcherDraft.js";
import SpeedLimitRow from "#pages/settings/sections/speedLimit.js";

/** What downloads from websites, hosts and releases keep to. */
const WebSection = ({ draft }: { draft: LauncherDraft }) => {
	const t = useTranslations();

	return (
		<SettingsSection
			title={t("settings.sections.web")}
			actions={<GuideButton guide="page" />}
			footer={t("settings.launcher.web.footer")}
		>
			<SpeedLimitRow
				id="launcher-http-limit"
				label={t("settings.launcher.speed_limit.download.label")}
				hint={t("settings.launcher.speed_limit.download.hint")}
				value={draft.value("httpLimit")}
				onChange={(limit) => draft.set("httpLimit", limit)}
			/>
		</SettingsSection>
	);
};

export default WebSection;
