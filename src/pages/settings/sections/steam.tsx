import { RiLoginBoxLine, RiLogoutBoxLine } from "@remixicon/react";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { useAuth } from "#components/providers/auth.js";
import { GuideButton } from "#components/providers/guide.js";
import Button from "#components/ui/button.js";
import Select from "#components/ui/select.js";
import { SettingRow, SettingsSection } from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";
import { listAccounts } from "#lib/download/auth.js";
import { STEAM_SPEEDS, type SteamSpeed } from "#lib/settings/preferences.js";
import type { LauncherDraft } from "#pages/settings/sections/launcherDraft.js";
import SignInStorageRow from "#pages/settings/sections/signInStorage.js";
import SpeedLimitRow from "#pages/settings/sections/speedLimit.js";
import type { AccountData } from "#schema/auth.js";

/** The Steam account, and how fast its downloads go. */
const SteamSection = ({ draft }: { draft: LauncherDraft }) => {
	const t = useTranslations();
	const auth = useAuth();
	const { showError } = useErrors();
	const [account, setAccount] = useState<AccountData | null>(null);

	useEffect(() => {
		if (!auth.account) {
			setAccount(null);
			return;
		}
		listAccounts()
			.then((accounts) =>
				setAccount(
					accounts.find((a) => a.accountName === auth.account) ?? null,
				),
			)
			.catch(() => setAccount(null));
	}, [auth.account]);

	const handleLogout = async () => {
		await auth.signOut().catch(showError);
	};

	// Signing in is optional: a download that needs it asks by itself
	const handleLogin = () => {
		auth.signIn().catch(() => {});
	};

	const steamSpeedNames: Record<SteamSpeed, string> = {
		low: t("settings.launcher.steam_speed.options.low"),
		normal: t("settings.launcher.steam_speed.options.normal"),
		high: t("settings.launcher.steam_speed.options.high"),
	};
	const steamSpeedOptions = (["low", "normal", "high"] as const).map(
		(value) => ({
			value,
			label: t("settings.launcher.steam_speed.option", {
				name: steamSpeedNames[value],
				workers: STEAM_SPEEDS[value].workers,
			}),
		}),
	);

	return (
		<SettingsSection title="Steam" actions={<GuideButton guide="steam" />}>
			{auth.account ? (
				<SettingRow
					label={account?.personaName ?? auth.account}
					hint={
						<span>
							{t("settings.launcher.account.signed_in", {
								account: auth.account,
							})}
						</span>
					}
				>
					<Button variant="destructive" size="sm" onClick={handleLogout}>
						<RiLogoutBoxLine className="size-4" />
						{t("settings.launcher.account.sign_out")}
					</Button>
				</SettingRow>
			) : (
				<SettingRow
					label={t("settings.launcher.account.none_label")}
					hint={t("settings.launcher.account.none")}
				>
					<Button size="sm" disabled={!auth.ready} onClick={handleLogin}>
						<RiLoginBoxLine className="size-4" />
						{t("settings.launcher.account.sign_in")}
					</Button>
				</SettingRow>
			)}
			{auth.account && <SignInStorageRow account={auth.account} />}
			<SettingRow
				label={t("settings.launcher.steam_speed.label")}
				hint={t(
					"settings.launcher.steam_speed.hint",
					STEAM_SPEEDS[draft.value("steamSpeed")],
				)}
				htmlFor="launcher-steam-speed"
			>
				<Select
					id="launcher-steam-speed"
					className="w-56"
					value={draft.value("steamSpeed")}
					options={steamSpeedOptions}
					onChange={(speed) => draft.set("steamSpeed", speed)}
				/>
			</SettingRow>
			<SpeedLimitRow
				id="launcher-steam-limit"
				label={t("settings.launcher.speed_limit.download.label")}
				hint={t("settings.launcher.speed_limit.download.hint")}
				value={draft.value("steamLimit")}
				onChange={(limit) => draft.set("steamLimit", limit)}
			/>
		</SettingsSection>
	);
};

export default SteamSection;
