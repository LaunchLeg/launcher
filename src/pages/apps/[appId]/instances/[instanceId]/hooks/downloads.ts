import { useMemo } from "react";
import { useDownload } from "#components/providers/download.js";
import { useTransferRate } from "#lib/core/hooks.js";
import { DownloadStatus, isPending } from "#schema/download.js";

/** What the queue does for one instance, in its folder. */
const useInstanceDownloads = (
	appId: string,
	instanceId: string,
	instanceDir: string | undefined,
) => {
	const { downloadState, holdOf } = useDownload();

	// What is downloading into this instance's folder. Matched by folder too:
	// two apps can have instances with the same tag.
	const downloadStatus = useMemo(
		() =>
			downloadState
				.filter(
					(i) =>
						i.instanceId === instanceId &&
						i.installDir === instanceDir &&
						isPending(i),
				)
				.sort(
					(a, b) =>
						// What runs now, before what waits with more of it done
						Number(a.status === DownloadStatus.Queued) -
							Number(b.status === DownloadStatus.Queued) ||
						(b.total.size > 0 ? b.progress.size / b.total.size : 0) -
							(a.total.size > 0 ? a.progress.size / a.total.size : 0),
				),
		[downloadState, instanceId, instanceDir],
	);
	// What stopped with an error, until the user retries or cancels it
	const failedDownload = downloadState.find(
		(item) =>
			item.status === DownloadStatus.Failed &&
			!!item.error &&
			item.instanceId === instanceId &&
			item.installDir === instanceDir,
	);
	// Speed over what actually crosses the network, so files that were already
	// on disk while verifying do not count
	const transferring = downloadStatus.some(
		(i) => i.status === DownloadStatus.Downloading,
	);
	const transferRate = useTransferRate(
		transferring ? `${appId}/${instanceId}` : undefined,
		downloadStatus.reduce((a, c) => a + c.progress.fetched, 0),
	);
	// Peers of the torrents downloading into this instance, added up
	const torrentPeers = downloadStatus.reduce<
		{ connected: number; seeders: number; found: number } | undefined
	>(
		(sum, item) =>
			item.status === DownloadStatus.Downloading && item.peers
				? {
						connected: (sum?.connected ?? 0) + item.peers.connected,
						seeders: (sum?.seeders ?? 0) + item.peers.seeders,
						found: (sum?.found ?? 0) + item.peers.found,
					}
				: sum,
		undefined,
	);
	// Whether they all wait, paused or for the download hours
	const onHold = downloadStatus.every(
		(item) => item.status === DownloadStatus.Queued && !!holdOf(item),
	);
	const downloadsIdle = downloadStatus.every(
		(x) => x.status === DownloadStatus.Done,
	);

	return {
		downloadStatus,
		// The furthest along
		activeDownload: downloadStatus[0],
		failedDownload,
		transferRate,
		torrentPeers,
		onHold,
		downloadsIdle,
	};
};

type InstanceDownloads = ReturnType<typeof useInstanceDownloads>;

export type { InstanceDownloads };
export default useInstanceDownloads;
