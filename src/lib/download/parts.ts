import { invokeCommand } from "#lib/core/errors.js";
import { cancelledError, isPaused, whenStopped } from "#lib/download/cancel.js";
import { scopedChecksums } from "#lib/download/checksums.js";
import {
	type Clearance,
	downloadHttps,
	isRefused,
} from "#lib/download/https.js";
import { downloadId, type PatchItem } from "#lib/download/items.js";
import { isTemporary } from "#lib/download/retries.js";
import { checkFiles, withWork } from "#lib/download/work.js";
import { type DownloadOptions, DownloadStatus } from "#schema/download.js";
import type {
	ChecksumValue,
	HttpsDownloadConfig,
	PageDownloadConfig,
	ReleaseDownloadConfig,
} from "#schema/registry.js";

/*
 * RAR archives split into parts: the `parts` of an HTTPS, page or release
 * download. Each part downloads like an HTTPS file, into a folder of its own
 * beside where the archive unpacks (providers::https), one after the other;
 * once all are there the archive is unpacked from them and they go, unless it
 * fails to unpack: then they stay until the next try. A page download finds
 * all its parts before the first one downloads; what a page handed over may
 * not last until its part is due, which is then found again.
 * One that is paused, or loses its connection, goes on after the parts that
 * came whole, and within a large one.
 */

type SplitDownload =
	| HttpsDownloadConfig
	| PageDownloadConfig
	| ReleaseDownloadConfig;

// One part to fetch, found when it is due
interface PartFile {
	url: string;
	// Its own file name, when the address does not end in it: what it is
	// kept as with keepArchive
	name?: string;
	// The session a download page granted for it
	clearance?: Clearance;
	// Finds the part again, when its address was found a while ago: used once
	// if the server no longer gives the file
	again?: () => Promise<PartFile>;
}

// The parts that are there whole, from the first on (providers::https)
interface StagedParts {
	count: number;
	bytes: number;
}

const discard = (where: { dir: string; key: string; path?: string }) =>
	invokeCommand<void>("discard_parts", where).catch((err) =>
		console.warn("Removing an archive's parts failed:", err),
	);

/** Removes the file a stopped download left unfinished (providers::partial). */
const discardPartial = async (
	options: Pick<DownloadOptions, "installDir" | "download">,
): Promise<void> => {
	const { source } = options.download;
	if (source === "steam" || source === "torrent") return;
	await invokeCommand<void>("discard_partial", {
		downloadId: downloadId(options),
		dir: options.installDir,
	}).catch((err) =>
		console.warn("Removing an unfinished download failed:", err),
	);
};

/**
 * Removes what a stopped download left to go on from, once it won't: its
 * unfinished file, and the parts of an archive that came.
 */
const discardParts = async ({
	installDir,
	download: dl,
}: Pick<DownloadOptions, "installDir" | "download">): Promise<void> => {
	await discardPartial({ installDir, download: dl });
	if (!("parts" in dl) || !dl.parts?.length) return;
	const key = dl.source === "release" ? dl.resolved?.url : dl.url;
	if (key) await discard({ dir: installDir, key, path: dl.path });
};

/**
 * Downloads an archive split into parts and unpacks it. `key` names the
 * archive (the address of its first part, as the registry gives it), `name`
 * is what it shows as, and `parts` finds each part, the first included, in
 * order. Skipped when every file of its checksum map is there already.
 * Resolves with the part of the checksum that was checked.
 */
const downloadParts = async (
	options: DownloadOptions,
	dl: SplitDownload,
	key: string,
	name: string,
	parts: (() => Promise<PartFile>)[],
	patchItem: PatchItem,
	signal?: AbortSignal,
): Promise<ChecksumValue | undefined> => {
	// Only a map can tell: a single hash is the first part's, gone once unpacked
	const [checksum] = await scopedChecksums([dl]);
	if (checksum !== undefined && typeof checksum !== "string") {
		const size = await checkFiles(options.installDir, checksum, patchItem);
		if (signal?.aborted) throw cancelledError();
		if (size !== null) {
			patchItem(() => ({
				status: DownloadStatus.Downloading,
				total: { size, files: 1 },
				progress: { size, files: 1, fetched: 0 },
				workingFile: "",
			}));
			return checksum;
		}
	}

	const where = { dir: options.installDir, key, path: dl.path };
	const staged = options.resumed
		? await invokeCommand<StagedParts>("staged_parts", where)
		: undefined;
	if (signal?.aborted) throw cancelledError();
	if (staged?.count)
		patchItem((item) => ({
			total: { size: Math.max(item.total.size, staged.bytes), files: 1 },
			progress: { size: staged.bytes, files: 0, fetched: 0 },
		}));
	try {
		for (const [index, part] of parts.entries()) {
			if (index < (staged?.count ?? 0)) continue;
			if (signal?.aborted) throw cancelledError();
			const download = (file: PartFile) =>
				downloadHttps(
					options,
					{
						url: file.url,
						name: file.name,
						path: dl.path,
						// keepArchive counts once the parts are unpacked
						extract: { ...dl.extract, keepArchive: false },
						resolvedChecksum: dl.resolvedChecksum,
					},
					patchItem,
					signal,
					file.clearance,
					{ key, index: index + 1, count: parts.length, shown: name },
				);
			const file = await part();
			try {
				await download(file);
			} catch (err) {
				if (!file.again || !isRefused(err)) throw err;
				await download(await file.again());
			}
		}
		if (signal?.aborted) throw cancelledError();
	} catch (err) {
		// They are gone on from; the queue removes them if it never does
		if (isPaused(signal) || isTemporary(err)) throw err;
		// The part a cancel stopped is still open for a moment
		if (signal?.aborted) await whenStopped(options.installDir);
		// The parts that came are no use without the others
		await discard(where);
		throw err;
	}
	// Outside the try: the parts of an archive that fails to unpack are kept
	patchItem(() => ({
		status: DownloadStatus.Patching,
		workingFile: name,
		work: { phase: "unpacking", done: 0, total: 0 },
	}));
	const checked = await withWork(patchItem, (channel) =>
		invokeCommand<ChecksumValue | null>("unpack_parts", {
			...where,
			count: parts.length,
			keepArchive: dl.extract?.keepArchive ?? false,
			stripRoot: dl.extract?.stripRoot ?? false,
			password: dl.extract?.password,
			checksum: dl.resolvedChecksum,
			channel,
		}),
	);
	patchItem((item) => ({
		progress: { ...item.progress, files: 1 },
		workingFile: "",
	}));
	return checked ?? undefined;
};

export type { PartFile };
export { discardPartial, discardParts, downloadParts };
