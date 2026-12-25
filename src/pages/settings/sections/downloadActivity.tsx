import { useTranslations } from "use-intl";
import { useProvidersInUse } from "#components/providers/registry.js";
import RateChart from "#components/ui/rateChart.js";
import {
	SettingsSection,
	settingsCard,
	settingsRow,
} from "#components/ui/settings.js";
import type { ActivityPoint, ActivityStats } from "#lib/download/activity.js";
import {
	rateText,
	remainingOf,
	sizeText,
} from "#pages/settings/sections/queue/sizes.js";
import type { DownloadItem } from "#schema/download.js";

// The charts show this many seconds, one point each
const HISTORY = 120;
// The time left is taken over the last few seconds of speed
const SPEED_WINDOW = 5;

interface StatProps {
	label: string;
	value: string;
	detail?: string;
}

/** One figure of the summary row, with a quiet line under it. */
const Stat = ({ label, value, detail }: StatProps) => (
	<div className="flex min-w-0 flex-col gap-0.5 px-3 py-2.5">
		<span className="truncate text-[11px] leading-4 text-fg-faint">
			{label}
		</span>
		<span className="truncate text-base leading-6 font-medium text-fg tabular-nums">
			{value}
		</span>
		<span className="truncate text-xs leading-4 text-fg-subtle tabular-nums">
			{detail ?? " "}
		</span>
	</div>
);

interface ActivitySectionsProps {
	// What waits or runs in the queue
	pending: DownloadItem[];
	points: ActivityPoint[];
	stats?: ActivityStats;
}

/** How fast the downloads go and when they end, and charts of the last minutes. */
const ActivitySections = ({
	pending,
	points,
	stats,
}: ActivitySectionsProps) => {
	const t = useTranslations();
	const torrentsInUse = useProvidersInUse().has("torrent");

	const latest: ActivityPoint | undefined = points[points.length - 1];
	const recent = points.slice(-SPEED_WINDOW);
	const averageSpeed = recent.length
		? recent.reduce((a, p) => a + p.download, 0) / recent.length
		: 0;
	// Games being moved download nothing
	const fetching = pending.filter((i) => !i.moveTo && !i.copyFrom);
	const remaining = fetching.reduce((a, i) => a + remainingOf(i), 0);
	const doneBytes = fetching.reduce((a, i) => a + i.progress.size, 0);
	const totalBytes = fetching.reduce((a, i) => a + i.total.size, 0);
	const timeLeft = (seconds: number) => {
		const total = Math.max(1, Math.round(seconds));
		const hours = Math.floor(total / 3600);
		const minutes = Math.floor((total % 3600) / 60);
		const secs = total % 60;
		if (hours) return t("version.download.eta.hours", { hours, minutes });
		if (minutes)
			return t("version.download.eta.minutes", { minutes, seconds: secs });
		return t("version.download.eta.seconds", { seconds: secs });
	};
	const unavailable = t("settings.downloads.stats.unavailable");

	return (
		<>
			<div className={settingsCard}>
				<div className="grid grid-cols-4 divide-x divide-line-soft">
					<Stat
						label={t("settings.downloads.stats.speed")}
						value={pending.length ? rateText(latest?.download ?? 0) : "–"}
						detail={
							latest && latest.checking >= 1
								? t("settings.downloads.stats.checking", {
										speed: rateText(latest.checking),
									})
								: undefined
						}
					/>
					<Stat
						label={t("settings.downloads.stats.left")}
						value={
							remaining > 0 && averageSpeed >= 1024
								? timeLeft(remaining / averageSpeed)
								: "–"
						}
						detail={
							totalBytes > 0
								? t("version.download.progress", {
										done: sizeText(doneBytes),
										total: sizeText(totalBytes),
									})
								: undefined
						}
					/>
					<Stat
						label={t("settings.downloads.stats.network")}
						value={latest ? rateText(latest.received) : "–"}
						detail={
							latest && latest.sent >= 1
								? t("settings.downloads.stats.sent", {
										speed: rateText(latest.sent),
									})
								: undefined
						}
					/>
					<Stat
						label={t("settings.downloads.stats.disk")}
						value={
							stats && !stats.disk
								? unavailable
								: latest?.written === undefined
									? "–"
									: rateText(latest.written)
						}
						detail={
							latest?.read === undefined
								? undefined
								: t("settings.downloads.stats.read", {
										speed: rateText(latest.read),
									})
						}
					/>
				</div>
			</div>

			<SettingsSection
				title={t("settings.downloads.activity.title")}
				footer={t("settings.downloads.activity.footer")}
			>
				<div className={`${settingsRow} flex flex-col gap-4 py-3`}>
					<RateChart
						label={t("settings.downloads.chart.network")}
						capacity={HISTORY}
						times={points.map((p) => p.time)}
						formatRate={rateText}
						series={[
							{
								key: "received",
								label: t("settings.downloads.chart.received"),
								color: "var(--color-chart-1)",
								values: points.map((p) => p.received),
							},
							// Only torrents send anything
							...(torrentsInUse
								? [
										{
											key: "sent",
											label: t("settings.downloads.chart.sent"),
											color: "var(--color-chart-2)",
											values: points.map((p) => p.sent),
										},
									]
								: []),
						]}
					/>
					<RateChart
						label={t("settings.downloads.chart.disk")}
						capacity={HISTORY}
						times={points.map((p) => p.time)}
						formatRate={rateText}
						empty={
							stats && !stats.disk
								? t("settings.downloads.chart.no_disk")
								: undefined
						}
						series={[
							{
								key: "written",
								label: t("settings.downloads.chart.written"),
								color: "var(--color-chart-1)",
								values: points.map((p) => p.written),
							},
							{
								key: "read",
								label: t("settings.downloads.chart.read"),
								color: "var(--color-chart-2)",
								values: points.map((p) => p.read),
							},
						]}
					/>
				</div>
			</SettingsSection>
		</>
	);
};

export default ActivitySections;
