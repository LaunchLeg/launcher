import { useState } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { usePlayTime } from "#components/shell/games.js";
import Dialog, { openDialog } from "#components/ui/dialog.js";
import { appPlayed, mergePlayed, recentDays } from "#lib/library/playtime.js";
import type { PlayRecord } from "#schema/library.js";

const HISTORY_DIALOG = "play-history-dialog";
const DAYS = 30;
const WEEK = 7;
// Games named under the chart
const MOST_GAMES = 10;

const openPlayHistory = () => openDialog(HISTORY_DIALOG);

const sum = (days: { seconds: number }[]) =>
	days.reduce((total, { seconds }) => total + seconds, 0);

interface PlayHistoryProps {
	/** One game, over all its versions; every game when not set */
	appId?: string;
	name?: string;
}

/** The time played on each of the last days, of a game or of all of them. */
const PlayHistoryDialog = ({ appId, name }: PlayHistoryProps) => {
	const t = useTranslations();
	const language = useLocale();
	const playTime = usePlayTime();
	const { appSettings, entries } = useLibrary();
	const { apps, toolOf } = useRegistry();
	// The day the pointer is on
	const [hovered, setHovered] = useState<string>();

	// A tool's time is its games' too: counting both would count it twice
	const played = Object.entries(appSettings).flatMap(([id, settings]) => {
		if (appId ? id !== appId : toolOf(id)) return [];
		const record = appPlayed(settings);
		return record ? [{ id, record, days: recentDays(record.days, DAYS) }] : [];
	});
	const total = played.reduce<PlayRecord | undefined>(
		(all, { record }) => mergePlayed(all, record),
		undefined,
	);
	const days = recentDays(total?.days, DAYS);
	const most = Math.max(...days.map(({ seconds }) => seconds));

	const timeText = (seconds: number) =>
		playTime(seconds) ??
		(seconds > 0 ? t("history.under_minute") : t("history.none"));
	const dateText = (date: Date) =>
		date.toLocaleDateString(language, {
			weekday: "short",
			day: "numeric",
			month: "short",
		});
	const nameOf = (id: string) =>
		apps.find((app) => app.id === id)?.name ??
		entries.find((entry) => entry.appId === id)?.appName ??
		id;

	const figures = [
		{ label: t("history.week"), seconds: sum(days.slice(-WEEK)) },
		{ label: t("history.month"), seconds: sum(days) },
		{ label: t("history.total"), seconds: total?.seconds ?? 0 },
	];
	const pointed = days.find(({ day }) => day === hovered);
	const games = played
		.map(({ id, days }) => ({ id, seconds: sum(days) }))
		.filter(({ seconds }) => seconds > 0)
		.sort((a, b) => b.seconds - a.seconds)
		.slice(0, MOST_GAMES);

	return (
		<Dialog
			id={HISTORY_DIALOG}
			width="lg"
			title={t("history.title")}
			description={name}
		>
			<dl className="flex flex-row flex-wrap gap-x-7 gap-y-2">
				{figures.map(({ label, seconds }) => (
					<div key={label} className="flex flex-col gap-0.5">
						<dt className="text-xs text-fg-subtle">{label}</dt>
						<dd className="text-base font-medium text-fg-strong">
							{timeText(seconds)}
						</dd>
					</div>
				))}
			</dl>
			{most > 0 ? (
				<figure className="flex flex-col gap-1.5">
					<figcaption className="text-xs text-fg-subtle tabular-nums">
						{pointed
							? `${dateText(pointed.date)} · ${timeText(pointed.seconds)}`
							: t("history.chart", { time: timeText(most) })}
					</figcaption>
					<ul
						aria-label={t("history.month")}
						className="flex h-28 flex-row items-stretch border-b border-chart-grid"
						onPointerLeave={() => setHovered(undefined)}
					>
						{days.map(({ day, date, seconds }) => (
							// The whole column answers the pointer, not only its bar
							<li
								key={day}
								aria-label={`${dateText(date)}: ${timeText(seconds)}`}
								onPointerEnter={() => setHovered(day)}
								className={`flex min-w-0 flex-1 flex-col justify-end px-px ${day === hovered ? "bg-tint" : ""}`}
							>
								{seconds > 0 && (
									<span
										className="min-h-0.5 rounded-t-chip bg-chart-1"
										style={{ height: `${(seconds / most) * 100}%` }}
									/>
								)}
							</li>
						))}
					</ul>
					<div
						aria-hidden="true"
						className="flex flex-row justify-between text-xs text-fg-faint tabular-nums"
					>
						<span>{dateText(days[0].date)}</span>
						<span>{dateText(days[days.length - 1].date)}</span>
					</div>
				</figure>
			) : (
				<p className="text-[13px] leading-5 text-fg-muted">
					{t("history.empty")}
				</p>
			)}
			{!appId && games.length > 0 && (
				<section className="flex flex-col gap-1">
					<h3 className="type-label text-[13px] text-fg-subtle">
						{t("history.games")}
					</h3>
					<ul className="flex flex-col divide-y divide-line-soft">
						{games.map(({ id, seconds }) => (
							<li
								key={id}
								className="flex flex-row items-center justify-between gap-4 py-1.5 text-[13px]"
							>
								<span className="truncate text-fg">{nameOf(id)}</span>
								<span className="shrink-0 text-fg-subtle tabular-nums">
									{timeText(seconds)}
								</span>
							</li>
						))}
					</ul>
				</section>
			)}
		</Dialog>
	);
};

export { openPlayHistory };
export default PlayHistoryDialog;
