import { Channel } from "@tauri-apps/api/core";
import {
	invokeCommand,
	type LauncherError,
	toLauncherError,
} from "#lib/core/errors.js";
import type { WithAccount } from "#lib/download/auth.js";
import { cancelledError, runCancellable } from "#lib/download/cancel.js";
import { downloadId, type PatchItem } from "#lib/download/items.js";
import {
	type DownloadOptions,
	type DownloadState,
	DownloadStatus,
	type InstanceManifest,
} from "#schema/download.js";
import type { SteamDownloadConfig } from "#schema/registry.js";

/* Steam */

// Sizes cover only `files` when the download lists some. Without an
// account, Steam is used anonymously (a download marked public).
const fetchManifest = async (
	manifestId: string,
	appId: number,
	depotId?: number,
	branch?: string,
	files?: string[],
	account?: string,
): Promise<InstanceManifest> => {
	const manifest = await invokeCommand<InstanceManifest>("fetch_manifest", {
		accountName: account ?? null,
		appId: appId,
		depotId: depotId ?? appId + 1,
		branch: branch ?? "public",
		manifestId,
		files,
	});
	manifest.manifestId = manifestId;
	manifest.files = files;
	return manifest;
};

const downloadSteam = async (
	options: DownloadOptions,
	dl: SteamDownloadConfig,
	patchItem: PatchItem,
	withAccount: WithAccount,
	signal?: AbortSignal,
) => {
	let downloadErr: LauncherError | null = null;
	let cancelled = false;

	// The files under way, oldest first: the backend works on a few at once.
	// The newest one is shown, until it ends and the one before it shows again.
	const working: { filename: string; checking: boolean }[] = [];
	const showWorking = () => {
		const newest = working[working.length - 1];
		return {
			workingFile: newest?.filename ?? "",
			checkingFile: newest?.checking ?? false,
		};
	};
	const setWorking = (filename: string, checking: boolean) => {
		const entry = working.find((file) => file.filename === filename);
		if (entry) entry.checking = checking;
		else working.push({ filename, checking });
		patchItem(showWorking);
	};
	const endWorking = (filename: string) => {
		const index = working.findIndex((file) => file.filename === filename);
		if (index !== -1) working.splice(index, 1);
	};

	const channel = options.channel ?? new Channel<DownloadState>();
	channel.onmessage = (message) => {
		if (signal?.aborted) return;
		switch (message.event) {
			case "downloadStarted":
				working.length = 0;
				patchItem(() => ({
					status: DownloadStatus.Downloading,
					progress: { size: 0, files: 0, fetched: 0 },
					total: {
						size: message.data.totalBytes,
						files: message.data.totalFiles,
					},
				}));
				break;
			case "fileStarted":
				setWorking(message.data.filename, false);
				break;
			case "fileChecking":
				setWorking(message.data.filename, true);
				break;
			case "fileCompleted":
				endWorking(message.data.filename);
				patchItem((item) => ({
					progress: { ...item.progress, files: item.progress.files + 1 },
					...showWorking(),
				}));
				break;
			case "fileSkipped":
				endWorking(message.data.filename);
				patchItem((item) => ({
					progress: {
						...item.progress,
						size: item.progress.size + (message.data.bytes || 0),
						files: item.progress.files + 1,
					},
					...showWorking(),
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
			case "downloadCompleted":
				patchItem((item) => ({
					progress: {
						...item.progress,
						size: message.data.bytesDownloaded,
						files: message.data.filesCompleted + message.data.filesSkipped,
					},
					workingFile: "",
					checkingFile: false,
				}));
				break;
			case "downloadCancelled":
				cancelled = true;
				break;
			case "downloadFailed":
				downloadErr = toLauncherError(
					message.data.error,
					"errors.download.failed",
				);
				break;
		}
	};

	// One try with an account (none for a public download). An expired
	// session has withAccount sign in again and try once more.
	const attempt = async (account?: string) => {
		// The user may have cancelled while signing in
		if (signal?.aborted) throw cancelledError();
		downloadErr = null;
		cancelled = false;
		await runCancellable(
			"download_game",
			{
				accountName: account ?? null,
				appId: dl.appId,
				depotId: dl.depotId,
				branch: dl.branch ?? "public",
				manifestId: dl.manifestId,
				files: dl.files,
				dir: options.installDir,
				// A folder inside the instance; the backend keeps it there
				path: dl.path,
				channel,
			},
			downloadId(options),
			signal,
		);
		if (cancelled || signal?.aborted) throw cancelledError();
		if (downloadErr) throw downloadErr;
	};
	await withAccount(!dl.anonymous, attempt);
};

export { downloadSteam, fetchManifest };
