import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import { useDownload } from "#components/providers/download.js";
import { RETRY_DELAYS } from "#lib/download/retries.js";
import {
	type DownloadItem,
	DownloadStatus,
	isPending,
} from "#schema/download.js";

/**
 * Says why a queue item stands still, or is about to: paused, outside the
 * download hours, during a game, without a network, or counting down to its
 * next try. Undefined for one that runs or only waits for its turn.
 */
const useQueueState = (): ((item: DownloadItem) => string | undefined) => {
	const t = useTranslations();
	const { downloadState, holdOf, isPaused, waitsForHours } = useDownload();

	// The countdowns move on every second
	const counting = downloadState.some((item) => item.retry && !holdOf(item));
	const [, tick] = useState(0);
	useEffect(() => {
		if (!counting) return;
		const timer = window.setInterval(() => tick((n) => n + 1), 1000);
		return () => window.clearInterval(timer);
	}, [counting]);

	return (item) => {
		if (!isPending(item)) return undefined;
		if (item.status !== DownloadStatus.Queued)
			return isPaused(item.installDir) ? t("queue.pausing") : undefined;
		switch (holdOf(item)) {
			case "paused":
				return t("queue.paused");
			case "hours":
				return t("queue.hours", { from: waitsForHours()?.from ?? "" });
			case "game":
				return t("queue.game");
			case "offline":
				return t("queue.offline");
		}
		return item.retry
			? t("queue.retrying", {
					seconds: Math.max(1, Math.ceil((item.retry.at - Date.now()) / 1000)),
					attempt: item.retry.attempt,
					attempts: RETRY_DELAYS.length,
				})
			: undefined;
	};
};

/**
 * Whether pausing would hold anything back. Patches, moves and copies run to their
 * end, so with only one of those left there is nothing to pause.
 */
const canPause = (items: DownloadItem[]): boolean =>
	items.some(
		(item) =>
			isPending(item) &&
			(item.status === DownloadStatus.Queued ||
				(!item.moveTo &&
					!item.copyFrom &&
					item.status !== DownloadStatus.Patching)),
	);

export { canPause, useQueueState };
