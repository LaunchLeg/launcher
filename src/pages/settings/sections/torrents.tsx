import { useTranslations } from "use-intl";
import { GuideButton } from "#components/providers/guide.js";
import { TextInput } from "#components/ui/field.js";
import Select from "#components/ui/select.js";
import { SettingRow, SettingsSection } from "#components/ui/settings.js";
import Switch from "#components/ui/switch.js";
import {
	isTorrentPort,
	SEED_MINUTES,
	SEED_RATIOS,
} from "#lib/settings/preferences.js";
import type { LauncherDraft } from "#pages/settings/sections/launcherDraft.js";
import SpeedLimitRow from "#pages/settings/sections/speedLimit.js";

/** What the torrent client may do, and how long it seeds. */
const TorrentsSection = ({ draft }: { draft: LauncherDraft }) => {
	const t = useTranslations();

	return (
		<SettingsSection
			title={t("settings.sections.torrents")}
			actions={<GuideButton guide="torrent" />}
			footer={t("settings.launcher.torrent.footer")}
		>
			<SpeedLimitRow
				id="launcher-torrent-limit"
				label={t("settings.launcher.speed_limit.download.label")}
				hint={t("settings.launcher.speed_limit.download.hint")}
				value={draft.value("torrentLimit")}
				onChange={(limit) => draft.set("torrentLimit", limit)}
			/>
			<SettingRow
				label={t("settings.launcher.torrent.upload.label")}
				hint={t("settings.launcher.torrent.upload.hint")}
				htmlFor="launcher-torrent-upload"
			>
				<Switch
					id="launcher-torrent-upload"
					checked={draft.value("torrentUpload")}
					onCheckedChange={(on) => draft.set("torrentUpload", on)}
				/>
			</SettingRow>
			<SettingRow
				label={t("settings.launcher.torrent.dht.label")}
				hint={t("settings.launcher.torrent.dht.hint")}
				htmlFor="launcher-torrent-dht"
			>
				<Switch
					id="launcher-torrent-dht"
					checked={draft.value("torrentDht")}
					onCheckedChange={(on) => draft.set("torrentDht", on)}
				/>
			</SettingRow>
			<SettingRow
				label={t("settings.launcher.torrent.port.label")}
				hint={t("settings.launcher.torrent.port.hint")}
				htmlFor="launcher-torrent-port"
			>
				<div className="w-36 shrink-0">
					<TextInput
						id="launcher-torrent-port"
						type="number"
						inputMode="numeric"
						mono
						min={1024}
						max={65535}
						step={1}
						placeholder={t("settings.launcher.torrent.port.any")}
						value={draft.value("torrentPort")}
						aria-invalid={
							!!draft.value("torrentPort").trim() &&
							!isTorrentPort(Number(draft.value("torrentPort")))
						}
						onChange={(e) => draft.set("torrentPort", e.target.value)}
					/>
				</div>
			</SettingRow>
			<SettingRow
				label={t("settings.launcher.torrent.upnp.label")}
				hint={t("settings.launcher.torrent.upnp.hint")}
				htmlFor="launcher-torrent-upnp"
			>
				<Switch
					id="launcher-torrent-upnp"
					checked={draft.value("torrentUpnp")}
					onCheckedChange={(on) => draft.set("torrentUpnp", on)}
				/>
			</SettingRow>
			<SpeedLimitRow
				id="launcher-upload-limit"
				label={t("settings.launcher.speed_limit.upload.label")}
				hint={t("settings.launcher.speed_limit.upload.hint")}
				value={draft.value("uploadLimit")}
				onChange={(limit) => draft.set("uploadLimit", limit)}
			/>
			<SettingRow
				label={t("settings.launcher.seed.label")}
				hint={t("settings.launcher.seed.hint")}
				htmlFor="launcher-seed"
			>
				<Switch
					id="launcher-seed"
					checked={draft.value("seedEnabled") && draft.value("torrentUpload")}
					disabled={!draft.value("torrentUpload")}
					onCheckedChange={(on) => draft.set("seedEnabled", on)}
				/>
			</SettingRow>
			{draft.value("seedEnabled") && draft.value("torrentUpload") && (
				<SettingRow
					label={t("settings.launcher.seed.until.label")}
					hint={t("settings.launcher.seed.until.hint")}
					htmlFor="launcher-seed-ratio"
				>
					<div className="flex gap-2">
						<Select
							id="launcher-seed-ratio"
							className="w-32"
							value={draft.value("seedRatio")}
							options={SEED_RATIOS.map((ratio) => ({
								value: String(ratio),
								label: t("settings.launcher.seed.until.ratio", { ratio }),
							}))}
							onChange={(ratio) => draft.set("seedRatio", ratio)}
						/>
						<Select
							id="launcher-seed-minutes"
							className="w-32"
							aria-label={t("settings.launcher.seed.until.time")}
							value={draft.value("seedMinutes")}
							options={SEED_MINUTES.map((minutes) => ({
								value: String(minutes),
								label:
									minutes < 60
										? t("settings.launcher.seed.until.minutes", { minutes })
										: t("settings.launcher.seed.until.hours", {
												hours: minutes / 60,
											}),
							}))}
							onChange={(minutes) => draft.set("seedMinutes", minutes)}
						/>
					</div>
				</SettingRow>
			)}
		</SettingsSection>
	);
};

export default TorrentsSection;
