import { Channel } from "@tauri-apps/api/core";
import { toLauncherError } from "#lib/core/errors.js";
import { cancelledError, runCancellable } from "#lib/download/cancel.js";
import { fileNameFromUrl } from "#lib/download/https.js";
import { downloadId, type PatchItem } from "#lib/download/items.js";
import {
	type DownloadOptions,
	type DownloadState,
	DownloadStatus,
} from "#schema/download.js";
import type { TorrentDownloadConfig } from "#schema/registry.js";

/* Torrent */

// Only for showing what downloads until the torrent names itself: a magnet
// link's display name, or the .torrent file's name
const torrentLabel = (url: string): string => {
	try {
		if (/^magnet:/i.test(url.trim())) {
			const name = new URLSearchParams(
				url.trim().replace(/^magnet:\?/i, ""),
			).get("dn");
			return name?.trim() || "torrent";
		}
		return fileNameFromUrl(url).replace(/\.torrent$/i, "") || "torrent";
	} catch {
		return "torrent";
	}
};

/**
 * Downloads a torrent with the backend's torrent client (see
 * providers::torrent), which writes only inside the instance folder. The
 * metadata comes first, which for a magnet link can take a while; the item
 * reads as preparing until then. What was on disk already counts as done
 * without counting towards the speed. A cancel keeps what arrived, so the
 * next try resumes.
 */
const downloadTorrent = async (
	options: DownloadOptions,
	dl: TorrentDownloadConfig,
	patchItem: PatchItem,
	signal?: AbortSignal,
) => {
	const channel = new Channel<DownloadState>();
	channel.onmessage = (message) => {
		if (signal?.aborted) return;
		switch (message.event) {
			// The torrent's own name, once its metadata arrived
			case "fileStarted":
				patchItem(() => ({ workingFile: message.data.filename }));
				break;
			case "downloadStarted":
				patchItem(() => ({
					status: DownloadStatus.Downloading,
					work: undefined,
					progress: { size: 0, files: 0, fetched: 0 },
					total: {
						size: message.data.totalBytes,
						files: message.data.totalFiles,
					},
				}));
				break;
			// What was there already, checked against the torrent
			case "fileSkipped":
				patchItem((item) => ({
					progress: {
						...item.progress,
						size: item.progress.size + (message.data.bytes || 0),
					},
				}));
				break;
			case "chunkCompleted":
				patchItem((item) => ({
					progress: {
						...item.progress,
						size: item.progress.size + message.data.bytes,
						fetched: item.progress.fetched + message.data.bytes,
					},
				}));
				break;
			case "torrentPeers":
				patchItem(() => ({ peers: message.data }));
				break;
			case "downloadUnpacking":
				patchItem(() => ({
					status: DownloadStatus.Patching,
					peers: undefined,
					work: { phase: "unpacking", done: 0, total: 0 },
				}));
				break;
			case "workProgress":
				patchItem(() => ({ work: message.data }));
				break;
			case "downloadCompleted":
				patchItem((item) => ({
					progress: { ...item.progress, files: item.total.files },
					workingFile: "",
					work: undefined,
					peers: undefined,
				}));
				break;
		}
	};

	if (signal?.aborted) throw cancelledError();
	patchItem(() => ({ workingFile: torrentLabel(dl.url) }));
	try {
		await runCancellable(
			"download_torrent",
			{
				url: dl.url,
				dir: options.installDir,
				path: dl.path,
				files: dl.files,
				extract: !!dl.extract,
				keepArchives: dl.extract?.keepArchive ?? false,
				stripRoot: dl.extract?.stripRoot ?? false,
				password: dl.extract?.password,
				channel,
			},
			downloadId(options),
			signal,
		);
	} catch (err) {
		throw toLauncherError(err, "errors.download.failed");
	}
};

export { downloadTorrent, torrentLabel };
