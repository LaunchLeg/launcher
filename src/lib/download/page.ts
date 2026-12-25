import {
	cancelledError,
	isPaused,
	runCancellable,
} from "#lib/download/cancel.js";
import { scopedChecksums } from "#lib/download/checksums.js";
import type { ShowGuide } from "#lib/download/guides.js";
import {
	findPageName,
	nameInAddress,
	pageFileName,
	pageFileSize,
} from "#lib/download/hosts.js";
import {
	browser,
	type Clearance,
	downloadHttps,
	fileNameFromUrl,
	isRefused,
	type WaitingRun,
} from "#lib/download/https.js";
import { downloadId, type PatchItem } from "#lib/download/items.js";
import { downloadParts, type PartFile } from "#lib/download/parts.js";
import { isTemporary } from "#lib/download/retries.js";
import { checkFiles } from "#lib/download/work.js";
import { type DownloadOptions, DownloadStatus } from "#schema/download.js";
import type {
	ChecksumValue,
	HttpsDownloadConfig,
	PageDownloadConfig,
} from "#schema/registry.js";

/*
 * Page downloads: a file behind a file host's download page (VikingFile and
 * the like). The page opens in a window of its own (providers::page::challenge),
 * where the user passes the host's check and clicks its download button; the
 * file that starts then downloads like an HTTPS one, under the registry's
 * name for it.
 */

interface PickedDownload {
	url: string;
	clearance: Clearance;
}

/**
 * Where the file goes, from the instance folder, as providers::https puts it.
 * `undefined` while its name is not known: the file then brings its own.
 */
const destination = (
	dl: PageDownloadConfig | HttpsDownloadConfig,
): string | undefined => {
	if (dl.path && !/[\\/]$/.test(dl.path)) return dl.path;
	const name =
		dl.source === "page" ? pageFileName(dl) : fileNameFromUrl(dl.url);
	return name && `${dl.path ?? ""}${name}`;
};

/**
 * The size of the files already there with the checksum's hashes, or `null`
 * when they aren't, or can't be told without the file: no checksum, or an
 * archive checked by a single hash, gone once unpacked.
 */
const onDisk = async (
	options: DownloadOptions,
	dl: PageDownloadConfig | HttpsDownloadConfig,
	patchItem: PatchItem,
): Promise<{ size: number; checksum: ChecksumValue } | null> => {
	const [checksum] = await scopedChecksums([dl]);
	if (checksum === undefined) return null;
	const target = destination(dl);
	const files =
		typeof checksum !== "string"
			? checksum
			: dl.extract || !target
				? null
				: { [target]: checksum };
	if (!files) return null;
	const size = await checkFiles(options.installDir, files, patchItem);
	return size === null ? null : { size, checksum };
};

// A file the user started, and when
interface KeptPick extends PickedDownload {
	at: number;
}

// The files the user started ahead of their download, by downloadId and then
// by page address
const picks = new Map<string, Map<string, KeptPick>>();

// How long what a page handed over is sure to hold. Refused later than this,
// its page is opened again; refused sooner, opening it would change nothing.
const FRESH_FOR = 60 * 1000;

/** Forgets the files started ahead for a download that won't run. */
const forgetPicks = (id: string) => {
	picks.delete(id);
};

const pagesOf = (dl: PageDownloadConfig): string[] => [
	dl.url,
	...(dl.parts ?? []),
];

/**
 * Opens the pages of a download for the user, one after the other, and
 * keeps the file they start from each until it is due. Starts at page `from`
 * and leaves out the ones with a file already. `run` is the download running
 * meanwhile, which may be another one (see lib/download/ahead).
 */
const pickPages = async (
	options: DownloadOptions,
	dl: PageDownloadConfig,
	{ id, patchItem, signal, showGuide }: WaitingRun,
	from = 0,
): Promise<void> => {
	const key = downloadId(options);
	const pages = pagesOf(dl);
	for (const [index, url] of pages.entries()) {
		if (index < from || picks.get(key)?.has(url)) continue;
		await showGuide?.("page", signal);
		if (signal?.aborted) throw cancelledError();
		const host = new URL(url).hostname;
		patchItem(() => ({
			workingFile: pageFileName(dl) ?? host,
			waitingOn: {
				host,
				step: "download",
				part:
					pages.length > 1
						? { index: index + 1, count: pages.length }
						: undefined,
			},
		}));
		try {
			const picked = await runCancellable<PickedDownload>(
				"pick_download",
				{
					url,
					browser: browser(),
					size: await pageFileSize(url, dl.referer),
					referer: dl.referer,
				},
				id,
				signal,
			);
			if (signal?.aborted) throw cancelledError();
			const kept = picks.get(key) ?? new Map<string, KeptPick>();
			picks.set(key, kept.set(url, { ...picked, at: Date.now() }));
		} finally {
			patchItem(() => ({ waitingOn: undefined }));
		}
	}
};

/**
 * Opens the download page for the user, then downloads the file they start
 * from it. Skips the page when the file is already there with its hash. An
 * archive in parts opens every part's page before the first one downloads,
 * and `ahead` then those of the downloads after this one, so the user is
 * needed only at the start. A file its host no longer gives once it is due
 * has its page opened again, along with those of the parts still to come:
 * their files were started at the same time.
 */
const downloadPage = async (
	options: DownloadOptions,
	dl: PageDownloadConfig,
	patchItem: PatchItem,
	ahead: () => Promise<void>,
	signal?: AbortSignal,
	showGuide?: ShowGuide,
): Promise<ChecksumValue | undefined> => {
	await findPageName(dl);
	if (signal?.aborted) throw cancelledError();
	const name = pageFileName(dl);
	const id = downloadId(options);
	const pages = pagesOf(dl);

	// Asked once, along with this one's first page. A download that goes on
	// after a pause may start at a later part.
	let asked = false;
	// The file started from a page, opening the pages from it on that have none
	const find = async (index: number): Promise<PartFile> => {
		await pickPages(options, dl, { id, patchItem, signal, showGuide }, index);
		if (!asked) {
			asked = true;
			await ahead();
		}
		const picked = picks.get(id)?.get(pages[index]);
		if (signal?.aborted) throw cancelledError();
		// Forgotten meanwhile by an earlier run of this download, cancelled
		// but still ending: its page is asked for again
		if (!picked) return find(index);
		return {
			url: picked.url,
			// The first one's name is known; the others' come with them, unless
			// their pages' addresses say them
			name: index === 0 ? name : nameInAddress(pages[index]),
			clearance: picked.clearance,
			again:
				Date.now() - picked.at < FRESH_FOR
					? undefined
					: () => {
							forgetPicks(id);
							return find(index);
						},
		};
	};

	try {
		if (dl.parts)
			return await downloadParts(
				options,
				dl,
				dl.url,
				name ?? new URL(dl.url).hostname,
				pages.map((_, index) => () => find(index)),
				patchItem,
				signal,
			);
		const there = await onDisk(options, dl, patchItem);
		if (signal?.aborted) throw cancelledError();
		if (there) {
			patchItem(() => ({
				status: DownloadStatus.Downloading,
				total: { size: there.size, files: 1 },
				progress: { size: there.size, files: 1, fetched: 0 },
				workingFile: "",
			}));
			return there.checksum;
		}

		const download = (file: PartFile) =>
			downloadHttps(
				options,
				{
					url: file.url,
					name,
					path: dl.path,
					extract: dl.extract,
					resolvedChecksum: dl.resolvedChecksum,
				},
				patchItem,
				signal,
				file.clearance,
			);
		const file = await find(0);
		try {
			return await download(file);
		} catch (err) {
			if (!file.again || !isRefused(err)) throw err;
			return await download(await file.again());
		}
	} catch (err) {
		// It runs again soon: the user's part is done, unless the file's
		// address no longer holds by then
		if (!isPaused(signal) && !isTemporary(err)) forgetPicks(id);
		throw err;
	}
};

export { downloadPage, forgetPicks, onDisk, pickPages };
