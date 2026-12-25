import { RiBarChart2Line } from "@remixicon/react";
import { useTranslations } from "use-intl";
import { openPlayHistory } from "#components/dialogs/playHistory.js";
import { usePlayTime, useTimeAgo } from "#components/shell/games.js";
import { recentDays } from "#lib/library/playtime.js";
import Card, {
	CardFigure,
	type CardSize,
} from "#pages/apps/[appId]/instances/[instanceId]/components/cards/card.js";
import type { PlayRecord } from "#schema/library.js";

const DAYS = 14;

/** How much this version was played, and on which of the last days. */
const ActivityCard = ({
	record,
	running,
	width,
	height,
}: CardSize & { record: PlayRecord; running: boolean }) => {
	const t = useTranslations();
	const playTime = usePlayTime();
	const timeAgo = useTimeAgo();
	const total = playTime(record.seconds) ?? t("history.under_minute");
	const last = Date.parse(record.lastAt ?? "");
	const days = recentDays(record.days, DAYS);
	const most = Math.max(...days.map(({ seconds }) => seconds));

	// Beside the figures in a wide card, under them in a tall one
	// None when nothing was counted on those days
	const charted = most > 0 && (width > 1 || height > 1);

	return (
		<Card
			icon={RiBarChart2Line}
			title={t("cards.names.activity")}
			mark={
				charted && (
					<span className="ms-auto truncate text-fg-faint">
						{t("cards.days", { count: DAYS })}
					</span>
				)
			}
			label={`${t("cards.names.activity")}: ${total}. ${t("history.open")}`}
			onOpen={openPlayHistory}
		>
			<div
				className={`flex min-h-0 grow gap-x-6 gap-y-2 ${width > 1 ? "flex-row" : "flex-col"}`}
			>
				<div className="flex min-w-0 shrink-0 flex-col gap-0.5 text-xs text-fg-muted">
					<CardFigure>{total}</CardFigure>
					{!Number.isNaN(last) && !running && (
						<span className="truncate">
							{t("cards.last_played", { time: timeAgo(last) })}
						</span>
					)}
					{record.launches > 0 && (
						<span className="truncate">
							{t("library.launches", { count: record.launches })}
						</span>
					)}
				</div>
				{charted && (
					<div
						aria-hidden="true"
						className="flex min-h-0 min-w-0 grow flex-row items-end gap-1"
					>
						{days.map(({ day, seconds }) => (
							// A day without play keeps a stub, so the days can be counted
							<span
								key={day}
								className={`min-h-1 min-w-0 flex-1 rounded-t-chip ${seconds > 0 ? "bg-chart-1" : "bg-tint-hover"}`}
								style={{
									height: `${(seconds / most) * 100}%`,
								}}
							/>
						))}
					</div>
				)}
			</div>
		</Card>
	);
};

export default ActivityCard;
