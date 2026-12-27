import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { SettingRow } from "#components/ui/settings.js";
import Switch from "#components/ui/switch.js";
import BRAND from "#lib/core/brand.js";
import { invokeCommand } from "#lib/core/errors.js";
import { useErrors } from "#lib/core/hooks.js";

interface Autostart {
	on: boolean;
	// Opens in the tray
	hidden: boolean;
}

/**
 * Starting with the computer. The system keeps it, not the launcher's
 * settings (src-tauri/src/system/autostart.rs); saved at once. `inTray`:
 * whether the launcher has a tray icon to start in.
 */
const AutostartRows = ({ inTray }: { inTray: boolean }) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const [autostart, setAutostart] = useState<Autostart>();

	useEffect(() => {
		invokeCommand<Autostart>("get_autostart")
			.then((now) => setAutostart(now ?? { on: false, hidden: false }))
			.catch((err) => console.warn("Reading the autostart failed:", err));
	}, []);

	const change = (part: Partial<Autostart>) => {
		if (!autostart) return;
		const next = { ...autostart, ...part };
		setAutostart(next);
		invokeCommand<void>("set_autostart", { autostart: next }).catch((err) => {
			setAutostart(autostart);
			showError(err);
		});
	};

	return (
		<>
			<SettingRow
				label={t("settings.launcher.autostart.label")}
				hint={t("settings.launcher.autostart.hint", { name: BRAND.name })}
				htmlFor="launcher-autostart"
			>
				<Switch
					id="launcher-autostart"
					checked={!!autostart?.on}
					disabled={!autostart}
					onCheckedChange={(on) => change({ on })}
				/>
			</SettingRow>
			<SettingRow
				label={t("settings.launcher.autostart.hidden.label")}
				hint={
					inTray
						? t("settings.launcher.autostart.hidden.hint")
						: t("settings.launcher.autostart.hidden.needs_tray", {
								setting: t("settings.launcher.background.label"),
							})
				}
				htmlFor="launcher-autostart-hidden"
			>
				<Switch
					id="launcher-autostart-hidden"
					checked={inTray && !!autostart?.on && autostart.hidden}
					disabled={!inTray || !autostart?.on}
					onCheckedChange={(hidden) => change({ hidden })}
				/>
			</SettingRow>
		</>
	);
};

export default AutostartRows;
