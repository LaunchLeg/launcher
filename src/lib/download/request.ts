import { invokeCommand, LauncherError } from "#lib/core/errors.js";
import { eachLimited } from "#lib/core/utils.js";
import { downloadHttps, fileNameFromUrl } from "#lib/download/https.js";
import type { PatchItem } from "#lib/download/items.js";
import type { DownloadOptions } from "#schema/download.js";
import type {
	ChecksumValue,
	DownloadConfig,
	RequestDownloadConfig,
} from "#schema/registry.js";

/*
 * Request downloads: a file whose address an https:// request answers with,
 * in a key of its JSON, along with its hash and size if the registry says
 * where. The answer is fetched whenever the registry is
 * (providers::request), so a new address shows as an update, unless nothing
 * in it is needed before the download (needsLookup); the file itself then
 * downloads like an HTTPS one.
 */

const isRequest = (dl: DownloadConfig): dl is RequestDownloadConfig =>
	dl.source === "request";

/** What the answer says about a file. */
interface RequestFile {
	url: string;
	/** "sha256:<hex>" */
	checksum?: string;
	size?: number;
}

/** Where a download's file is in the answer. */
const fileKeys = (dl: RequestDownloadConfig) => ({
	key: dl.key,
	match: dl.match,
	checksumKey: dl.checksumKey,
	sizeKey: dl.sizeKey,
});

/** One file read from one answer. */
const requestKey = (dl: RequestDownloadConfig): string => {
	const { list, field, value } = dl.match ?? {};
	return JSON.stringify([
		dl.url,
		dl.key,
		list,
		field,
		value,
		dl.checksumKey,
		dl.sizeKey,
	]);
};

// Requests made at once
const REQUESTS = 6;

/** Fetches `url` once and reads the file of each of `downloads`. */
const lookup = (url: string, downloads: RequestDownloadConfig[]) =>
	invokeCommand<(RequestFile | null)[]>("resolve_request", {
		url,
		files: downloads.map(fileKeys),
	});

/** Says what a download looks for in the answer. */
const lookedFor = (dl: RequestDownloadConfig): string =>
	dl.match ? `${dl.match.value} (${dl.key})` : dl.key;

/** Whether a new address is a new version of the file. */
const tracksAddress = (dl: RequestDownloadConfig): boolean =>
	dl.updates !== false;

/**
 * Whether the answer says anything before the file downloads: its version,
 * hash or size, or the address a checksum is matched by. Without any of them
 * it is asked for only when the file is: a registry can list thousands of
 * links that expire.
 */
const needsLookup = (dl: RequestDownloadConfig): boolean =>
	tracksAddress(dl) ||
	dl.checksum !== undefined ||
	dl.checksumKey !== undefined ||
	dl.sizeKey !== undefined;

/**
 * Sets `resolved` (and the hash and size read with it) on every request
 * download of `downloads`, replacing whatever the registry put there. With
 * `fetch` each address that is needed is requested once; otherwise, or when
 * the request fails, what was read before is kept, so an offline start still
 * knows it.
 */
const resolveRequests = async (
	downloads: DownloadConfig[],
	previous: DownloadConfig[],
	fetch: boolean,
): Promise<void> => {
	const known = new Map<string, RequestFile>();
	for (const dl of previous)
		if (isRequest(dl) && dl.resolved)
			known.set(requestKey(dl), {
				url: dl.resolved,
				checksum: dl.resolvedDigest,
				size: dl.resolvedSize,
			});

	const requests = downloads.filter(isRequest);
	// The file each download's keys gave, by requestKey; null for none
	const found = new Map<string, RequestFile | null>();
	if (fetch) {
		// By address, then by requestKey: each file is read once
		const wanted = new Map<string, Map<string, RequestDownloadConfig>>();
		for (const dl of requests.filter(needsLookup))
			wanted.set(
				dl.url,
				(wanted.get(dl.url) ?? new Map()).set(requestKey(dl), dl),
			);
		await eachLimited(wanted, REQUESTS, async ([url, group]) => {
			const list = [...group];
			try {
				const files = await lookup(
					url,
					list.map(([, dl]) => dl),
				);
				list.forEach(([key, dl], index) => {
					const file = files[index] ?? null;
					if (!file)
						console.warn(
							`The answer of ${url} has no https:// address at "${lookedFor(dl)}"`,
						);
					else if (dl.checksumKey && !file.checksum)
						console.warn(
							`The answer of ${url} has no SHA-256 hash at "${dl.checksumKey}"`,
						);
					found.set(key, file);
				});
			} catch (err) {
				console.warn(`Requesting ${url} failed:`, err);
			}
		});
	}

	for (const dl of requests) {
		const key = requestKey(dl);
		// An answer that no longer names a file has none to download
		const file = found.has(key) ? found.get(key) : known.get(key);
		dl.resolved = file?.url;
		dl.resolvedDigest = file?.checksum;
		dl.resolvedSize = file?.size;
	}
};

/**
 * The file a request download brings, with its address: requested now when it
 * never was, or always when addresses aren't versions (they may expire).
 */
const requestFile = async (dl: RequestDownloadConfig): Promise<RequestFile> => {
	if (dl.resolved && tracksAddress(dl))
		return { url: dl.resolved, checksum: dl.resolvedDigest };
	const [file] = await lookup(dl.url, [dl]);
	if (!file)
		throw new LauncherError(
			"errors.download.request_no_url",
			`The answer of ${dl.url} has no https:// address at "${lookedFor(dl)}"`,
			{ url: dl.url, key: lookedFor(dl) },
		);
	return file;
};

/**
 * Downloads the file a request download's answer names. Resolves with what
 * the instance records for it: the checksum checked, or without one the
 * file's address, when addresses are versions.
 */
const downloadRequest = async (
	options: DownloadOptions,
	dl: RequestDownloadConfig,
	patchItem: PatchItem,
	signal?: AbortSignal,
): Promise<ChecksumValue | undefined> => {
	const { url, checksum } = await requestFile(dl);
	const checked = await downloadHttps(
		options,
		{
			url,
			path: dl.path,
			extract: dl.extract,
			// The hash the answer gives belongs to the address it came with
			resolvedChecksum:
				(dl.checksum === undefined ? checksum : undefined) ??
				dl.resolvedChecksum,
		},
		patchItem,
		signal,
	);
	return checked ?? (tracksAddress(dl) ? url : undefined);
};

/** What to show for a request download: its file, or where it asks. */
const requestLabel = (dl: RequestDownloadConfig): string => {
	try {
		return fileNameFromUrl(dl.resolved ?? dl.url);
	} catch {
		return dl.resolved ?? dl.url;
	}
};

export {
	downloadRequest,
	isRequest,
	requestFile,
	requestLabel,
	resolveRequests,
	tracksAddress,
};
