import { useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { useDownload } from "#components/providers/download.js";
import { TextInput } from "#components/ui/field.js";
import Select from "#components/ui/select.js";
import { SettingRow, SettingsSection } from "#components/ui/settings.js";
import Switch from "#components/ui/switch.js";
import { useErrors } from "#lib/core/hooks.js";
import { isTime } from "#lib/download/schedule.js";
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
import type { UpdatePolicy } from "#schema/library.js";

/**
 * When the queue runs: after a restart, at what time and during a game; and
 * what the computer does meanwhile. Saved at once.
 */
const DownloadHoursSection = () => {
	const t = useTranslations();
	const { showError } = useErrors();
	const { setHours } = useDownload();
	const [resume, setResume] = useState(false);
	const [hours, setShown] = useState<DownloadHoursPreferences>();
	const [updates, setUpdates] = useState<UpdatePolicy>();
	const [awake, setAwake] = useState(true);
	// The limit as it is typed
	const [playing, setPlaying] = useState<{
		action: WhilePlaying;
		limit: string;
	}>();

	// What is saved, for a field that is empty while it is being typed
	const savedHours = useRef<DownloadHoursPreferences>(undefined);
	const savedLimit = useRef<number>(undefined);

	useEffect(() => {
		getContinueDownloads()
			.then(setResume)
			.catch(() => {});
		getDownloadHours()
			.then((saved) => {
				savedHours.current = saved;
				setShown(saved);
			})
			.catch(() => {});
		getGameUpdates()
			.then(setUpdates)
			.catch(() => {});
		getKeepAwake()
			.then(setAwake)
			.catch(() => {});
		getWhilePlaying()
			.then(({ action, limit }) => {
				savedLimit.current = limit;
				setPlaying({ action, limit: `${limit}` });
			})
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
		// The switch hides the fields: one left empty gets its saved time back
		if (change.enabled !== undefined && savedHours.current)
			for (const end of ["from", "to"] as const)
				if (!isTime(next[end])) next[end] = savedHours.current[end];
		setShown(next);
		// A time field is empty while it is being typed
		if (!isTime(next.from) || !isTime(next.to)) return;
		savedHours.current = next;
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
		// The limit's field may go away: one left unfinished gets its saved one back
		if (
			change.action &&
			!isSpeedLimit(Number(next.limit)) &&
			savedLimit.current !== undefined
		)
			next.limit = `${savedLimit.current}`;
		setPlaying(next);
		const limit = Number(next.limit);
		// Not while it is being typed
		if (!isSpeedLimit(limit)) return;
		savedLimit.current = limit;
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
		</SettingsSection>
	);
};

export default DownloadHoursSection;
