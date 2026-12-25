import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { SettingRow, SettingsSection } from "#components/ui/settings.js";
import Switch from "#components/ui/switch.js";
import BRAND from "#lib/core/brand.js";
import { useErrors } from "#lib/core/hooks.js";
import { getErrorReports } from "#lib/settings/preferences.js";
import { changeErrorReports } from "#lib/system/reports.js";

/**
 * Whether errors are sent to the launcher's developers. Saved and applied as
 * soon as it changes; a build with no server for them doesn't show it.
 */
const ErrorReportsSection = () => {
	const t = useTranslations();
	const { showError } = useErrors();
	const [enabled, setEnabled] = useState(true);
	// Off until the saved value is read, so a click can't act on the default
	const [ready, setReady] = useState(false);

	useEffect(() => {
		getErrorReports()
			.then((on) => {
				setEnabled(on);
				setReady(true);
			})
			.catch(() => {});
	}, []);

	if (!BRAND.errorReports) return null;

	const handleChange = async (on: boolean) => {
		setEnabled(on);
		setReady(false);
		try {
			await changeErrorReports(on);
		} catch (err) {
			// Show what is saved
			setEnabled(await getErrorReports().catch(() => !on));
			await showError(err);
		} finally {
			setReady(true);
		}
	};

	return (
		<SettingsSection title={t("settings.sections.privacy")}>
			<SettingRow
				label={t("settings.launcher.error_reports.label")}
				hint={t("settings.launcher.error_reports.hint")}
				htmlFor="launcher-error-reports"
			>
				<Switch
					id="launcher-error-reports"
					checked={enabled}
					disabled={!ready}
					onCheckedChange={handleChange}
				/>
			</SettingRow>
		</SettingsSection>
	);
};

export default ErrorReportsSection;
