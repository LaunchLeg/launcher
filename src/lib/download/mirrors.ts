import { LauncherError } from "#lib/core/errors.js";
import { scopedChecksums } from "#lib/download/checksums.js";
import { downloadHttps, fileNameFromUrl } from "#lib/download/https.js";
import type { PatchItem } from "#lib/download/items.js";
import { isTemporary } from "#lib/download/retries.js";
import type { DownloadOptions } from "#schema/download.js";
import type { ChecksumValue, HttpsDownloadConfig } from "#schema/registry.js";

/*
 * The other addresses a registry gives for an HTTPS download (`mirrors`),
 * for when its own doesn't give the file.
 */

// What another server may do better. A full disk, a folder that can't be
// written or an archive that doesn't unpack would fail again.
const ELSEWHERE: ReadonlySet<string> = new Set([
	"errors.download.challenge",
	"errors.download.checksum_mismatch",
	"errors.download.connection_lost",
	"errors.download.http_failed",
	"errors.download.not_a_file",
	"errors.download.server_busy",
]);

/**
 * Downloads the file from its own address, or from the first of the others
 * that gives it. Those are used only when there is a checksum for the file
 * by now: its address may not have answered, and nothing else tells the file
 * of another server from the right one.
 */
const downloadMirrored = async (
	options: DownloadOptions,
	dl: HttpsDownloadConfig,
	patchItem: PatchItem,
	signal?: AbortSignal,
): Promise<ChecksumValue | undefined> => {
	const failures: unknown[] = [];
	const fetchFrom = async (url: string) => {
		try {
			const checked = await downloadHttps(
				options,
				// Named as the registry's own address names it
				url === dl.url ? dl : { ...dl, url, name: fileNameFromUrl(dl.url) },
				patchItem,
				signal,
			);
			return { checked };
		} catch (err) {
			if (
				signal?.aborted ||
				!(err instanceof LauncherError && ELSEWHERE.has(err.key))
			)
				throw err;
			failures.push(err);
			return undefined;
		}
	};

	const own = await fetchFrom(dl.url);
	if (own) return own.checked;
	const [expected] = dl.mirrors?.length ? await scopedChecksums([dl]) : [];
	for (const url of expected === undefined ? [] : (dl.mirrors ?? [])) {
		console.warn(`${dl.url} failed, trying ${url}:`, failures.at(-1));
		const other = await fetchFrom(url);
		if (other) return other.checked;
	}
	// One that passes on its own has all of them tried again later
	throw failures.find(isTemporary) ?? failures[0];
};

export { downloadMirrored };
