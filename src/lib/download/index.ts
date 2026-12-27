import { invokeCommand, LauncherError } from "#lib/core/errors.js";
import { actionsLabel, downloadActions } from "#lib/download/actions.js";
import { type AskAhead, prepareDownload } from "#lib/download/ahead.js";
import type { WithAccount } from "#lib/download/auth.js";
import {
	cancelledError,
	isCancelled,
	PAUSED,
	runCancellable,
	whenAborted,
	whenStopped,
} from "#lib/download/cancel.js";
import {
	scopedChecksums,
	withFetchedChecksum,
} from "#lib/download/checksums.js";
import type { ShowGuide } from "#lib/download/guides.js";
import { pageFile } from "#lib/download/hosts.js";
import { fileNameFromUrl } from "#lib/download/https.js";
import {
	downloadId,
	downloadKey,
	type JobStep,
	listJob,
	manifestFor,
	type PatchItem,
	patchItemId,
	type QueueOptions,
	type SetDownload,
	stepId,
	stepItem,
	stepKey,
} from "#lib/download/items.js";
import { downloadMirrored } from "#lib/download/mirrors.js";
import { downloadPage, forgetPicks } from "#lib/download/page.js";
import {
	discardPartial,
	discardParts,
	downloadParts,
} from "#lib/download/parts.js";
import { downloadRelease, releaseLabel } from "#lib/download/release.js";
import {
	downloadRequest,
	requestFile,
	requestLabel,
} from "#lib/download/request.js";
import { isTemporary } from "#lib/download/retries.js";
import { downloadSteam, fetchManifest } from "#lib/download/steam.js";
import { downloadTorrent, torrentLabel } from "#lib/download/torrent.js";
import { checkFiles } from "#lib/download/work.js";
import {
	type DownloadOptions,
	type DownloadSize,
	DownloadStatus,
} from "#schema/download.js";
import type { ChecksumValue, DownloadConfig } from "#schema/registry.js";

/*
 * Downloads: what one takes, and running one to completion. Each source has
 * its own module under download/; this one also re-exports theirs.
 */

/** The size of one HTTPS file or torrent, see probeSize */
const probeOne = (
	source: "https" | "torrent",
	url: string,
	files: string[] | undefined,
	extract: boolean,
) =>
	invokeCommand<DownloadSize | null>("probe_download_size", {
		source,
		url,
		files,
		extract,
	}).catch((err) => {
		console.warn("Reading the download's size failed:", err);
		return null;
	});

/** What an HTTPS or page download's registry says it takes, if it does */
const registrySize = (dl: {
	size?: number;
	extract?: unknown;
}): DownloadSize | null =>
	dl.size
		? { download: dl.size, disk: dl.size, estimated: !!dl.extract }
		: null;

/**
 * How much an HTTPS or torrent download takes, asked before it starts. Best
 * effort: `null` when the server gives no size, neither the registry nor a
 * magnet link says one (peers are never asked before the download starts),
 * or for a Steam download (its manifest says). An HTTPS, request or page
 * download asks its server or host first and falls back on the registry's `size`.
 * A release or actions download has the size its forge gave, when it was looked
 * up, and a request one the size its answer gave. An archive in parts takes all
 * of theirs, when each one's is known.
 */
const probeSize = async (dl: DownloadConfig): Promise<DownloadSize | null> => {
	if (dl.source === "steam") return null;
	// A page's address gives the page, not the file: its host may say
	if (dl.source === "page") {
		const file = await pageFile(dl);
		// The registry's size only stands in for what the host doesn't say
		if (file?.size != null)
			return {
				download: file.size,
				disk: file.size,
				estimated: !!dl.extract || !!file.estimated,
			};
		return registrySize(dl);
	}
	if (dl.source === "release") {
		const size = dl.resolved?.size;
		if (size !== undefined)
			return { download: size, disk: size, estimated: !!dl.extract };
		// The forge didn't say: the file's server may (one in parts, never)
		const url = dl.resolved?.url;
		return url && !dl.resolved?.parts?.length
			? probeOne("https", url, undefined, !!dl.extract)
			: null;
	}
	if (dl.source === "actions") {
		const size = dl.resolved?.size;
		return size === undefined
			? null
			: { download: size, disk: size, estimated: !!dl.extract };
	}
	// The answer may say, or the file's server: asked at its address now, as
	// one read earlier may have expired
	if (dl.source === "request") {
		const size = dl.resolvedSize;
		if (size !== undefined)
			return { download: size, disk: size, estimated: !!dl.extract };
		const file = await requestFile(dl).catch((err) => {
			console.warn("Requesting the download's address failed:", err);
			return null;
		});
		const probed = file
			? await probeOne("https", file.url, undefined, !!dl.extract)
			: null;
		return probed ?? registrySize(dl);
	}
	if (dl.source === "torrent")
		return dl.size
			? { download: dl.size, disk: dl.size, estimated: !!dl.extract }
			: probeOne("torrent", dl.url, dl.files, !!dl.extract);
	const sizes = await Promise.all(
		[dl.url, ...(dl.parts ?? [])].map((url) =>
			probeOne("https", url, undefined, !!dl.extract),
		),
	);
	// Some server gave none, so the total is unknown: another address of the
	// file may say, or the registry
	if (sizes.some((size) => size === null)) {
		for (const url of dl.mirrors ?? []) {
			const size = await probeOne("https", url, undefined, !!dl.extract);
			if (size) return size;
		}
		return registrySize(dl);
	}
	return (sizes as DownloadSize[]).reduce((all, size) => ({
		download: all.download + size.download,
		disk: all.disk + size.disk,
		estimated: all.estimated || size.estimated,
	}));
};

/* Checking files */

const CHECKSUM_MISMATCH = "errors.download.checksum_mismatch";

/**
 * A Steam or torrent download with a checksum: skipped when its files are on
 * disk with their hashes already (a Steam one then needs no sign-in),
 * otherwise downloaded and then checked. The hashes describe the files as
 * downloaded: patches run later, as items of their own. Resolves with the
 * checksum checked, for the instance's record; without one, just downloads.
 */
const checkedDownload = async (
	options: DownloadOptions,
	patchItem: PatchItem,
	download: () => Promise<void>,
	signal?: AbortSignal,
): Promise<ChecksumValue | undefined> => {
	const [expected] = await scopedChecksums([options.download]);
	// Scoped for these sources, a checksum is always a map
	if (!expected || typeof expected === "string") {
		await download();
		return undefined;
	}
	const files = Object.keys(expected).length;
	const onDisk = await checkFiles(options.installDir, expected, patchItem);
	if (signal?.aborted) throw cancelledError();
	if (onDisk !== null) {
		patchItem(() => ({
			status: DownloadStatus.Downloading,
			total: { size: onDisk, files },
			progress: { size: onDisk, files, fetched: 0 },
			workingFile: "",
		}));
		return expected;
	}
	await download();
	if (signal?.aborted) throw cancelledError();
	if ((await checkFiles(options.installDir, expected, patchItem)) === null)
		throw new LauncherError(
			CHECKSUM_MISMATCH,
			"The downloaded files do not match their checksums.",
		);
	return expected;
};

/**
 * Runs a single queued download to completion, reporting progress. Once the
 * signal aborts it rejects with a cancelled error and stops touching the
 * item, so late progress cannot bring it back. Resolves with the checksum
 * the download was checked against, for the instance's record. A Steam
 * download that needs an account gets it through `withAccount`, which may
 * ask the user to sign in first; the item already reads as started then.
 * Before anything transfers, `askAhead` goes through the downloads waiting
 * for the same folder, for what they need from the user (lib/download/ahead).
 * The first torrent and the first page download wait for `showGuide`.
 * Patches run as items of their own (see lib/patches/run), after the downloads.
 */
const processDownload = async (
	asked: DownloadOptions,
	setDownload: SetDownload,
	withAccount: WithAccount,
	signal?: AbortSignal,
	askAhead?: AskAhead,
	showGuide?: ShowGuide,
): Promise<ChecksumValue | undefined> => {
	const id = downloadId(asked);
	const patchItem: PatchItem = (patch) => {
		if (signal?.aborted) return;
		setDownload((current) =>
			current.map((item) =>
				item.id === id ? { ...item, ...patch(item) } : item,
			),
		);
	};

	if (signal?.aborted) throw cancelledError();
	patchItem(() => ({ status: DownloadStatus.Preparing, work: undefined }));
	const options = await withFetchedChecksum(asked);
	if (signal?.aborted) throw cancelledError();
	const dl = options.download;
	const ahead = async () => {
		await askAhead?.((next) =>
			prepareDownload(next, { id, patchItem, signal, showGuide }),
		);
		if (signal?.aborted) throw cancelledError();
		// It named the file waited for
		patchItem(() => ({ workingFile: "" }));
	};
	const run = async (): Promise<ChecksumValue | undefined> => {
		switch (dl.source) {
			case "steam":
				return checkedDownload(
					options,
					patchItem,
					async () => {
						await ahead();
						await downloadSteam(options, dl, patchItem, withAccount, signal);
					},
					signal,
				);
			case "https":
				await ahead();
				return dl.parts
					? await downloadParts(
							options,
							dl,
							dl.url,
							fileNameFromUrl(dl.url),
							[dl.url, ...dl.parts].map((url) => async () => ({ url })),
							patchItem,
							signal,
						)
					: await downloadMirrored(options, dl, patchItem, signal);
			case "page":
				return downloadPage(options, dl, patchItem, ahead, signal, showGuide);
			case "release":
				await ahead();
				return downloadRelease(options, dl, patchItem, signal);
			case "actions":
				await ahead();
				return downloadActions(options, dl, patchItem, signal);
			case "request":
				await ahead();
				return downloadRequest(options, dl, patchItem, signal);
			case "torrent":
				return checkedDownload(
					options,
					patchItem,
					async () => {
						await showGuide?.("torrent", signal);
						await ahead();
						await downloadTorrent(options, dl, patchItem, signal);
					},
					signal,
				);
		}
	};
	let checksum: ChecksumValue | undefined;
	try {
		checksum = await run();
	} catch (err) {
		// The next try starts over. What a stopped one left is the queue's to
		// remove, unless it goes on.
		if (!signal?.aborted && !isTemporary(err)) await discardPartial(options);
		throw err;
	}
	if (signal?.aborted) throw cancelledError();
	patchItem(() => ({ status: DownloadStatus.Done }));
	return checksum;
};

export type { AskAhead, JobStep, QueueOptions };
export {
	actionsLabel,
	cancelledError,
	discardParts,
	downloadId,
	downloadKey,
	fetchManifest,
	fileNameFromUrl,
	forgetPicks,
	isCancelled,
	listJob,
	manifestFor,
	PAUSED,
	patchItemId,
	probeSize,
	processDownload,
	releaseLabel,
	requestLabel,
	runCancellable,
	stepId,
	stepItem,
	stepKey,
	torrentLabel,
	whenAborted,
	whenStopped,
};
