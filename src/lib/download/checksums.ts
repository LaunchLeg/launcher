import { invokeCommand } from "#lib/core/errors.js";
import { eachLimited } from "#lib/core/utils.js";
import { resolveActions } from "#lib/download/actions.js";
import {
	findPageName,
	needsPageName,
	pageFileName,
} from "#lib/download/hosts.js";
import { downloadKey } from "#lib/download/items.js";
import { registryDownloads } from "#lib/download/providers.js";
import { releaseRecord, resolveReleases } from "#lib/download/release.js";
import { resolveRequests, tracksAddress } from "#lib/download/request.js";
import { folderKeep, keepRunner } from "#lib/instance/keep.js";
import { registryApps } from "#lib/tools/core.js";
import type { DownloadOptions } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import {
	type ChecksumValue,
	type DownloadConfig,
	isSafeRelativePath,
	type RegistryDetails,
} from "#schema/registry.js";

/*
 * Checksums of downloads (see `checksum` in schema/registry). The registry's
 * value is resolved here: a URL is fetched, and whatever is not a usable hash
 * or path is dropped. Which part of it a download checks is left to the
 * backend (download::checksum), which also does the hashing.
 */

const HASH = /^(sha256:)?[0-9a-f]{64}$/i;

// Checksum addresses fetched at once: a registry can list thousands
const FETCHES = 6;

const isChecksumUrl = (value: string): boolean => /^https:\/\//i.test(value);

/** Hashes by path, keeping only usable hashes at paths inside the instance. */
const cleanMap = (
	map: Record<string, unknown>,
	source: string,
): Record<string, string> | undefined => {
	const clean: Record<string, string> = {};
	for (const [path, hash] of Object.entries(map)) {
		if (
			typeof hash === "string" &&
			HASH.test(hash.trim()) &&
			isSafeRelativePath(path)
		)
			clean[path] = hash.trim();
		else console.warn(`Ignoring checksum entry "${path}" from ${source}`);
	}
	return Object.keys(clean).length ? clean : undefined;
};

/**
 * A checksum as a registry or its checksum URL gives it: a hash, a map of
 * hashes by path, JSON with either, or sha256sum output. `undefined` when
 * nothing in it is usable.
 */
const parseChecksums = (
	value: unknown,
	source: string,
): ChecksumValue | undefined => {
	if (value && typeof value === "object" && !Array.isArray(value))
		return cleanMap(value as Record<string, unknown>, source);
	if (typeof value !== "string") return undefined;
	const text = value.trim();
	if (HASH.test(text)) return text;
	if (text.startsWith("{") || text.startsWith('"')) {
		try {
			return parseChecksums(JSON.parse(text), source);
		} catch {
			// Not JSON after all
		}
	}
	// sha256sum: "<hash>  <path>", or "<hash> *<path>" in binary mode
	const lines = text.split(/\r?\n/).filter((line) => line.trim());
	const entries = lines.map((line) => line.match(/^\s*(\S+)\s+\*?(.+?)\s*$/));
	if (lines.length === 1 && !entries[0]) return undefined;
	const map: Record<string, string> = {};
	for (const [index, entry] of entries.entries()) {
		if (entry) map[entry[2].replace(/\\/g, "/")] = entry[1];
		else
			console.warn(`Ignoring checksum line "${lines[index]}" from ${source}`);
	}
	return cleanMap(map, source);
};

/** What a checksum URL holds; `undefined` when it can't be read. */
const fetchChecksums = async (
	url: string,
): Promise<ChecksumValue | undefined> => {
	try {
		const body = await invokeCommand<string>("fetch_checksums", { url });
		return parseChecksums(body, url);
	} catch (err) {
		console.warn(`Fetching checksums from ${url} failed:`, err);
		return undefined;
	}
};

/** A download's checksum URL: the hashes fetched for it are for that file. */
const checksumUrlKey = (dl: DownloadConfig): string =>
	JSON.stringify([dl.checksum, downloadKey(dl)]);

/** Whether any download needs the network to be looked up, see resolveChecksums. */
const looksUp = (registry: RegistryDetails): boolean =>
	registryDownloads(registry).some(
		({ source, checksum }) =>
			source === "release" ||
			source === "actions" ||
			source === "request" ||
			(typeof checksum === "string" && isChecksumUrl(checksum)),
	);

/**
 * Sets `resolvedChecksum` on every download of the registry, replacing
 * whatever the registry put there. Inline values are parsed right away. A
 * checksum URL is fetched only with `fetch` (once per URL); otherwise, or
 * when the fetch fails, the value resolved for the same download before is
 * kept, so an offline start still knows it. Release, actions and request downloads are
 * looked up first, the same way (see the module of each in lib/download): one
 * without a checksum of its own takes the hash the forge, or the request's
 * answer, gives for its file.
 */
const resolveChecksums = async (
	registry: RegistryDetails,
	previous: RegistryDetails | null,
	fetch: boolean,
): Promise<void> => {
	const previousDownloads = previous ? registryDownloads(previous) : [];
	const downloads = registryDownloads(registry);
	await resolveReleases(downloads, previousDownloads, fetch);
	await resolveActions(downloads, previousDownloads, fetch);
	await resolveRequests(downloads, previousDownloads, fetch);

	const known = new Map<string, ChecksumValue>();
	for (const dl of previousDownloads)
		if (
			typeof dl.checksum === "string" &&
			isChecksumUrl(dl.checksum) &&
			dl.resolvedChecksum !== undefined
		)
			known.set(checksumUrlKey(dl), dl.resolvedChecksum);

	const urls = [
		...new Set(
			downloads
				.map((dl) => dl.checksum)
				.filter((c): c is string => typeof c === "string" && isChecksumUrl(c)),
		),
	];
	const fetched = new Map<string, ChecksumValue>();
	if (fetch)
		await eachLimited(urls, FETCHES, async (url) => {
			const value = await fetchChecksums(url);
			if (value !== undefined) fetched.set(url, value);
		});

	for (const dl of downloads) {
		const checksum = dl.checksum;
		const resolved =
			checksum === undefined
				? (dl.source === "release" || dl.source === "actions") &&
					dl.resolved?.digest
					? parseChecksums(dl.resolved.digest, dl.repo)
					: dl.source === "request" && dl.resolvedDigest
						? parseChecksums(dl.resolvedDigest, dl.url)
						: undefined
				: typeof checksum === "string" && isChecksumUrl(checksum)
					? (fetched.get(checksum) ?? known.get(checksumUrlKey(dl)))
					: parseChecksums(checksum, registry.id);
		// A Steam or torrent download brings many files: one hash names none
		if (
			(dl.source === "steam" || dl.source === "torrent") &&
			typeof resolved === "string"
		) {
			console.warn(
				`Ignoring a single checksum on a ${dl.source} download in ${registry.id}: it needs hashes by path`,
			);
			dl.resolvedChecksum = undefined;
		} else dl.resolvedChecksum = resolved;
	}
	await Promise.all(registryApps(registry).map(dropKept));
};

/**
 * Leaves the files the player keeps out of the app's checksum maps: the
 * player changes them as they like, which never makes the install damaged
 * or out of date, and a download leaves them as they are anyway (see
 * lib/instance/keep). Every check and record reads these maps, so they all
 * agree. A map left with nothing to check is no checksum. What it leaves
 * out stays in `keptChecksum`: a download whose kept file is missing checks
 * it too, so it isn't skipped (see DownloadQueue.withKept).
 */
const dropKept = async (app: RegistryDetails["apps"][number]) => {
	const keep = folderKeep(app);
	if (!keep.length) return;
	const maps = registryDownloads({ apps: [app] }).flatMap((dl) =>
		dl.resolvedChecksum !== undefined && typeof dl.resolvedChecksum !== "string"
			? [{ dl, map: dl.resolvedChecksum }]
			: [],
	);
	const paths = [...new Set(maps.flatMap(({ map }) => Object.keys(map)))];
	if (!paths.length) return;
	const kept = new Set(
		await keepRunner.match(paths, keep).catch((err) => {
			console.warn(`Matching the files ${app.id} keeps failed:`, err);
			return [];
		}),
	);
	if (!kept.size) return;
	for (const { dl, map } of maps) {
		const entries = Object.entries(map);
		const left = entries.filter(([path]) => !kept.has(path));
		const dropped = entries.filter(([path]) => kept.has(path));
		dl.resolvedChecksum = left.length ? Object.fromEntries(left) : undefined;
		dl.keptChecksum = dropped.length ? Object.fromEntries(dropped) : undefined;
	}
};

/**
 * The download with its checksum URL fetched, when the registry's lookup
 * hasn't come to it yet: one started right after its registry was added is
 * checked all the same.
 */
const withFetchedChecksum = async (
	options: DownloadOptions,
): Promise<DownloadOptions> => {
	const dl = options.download;
	if (
		dl.resolvedChecksum !== undefined ||
		dl.keptChecksum !== undefined ||
		typeof dl.checksum !== "string" ||
		!isChecksumUrl(dl.checksum)
	)
		return options;
	let value = await fetchChecksums(dl.checksum);
	if (value === undefined) return options;
	if (typeof value === "string") {
		// As in resolveChecksums: one hash names none of many files
		if (dl.source === "steam" || dl.source === "torrent") return options;
	} else if (options.keep?.length) {
		const kept = new Set(
			await keepRunner.match(Object.keys(value), options.keep),
		);
		value = Object.fromEntries(
			Object.entries(value).filter(([path]) => !kept.has(path)),
		);
		if (!Object.keys(value).length) return options;
	}
	return {
		...options,
		download: { ...dl, resolvedChecksum: value },
	} as DownloadOptions;
};

/** Same checksum, whatever order a map's paths are in. */
const sameChecksum = (
	a: ChecksumValue | undefined,
	b: ChecksumValue | undefined,
): boolean => {
	if (a === undefined || b === undefined) return a === b;
	if (typeof a === "string" || typeof b === "string") return a === b;
	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length &&
		keys.every((key) => a[key] === b[key])
	);
};

/**
 * What each download would check, as the backend scopes it: the value it
 * records once it is installed. `undefined` for a download without a usable
 * checksum. A Steam or torrent download gets a map: the entries inside the
 * folder it installs into.
 */
const scopedChecksums = async (
	downloads: DownloadConfig[],
): Promise<(ChecksumValue | undefined)[]> => {
	const withChecksum = downloads.filter(
		(dl) => dl.resolvedChecksum !== undefined,
	);
	// A map names a page's file by the name it is saved as
	await Promise.all(
		withChecksum.map((dl) =>
			dl.source === "page" && typeof dl.resolvedChecksum !== "string"
				? findPageName(dl)
				: undefined,
		),
	);
	const scoped = withChecksum.length
		? await invokeCommand<(ChecksumValue | null)[]>("scoped_checksums", {
				downloads: withChecksum.map((dl) =>
					// A release or actions download is one HTTPS file: the one it picked
					dl.source === "release" || dl.source === "actions"
						? {
								source: "https",
								url: dl.resolved?.url,
								name: dl.resolved?.name,
								path: dl.path,
								extract: !!dl.extract,
								checksum: dl.resolvedChecksum,
							}
						: // So is a request download: the one its answer named
							dl.source === "request"
							? {
									source: "https",
									url: dl.resolved,
									path: dl.path,
									extract: !!dl.extract,
									checksum: dl.resolvedChecksum,
								}
							: // So is a page download, under the registry's name for it
								dl.source === "page"
								? {
										source: "https",
										url: dl.url,
										name: pageFileName(dl),
										path: dl.path,
										extract: !!dl.extract,
										checksum: dl.resolvedChecksum,
									}
								: {
										source: dl.source,
										url: dl.source === "steam" ? undefined : dl.url,
										path: dl.path,
										extract: dl.source === "https" && !!dl.extract,
										checksum: dl.resolvedChecksum,
									},
				),
			})
		: [];
	return downloads.map((dl) => {
		const index = withChecksum.indexOf(dl);
		return index === -1 ? undefined : (scoped[index] ?? undefined);
	});
};

/**
 * Whether a download says which version it is: it has a checksum, or it is
 * a release download whose file was looked up (or a request download whose
 * addresses are versions). One whose lookup failed so far says nothing,
 * rather than an update that isn't there.
 */
const isTracked = ({ download: dl }: DownloadOptions): boolean =>
	dl.resolvedChecksum !== undefined ||
	(dl.source === "release" && !!dl.resolved) ||
	(dl.source === "request" && tracksAddress(dl) && !!dl.resolved);

/**
 * Whether what a forge has now is no update (updates: false): the file is
 * then current once it is installed, whichever one it is. A checksum of the
 * registry's own still tells a new version.
 */
const staysInstalled = (dl: DownloadConfig): boolean =>
	(dl.source === "release" || dl.source === "actions") &&
	dl.updates === false &&
	dl.checksum === undefined;

/**
 * What each download records once installed (see processDownload): its
 * scoped checksum, or for a release download without one the addresses of
 * the file it picked and its parts (releaseRecord). `undefined` for a
 * download that says nothing of its version.
 */
const installedRecords = async (
	downloads: DownloadConfig[],
): Promise<(ChecksumValue | undefined)[]> => {
	const scoped = await scopedChecksums(downloads);
	return downloads.map(
		(dl, index) =>
			scoped[index] ??
			(dl.source === "release" && dl.resolved
				? releaseRecord(dl.resolved)
				: dl.source === "request" && tracksAddress(dl)
					? dl.resolved
					: undefined),
	);
};

/**
 * The downloads with a checksum whose recorded one is missing or differs
 * from the registry's: a new version, or an install from before checksums.
 * A release download without a checksum compares the address of its file
 * instead, and one with updates off only needs a record (see
 * staysInstalled). Downloading them is cheap when the files are right already: the
 * backend hashes them first and only records them. Without `askHosts`, one
 * that would need a file host to be asked first is left out: going through a
 * whole library asks no site.
 */
const outdatedDownloads = async (
	downloads: DownloadOptions[],
	entry: LibraryEntry | undefined,
	{ askHosts = true }: { askHosts?: boolean } = {},
): Promise<DownloadOptions[]> => {
	const checked = downloads.filter(
		(options) =>
			isTracked(options) &&
			(askHosts ||
				options.download.source !== "page" ||
				typeof options.download.resolvedChecksum === "string" ||
				!needsPageName(options.download)),
	);
	const scoped = await installedRecords(checked.map((o) => o.download));
	return checked.filter((options, index) => {
		const expected = scoped[index];
		const recorded = entry?.checksums?.[downloadKey(options.download)];
		if (expected === undefined) return false;
		return staysInstalled(options.download)
			? recorded === undefined
			: !sameChecksum(recorded, expected);
	});
};

/**
 * Downloads to run before a launch. Launch mods are refreshed every time, but
 * with a checksum the backend only transfers what differs on disk. An
 * extracted archive with a single hash comes again whole when any of its
 * files changed, so it is left out while its record is current; so is a release file without a
 * checksum, while it is the one recorded.
 */
const launchRefresh = async (
	downloads: DownloadOptions[],
	entry: LibraryEntry | undefined,
): Promise<DownloadOptions[]> => {
	const archives = downloads.filter((o) => {
		const dl = o.download;
		// Checked against the newest file, it would download that one
		if (staysInstalled(dl)) return true;
		if (dl.source === "https")
			return !!dl.extract && typeof dl.resolvedChecksum === "string";
		// The user would have to open the page before every launch: only a
		// new checksum brings it back, never a missing one
		if (dl.source === "page")
			return (
				dl.resolvedChecksum === undefined ||
				(!!dl.extract && typeof dl.resolvedChecksum === "string")
			);
		// Nor is a request whose addresses aren't versions: only a new
		// checksum brings it back
		if (dl.source === "request" && !tracksAddress(dl))
			return (
				dl.resolvedChecksum === undefined ||
				(!!dl.extract && typeof dl.resolvedChecksum === "string")
			);
		// Without a checksum nothing on disk can be checked, archive or not
		if (
			dl.source === "release" ||
			dl.source === "actions" ||
			dl.source === "request"
		)
			return (
				isTracked(o) &&
				(dl.resolvedChecksum === undefined ||
					(!!dl.extract && typeof dl.resolvedChecksum === "string"))
			);
		return false;
	});
	if (!archives.length) return downloads;
	// Without the check they all refresh, as they did before checksums
	const outdated = new Set(
		await outdatedDownloads(archives, entry).catch(() => archives),
	);
	return downloads.filter((o) => !archives.includes(o) || outdated.has(o));
};

/** Library update that drops the records of the given downloads. */
const forgetChecksums =
	(downloads: DownloadOptions["download"][]) =>
	(entry: LibraryEntry): Pick<LibraryEntry, "checksums"> => {
		const checksums = { ...(entry.checksums ?? {}) };
		for (const dl of downloads) delete checksums[downloadKey(dl)];
		return { checksums };
	};

export {
	forgetChecksums,
	launchRefresh,
	looksUp,
	outdatedDownloads,
	parseChecksums,
	resolveChecksums,
	sameChecksum,
	scopedChecksums,
	withFetchedChecksum,
};
