import { RiDownloadCloud2Line, RiGithubLine } from "@remixicon/react";
import { getTauriVersion, getVersion } from "@tauri-apps/api/app";
import { confirm } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { openWhatsNew } from "#components/dialogs/whatsNew.js";
import Button from "#components/ui/button.js";
import Select from "#components/ui/select.js";
import { SettingRow, SettingsSection } from "#components/ui/settings.js";
import Spinner from "#components/ui/spinner.js";
import Switch from "#components/ui/switch.js";
import BRAND, { PROJECT } from "#lib/core/brand.js";
import { useErrors } from "#lib/core/hooks.js";
import type { UpdateChannel } from "#lib/settings/preferences.js";
import { checkForUpdate, type UpdateResult } from "#lib/system/updater.js";
import type { LauncherDraft } from "#pages/settings/sections/launcherDraft.js";

/** The launcher's version and its updates. */
const AboutSection = ({ draft }: { draft: LauncherDraft }) => {
	const t = useTranslations();
	const { showError } = useErrors();
	const [versions, setVersions] = useState<{ app: string; tauri: string }>();
	const [checking, setChecking] = useState(false);
	const [updateResult, setUpdateResult] = useState<UpdateResult>();

	useEffect(() => {
		Promise.all([getVersion(), getTauriVersion()])
			.then(([app, tauri]) => setVersions({ app, tauri }))
			.catch(() => setVersions(undefined));
	}, []);

	const handleCheckUpdate = async () => {
		setChecking(true);
		setUpdateResult(undefined);
		try {
			setUpdateResult(await checkForUpdate());
		} catch (err) {
			await showError(err, { defaultKey: "errors.updater.check_failed" });
		} finally {
			setChecking(false);
		}
	};

	const channelOptions: { value: UpdateChannel; label: string }[] = [
		{
			value: "stable",
			label: t("settings.launcher.update_channel.options.stable"),
		},
		{
			value: "nightly",
			label: t("settings.launcher.update_channel.options.nightly"),
		},
	];
	const changeChannel = async (channel: UpdateChannel) => {
		if (
			channel === "nightly" &&
			!(await confirm(t("settings.launcher.update_channel.confirm"), {
				title: t("settings.launcher.update_channel.label"),
				kind: "warning",
			}))
		)
			return;
		setUpdateResult(undefined);
		draft.set("updateChannel", channel);
	};

	// What the last check found, under the version card
	const updateStatus = !BRAND.updater
		? t("settings.launcher.about.no_updater")
		: updateResult?.status === "latest"
			? t("settings.launcher.about.latest")
			: updateResult?.status === "declined"
				? t("settings.launcher.about.available", {
						version: updateResult.version,
					})
				: updateResult?.status === "installed"
					? t("settings.launcher.about.installed", {
							version: updateResult.version,
						})
					: undefined;

	return (
		<SettingsSection
			title={t("settings.launcher.about.header")}
			footer={updateStatus}
			actions={
				<Button
					variant="secondary"
					size="sm"
					disabled={!BRAND.updater || checking}
					onClick={handleCheckUpdate}
				>
					{checking ? (
						<Spinner className="size-4 fill-spinner text-spinner-track" />
					) : (
						<RiDownloadCloud2Line className="size-4" />
					)}
					{checking
						? t("settings.launcher.about.checking")
						: t("settings.launcher.about.check")}
				</Button>
			}
		>
			{BRAND.updater && (
				<SettingRow
					label={t("settings.launcher.check_updates.label")}
					hint={t("settings.launcher.check_updates.hint")}
					htmlFor="launcher-check-updates"
				>
					<Switch
						id="launcher-check-updates"
						checked={draft.value("checkUpdates")}
						onCheckedChange={(on) => draft.set("checkUpdates", on)}
					/>
				</SettingRow>
			)}
			{BRAND.nightly && (
				<SettingRow
					label={t("settings.launcher.update_channel.label")}
					hint={t("settings.launcher.update_channel.hint")}
					htmlFor="launcher-update-channel"
				>
					<Select
						id="launcher-update-channel"
						className="w-48"
						value={draft.value("updateChannel")}
						options={channelOptions}
						onChange={changeChannel}
					/>
				</SettingRow>
			)}
			<SettingRow label={BRAND.name}>
				<Button size="sm" onClick={openWhatsNew}>
					{t("updater.whats_new")}
				</Button>
				<span className="font-mono text-[13px] text-fg-muted">
					{versions?.app ?? "..."}
				</span>
			</SettingRow>
			<SettingRow label="Tauri">
				<span className="font-mono text-[13px] text-fg-muted">
					{versions?.tauri ?? "..."}
				</span>
			</SettingRow>
			{BRAND.rebranded && (
				<SettingRow
					label={t("settings.launcher.about.powered_by.label", {
						name: PROJECT.name,
					})}
					hint={t("settings.launcher.about.powered_by.hint")}
				>
					<Button
						size="sm"
						title={PROJECT.url}
						onClick={() => openUrl(PROJECT.url)}
					>
						<RiGithubLine />
						GitHub
					</Button>
				</SettingRow>
			)}
		</SettingsSection>
	);
};

export default AboutSection;
