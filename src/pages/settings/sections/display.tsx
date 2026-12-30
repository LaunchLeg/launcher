import { useTranslations } from "use-intl";
import Select from "#components/ui/select.js";
import { SettingRow, SettingsSection } from "#components/ui/settings.js";
import BRAND from "#lib/core/brand.js";
import { AVAILABLE_LANGUAGES, LANGUAGE_NAMES } from "#lib/core/i18n.js";
import InterfaceRows from "#pages/settings/sections/interface.js";
import type { LauncherDraft } from "#pages/settings/sections/launcherDraft.js";
import ThemeRow from "#pages/settings/sections/theme.js";

/** What the launcher looks like, and its language. */
const DisplaySection = ({ draft }: { draft: LauncherDraft }) => {
	const t = useTranslations();

	const languageOptions = [
		{ value: "sys", label: t("settings.global.language.options.sys") },
		...AVAILABLE_LANGUAGES.map((code) => ({
			value: code,
			label: LANGUAGE_NAMES[code] ?? code,
		})),
	];

	return (
		<SettingsSection title={t("settings.sections.display")}>
			<SettingRow
				label={t("settings.global.language.label")}
				hint={t("settings.global.language.hint")}
				htmlFor="launcher-language"
			>
				<Select
					id="launcher-language"
					className="w-48"
					value={draft.value("language")}
					options={languageOptions}
					onChange={(language) => draft.set("language", language)}
				/>
			</SettingRow>
			<InterfaceRows />
			{BRAND.customTheme && <ThemeRow />}
		</SettingsSection>
	);
};

export default DisplaySection;
