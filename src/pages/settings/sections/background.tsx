import { useTranslations } from "use-intl";
import Select from "#components/ui/select.js";
import { SettingRow, SettingsSection } from "#components/ui/settings.js";
import Switch from "#components/ui/switch.js";
import BRAND from "#lib/core/brand.js";
import type { GameStartAction } from "#lib/settings/preferences.js";
import AutostartRows from "#pages/settings/sections/autostart.js";
import type { LauncherDraft } from "#pages/settings/sections/launcherDraft.js";

/** The tray, starting with the computer, notifications, and what a game that starts does. */
const BackgroundSection = ({ draft }: { draft: LauncherDraft }) => {
	const t = useTranslations();

	const gameStartOptions: { value: GameStartAction; label: string }[] = [
		{ value: "none", label: t("settings.launcher.game_start.options.none") },
		{
			value: "minimize",
			label: t("settings.launcher.game_start.options.minimize"),
		},
		{ value: "tray", label: t("settings.launcher.game_start.options.tray") },
	];

	return (
		<SettingsSection title={t("settings.sections.background")}>
			<SettingRow
				label={t("settings.launcher.background.label")}
				hint={t("settings.launcher.background.hint", { name: BRAND.name })}
				htmlFor="launcher-background"
			>
				<Switch
					id="launcher-background"
					checked={draft.value("runInBackground")}
					onCheckedChange={(on) => draft.set("runInBackground", on)}
				/>
			</SettingRow>
			<AutostartRows inTray={draft.value("runInBackground")} />
			<SettingRow
				label={t("settings.launcher.notifications.label")}
				hint={t("settings.launcher.notifications.hint")}
				htmlFor="launcher-notifications"
			>
				<Switch
					id="launcher-notifications"
					checked={draft.value("notifications")}
					onCheckedChange={(on) => draft.set("notifications", on)}
				/>
			</SettingRow>
			{BRAND.discord && (
				<SettingRow
					label={t("settings.launcher.discord_activity.label")}
					hint={t("settings.launcher.discord_activity.hint")}
					htmlFor="launcher-discord-activity"
				>
					<Switch
						id="launcher-discord-activity"
						checked={draft.value("discordActivity")}
						onCheckedChange={(on) => draft.set("discordActivity", on)}
					/>
				</SettingRow>
			)}
			<SettingRow
				label={t("settings.launcher.game_start.label")}
				hint={t("settings.launcher.game_start.hint")}
				htmlFor="launcher-game-start"
			>
				<Select
					id="launcher-game-start"
					className="w-48"
					value={draft.value("gameStart")}
					options={gameStartOptions}
					onChange={(action) => draft.set("gameStart", action)}
				/>
			</SettingRow>
		</SettingsSection>
	);
};

export default BackgroundSection;
