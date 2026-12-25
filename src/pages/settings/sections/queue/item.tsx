import { useTranslations } from "use-intl";
import { settingsRow } from "#components/ui/settings.js";
import { useErrors } from "#lib/core/hooks.js";
import { percentText } from "#lib/core/utils.js";
import { waitingText } from "#lib/download/waiting.js";
import { activeWork, isBusy, itemPercent } from "#lib/download/work.js";
import Bar from "#pages/settings/sections/bar.js";
import { rateText, sizeText } from "#pages/settings/sections/queue/sizes.js";
import type { ItemTexts } from "#pages/settings/sections/queue/texts.js";
import {
	type DownloadItem,
	DownloadStatus,
	isPending,
} from "#schema/download.js";

interface QueueItemProps {
	item: DownloadItem;
	// Bytes per second; undefined until measured
	speed: number | undefined;
	// Its game's name, for the error texts that say it
	game: string;
	texts: ItemTexts;
}

/** One file, mod or patch of a game in the queue, with its progress. */
const QueueItem = ({
	item,
	speed,
	game,
	texts: { statusText, describe },
}: QueueItemProps) => {
	const t = useTranslations();
	const { errorText } = useErrors();
	const { title, source, icon: Icon } = describe(item);
	const percent = itemPercent(item);
	const work = activeWork(item);
	const workingFile = work?.file || item.workingFile;
	const moving = item.status === DownloadStatus.Downloading;
	const details = [
		work?.step && work.step.count > 1
			? t("version.download.step", {
					step: work.step.index,
					steps: work.step.count,
				})
			: undefined,
		item.total.size > 0
			? t("version.download.progress", {
					done: sizeText(item.progress.size),
					total: sizeText(item.total.size),
				})
			: undefined,
		item.total.files > 1
			? t("settings.downloads.queue.files", {
					done: item.progress.files,
					total: item.total.files,
				})
			: undefined,
		item.peers
			? t("version.download.peers", {
					connected: item.peers.connected,
					seeders: item.peers.seeders,
				})
			: undefined,
	].filter((d): d is string => !!d);
	return (
		<div className={`${settingsRow} flex flex-col gap-1.5`}>
			<div className="flex flex-row items-center gap-2.5">
				<Icon className="size-4 shrink-0 text-fg-faint" />
				<div className="flex min-w-0 grow flex-row items-baseline gap-2">
					<span className="truncate text-[13px] text-fg">{title}</span>
					{source && (
						<span className="truncate text-xs text-fg-faint">{source}</span>
					)}
				</div>
				<span
					className={`shrink-0 text-xs ${item.error ? "text-danger-fg" : "text-fg-subtle"}`}
				>
					{statusText(item)}
				</span>
				{moving && speed !== undefined && (
					<span className="w-20 shrink-0 text-end text-xs font-medium text-fg tabular-nums">
						{rateText(speed)}
					</span>
				)}
				{percent !== undefined && (item.total.size > 0 || work) && (
					<span className="w-12 shrink-0 text-end text-xs font-medium text-highlight tabular-nums">
						{percentText(percent)}
					</span>
				)}
			</div>
			{item.error && (
				<span
					role="alert"
					className="text-xs leading-4.5 wrap-anywhere text-danger-fg"
				>
					{errorText(item.error, {
						params: { game },
					})}
				</span>
			)}
			{isPending(item) &&
				(item.status !== DownloadStatus.Queued || item.progress.size > 0) && (
					<Bar percent={percent} label={title} busy={isBusy(item)} />
				)}
			{isPending(item) && (details.length > 0 || workingFile) && (
				<div className="flex min-w-0 flex-row items-baseline gap-3 text-xs text-fg-subtle tabular-nums">
					{details.length > 0 && (
						<span className="shrink-0">{details.join(" · ")}</span>
					)}
					{workingFile && (
						<span
							className="min-w-0 truncate font-mono text-[11px] text-fg-faint"
							title={workingFile}
						>
							{item.waitingOn
								? waitingText(t, item.waitingOn)
								: item.checkingFile
									? t("version.download.checking", {
											file: item.workingFile,
										})
									: workingFile}
						</span>
					)}
				</div>
			)}
		</div>
	);
};

export default QueueItem;
