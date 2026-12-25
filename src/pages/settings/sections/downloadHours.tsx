import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { useDownload } from "#components/providers/download.js";
import { TextInput } from "#components/ui/field.js";
import Select from "#components/ui/select.js";
import { SettingRow, SettingsSection } from "#components/ui/settings.js";
import Switch from "#components/ui/switch.js";
import { useErrors } from "#lib/core/hooks.js";
import { isTime } from "#lib/download/schedule.js";
import { setWhenDone, useWhenDone } from "#lib/download/whenDone.js";
import {
	type DownloadHoursPreferences,
	getContinueDownloads,
	getDownloadHours,
	getGameUpdates,
	getKeepAwake,
	getWhilePlaying,
	isSpeedLimit,
	setContinueDownloads,
	setDownloadHours,
	setGameUpdates,
	setKeepAwake,
	setWhilePlaying,
	type WhilePlaying,
} from "#lib/settings/preferences.js";
import { isPending } from "#schema/download.js";
import type { UpdatePolicy } from "#schema/library.js";

/**
 * When the queue runs: after a restart, at what time and during a game; and
 * what the computer does meanwhile and at the end. Saved at once, but for the
 * last, which is for once.
 */
const DownloadHoursSection = () => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { setHours, downloadState } = useDownload();
	const { action: whenDone } = useWhenDone();
	const [resume, setResume] = useState(false);
	const [hours, setShown] = useState<DownloadHoursPreferences>();
	const [updates, setUpdates] = useState<UpdatePolicy>();
	const [awake, setAwake] = useState(true);
	// The limit as it is typed
	const [playing, setPlaying] = useState<{
		action: WhilePlaying;
		limit: string;
	}>();

	useEffect(() => {
		getContinueDownloads()
			.then(setResume)
			.catch(() => {});
		getDownloadHours()
			.then(setShown)
			.catch(() => {});
		getGameUpdates()
			.then(setUpdates)
			.catch(() => {});
		getKeepAwake()
			.then(setAwake)
			.catch(() => {});
		getWhilePlaying()
			.then(({ action, limit }) => setPlaying({ action, limit: `${limit}` }))
			.catch(() => {});
	}, []);

	const changeResume = (on: boolean) => {
		setResume(on);
		setContinueDownloads(on).catch((err) => {
			setResume(!on);
			showError(err);
		});
	};
	const changeHours = (change: Partial<DownloadHoursPreferences>) => {
		if (!hours) return;
		const next = { ...hours, ...change };
		setShown(next);
		// A time field is empty while it is being typed
		if (!isTime(next.from) || !isTime(next.to)) return;
		setHours(next.enabled ? next : undefined);
		setDownloadHours(next).catch((err) => showError(err));
	};

	const changeUpdates = (policy: UpdatePolicy) => {
		setUpdates(policy);
		setGameUpdates(policy).catch((err) => {
			setUpdates(updates);
			showError(err);
		});
	};
	const changeAwake = (on: boolean) => {
		setAwake(on);
		setKeepAwake(on).catch((err) => {
			setAwake(!on);
			showError(err);
		});
	};
	const changePlaying = (change: Partial<NonNullable<typeof playing>>) => {
		if (!playing) return;
		const next = { ...playing, ...change };
		setPlaying(next);
		const limit = Number(next.limit);
		// Not while it is being typed
		if (!isSpeedLimit(limit)) return;
		setWhilePlaying({ action: next.action, limit }).catch((err) =>
			showError(err),
		);
	};

	return (
		<SettingsSection title={t("settings.downloads.when.title")}>
			<SettingRow
				label={t("settings.downloads.when.continue.label")}
				hint={t("settings.downloads.when.continue.hint")}
				htmlFor="continue-downloads"
			>
				<Switch
					id="continue-downloads"
					checked={resume}
					onCheckedChange={changeResume}
				/>
			</SettingRow>
			<SettingRow
				label={t("settings.downloads.when.updates.label")}
				hint={t("settings.downloads.when.updates.hint")}
				htmlFor="game-updates"
			>
				<Select
					id="game-updates"
					className="w-48"
					value={updates}
					disabled={!updates}
					options={(["auto", "notify", "never"] as const).map((policy) => ({
						value: policy,
						label: t(`updates.policy.${policy}`),
					}))}
					onChange={changeUpdates}
				/>
			</SettingRow>
			<SettingRow
				label={t("settings.downloads.when.hours.label")}
				hint={t("settings.downloads.when.hours.hint")}
				htmlFor="download-hours"
			>
				{hours?.enabled &&
					(["from", "to"] as const).map((end) => (
						<TextInput
							key={end}
							type="time"
							className="w-28"
							aria-label={t(`settings.downloads.when.hours.${end}`)}
							value={hours[end]}
							onChange={(event) => changeHours({ [end]: event.target.value })}
						/>
					))}
				<Switch
					id="download-hours"
					checked={!!hours?.enabled}
					disabled={!hours}
					onCheckedChange={(enabled) => changeHours({ enabled })}
				/>
			</SettingRow>
			<SettingRow
				label={t("settings.downloads.when.playing.label")}
				hint={t("settings.downloads.when.playing.hint")}
				htmlFor="downloads-while-playing"
			>
				{playing?.action === "limit" && (
					<TextInput
						type="number"
						inputMode="decimal"
						mono
						className="w-28"
						min={0.1}
						max={1000}
						step={0.1}
						aria-label={t("settings.downloads.when.playing.limit")}
						aria-invalid={!isSpeedLimit(Number(playing.limit))}
						value={playing.limit}
						onChange={(event) => changePlaying({ limit: event.target.value })}
						trailing={
							<span className="pr-2 text-xs text-fg-faint">
								{t("settings.launcher.speed_limit.unit")}
							</span>
						}
					/>
				)}
				<Select
					id="downloads-while-playing"
					className="w-48"
					value={playing?.action}
					disabled={!playing}
					options={(["none", "limit", "pause"] as const).map((action) => ({
						value: action,
						label: t(`settings.downloads.when.playing.options.${action}`),
					}))}
					onChange={(action) => changePlaying({ action })}
				/>
			</SettingRow>
			<SettingRow
				label={t("settings.downloads.when.awake.label")}
				hint={t("settings.downloads.when.awake.hint")}
				htmlFor="keep-awake"
			>
				<Switch id="keep-awake" checked={awake} onCheckedChange={changeAwake} />
			</SettingRow>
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
		</SettingsSection>
	);
};

export default DownloadHoursSection;
