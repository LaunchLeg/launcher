import { useSyncExternalStore } from "react";
import { useTranslations } from "use-intl";
import Select from "#components/ui/select.js";
import { SettingRow } from "#components/ui/settings.js";
import Switch from "#components/ui/switch.js";
import { useErrors } from "#lib/core/hooks.js";
import {
	changeFullscreenSetting,
	currentFullscreenSettings,
	subscribeFullscreenSettings,
} from "#lib/settings/fullscreen.js";
import type { FullscreenSettings } from "#lib/settings/preferences.js";

/** The full screen view's settings, as they are now. */
const useFullscreenSettings = () =>
	useSyncExternalStore(subscribeFullscreenSettings, currentFullscreenSettings);

/** Them to change, in the view itself and in the launcher's settings. */
const FullscreenRows = () => {
	const t = useTranslations();
	const { showError } = useErrors();
	const settings = useFullscreenSettings();
	const change = <K extends keyof FullscreenSettings>(
		key: K,
		value: FullscreenSettings[K],
	) => {
		changeFullscreenSetting(key, value).catch(showError);
	};

	return (
		<>
			<SettingRow
				label={t("fullscreen.settings.covers.label")}
				htmlFor="fullscreen-covers"
			>
				<Select
					id="fullscreen-covers"
					className="w-48"
					value={settings.covers}
					options={(["small", "medium", "large"] as const).map((value) => ({
						value,
						label: t(`fullscreen.settings.covers.${value}`),
					}))}
					onChange={(value) => change("covers", value)}
				/>
			</SettingRow>
			<SettingRow
				label={t("fullscreen.settings.sort")}
				htmlFor="fullscreen-sort"
			>
				<Select
					id="fullscreen-sort"
					className="w-48"
					value={settings.sort}
					options={(["played", "time", "name", "added"] as const).map(
						(value) => ({ value, label: t(`library.sort.${value}`) }),
					)}
					onChange={(value) => change("sort", value)}
				/>
			</SettingRow>
			<SettingRow
				label={t("fullscreen.settings.buttons.label")}
				hint={t("fullscreen.settings.buttons.hint")}
				htmlFor="fullscreen-buttons"
			>
				<Select
					id="fullscreen-buttons"
					className="w-48"
					value={settings.buttons}
					options={[
						{ value: "auto", label: t("fullscreen.settings.buttons.auto") },
						{ value: "xbox", label: "Xbox" },
						{ value: "playstation", label: "PlayStation" },
						{ value: "nintendo", label: "Nintendo" },
					]}
					onChange={(value) => change("buttons", value)}
				/>
			</SettingRow>
			<SettingRow
				label={t("fullscreen.settings.start.label")}
				hint={t("fullscreen.settings.start.hint")}
				htmlFor="fullscreen-start"
			>
				<Switch
					id="fullscreen-start"
					checked={settings.start}
					onCheckedChange={(on) => change("start", on)}
				/>
			</SettingRow>
		</>
	);
};

export { useFullscreenSettings };
export default FullscreenRows;
