import {
	invokeCommand,
	LauncherError,
	toLauncherError,
} from "#lib/core/errors.js";
import { eachLimited } from "#lib/core/utils.js";
import { downloadHttps } from "#lib/download/https.js";
import type { PatchItem } from "#lib/download/items.js";
import { downloadParts } from "#lib/download/parts.js";
import type { DownloadOptions } from "#schema/download.js";
import type {
	ChecksumValue,
	DownloadConfig,
	ReleaseAsset,
	ReleaseDownloadConfig,
	ResolvedRelease,
} from "#schema/registry.js";

/*
 * Release downloads: a file attached to a release on GitHub, Gitea or
 * Forgejo. Which file that is gets looked up whenever the registry is
 * fetched (providers::release), so a new "latest" shows as an update; the file
 * itself then downloads like an HTTPS one.
 */

interface ReleaseMatch {
	tag: string;
	assets: ({
		name: string;
		url: string;
		size?: number;
		digest?: string;
	} | null)[];
}

const isRelease = (dl: DownloadConfig): dl is ReleaseDownloadConfig =>
	dl.source === "release";

/** The release a download takes its file from: one lookup serves them all. */
const releaseKey = (dl: ReleaseDownloadConfig): string =>
	JSON.stringify([
		dl.provider ?? "github",
		dl.host ?? "",
		dl.repo,
		dl.release ?? "latest",
		!!dl.prerelease,
		!!dl.older,
	]);

// A release is looked up at most this often: refreshes come every 10
// minutes, and GitHub answers 60 lookups an hour without signing in
const LOOKUP_EVERY = 30 * 60 * 1000;
// Releases looked up at once
const LOOKUPS = 6;
// When each release was last looked up, by releaseKey
const lastLookup = new Map<string, number>();

/** Forgets when releases were looked up, so the next fetch looks again. */
const forgetLookups = () => lastLookup.clear();

/** The files a download picks: its file, then its parts. */
const patternsOf = (dl: ReleaseDownloadConfig): string[] => [
	dl.file,
	...(dl.parts ?? []),
];

/** What a download picks from its release: its file and its parts. */
const fileKey = (dl: ReleaseDownloadConfig): string =>
	`${releaseKey(dl)}|${JSON.stringify(patternsOf(dl))}`;

/**
 * Asks the forge for the release `dl` names, and what the patterns of each of
 * `downloads` pick from it (with `older`, from an older one that has them).
 */
const lookup = (dl: ReleaseDownloadConfig, downloads: string[][]) =>
	invokeCommand<ReleaseMatch[]>("resolve_release", {
		provider: dl.provider,
		host: dl.host,
		repo: dl.repo,
		release: dl.release,
		prerelease: dl.prerelease,
		older: dl.older,
		downloads,
	});

const toAsset = (asset: ReleaseMatch["assets"][number]): ReleaseAsset | null =>
	asset && {
		name: asset.name,
		url: asset.url,
		// A forge gives 0 for a file it only links to (Forgejo's external
		// assets): not known, rather than empty
		size: asset.size || undefined,
		digest: asset.digest,
	};

/** The first of a download's patterns that matched no file. */
const missingFile = (
	match: ReleaseMatch,
	files: string[],
): string | undefined => files.find((_, index) => !match.assets[index]);

/**
 * What a download picked, from the asset each of its patterns matched
 * (`patternsOf`, in order): nothing when one matched none. An archive in
 * parts has its parts, and all their sizes when each one's is known.
 */
const toResolved = (match: ReleaseMatch): ResolvedRelease | undefined => {
	const { tag } = match;
	const assets = match.assets.map(toAsset);
	if (!assets.every((asset) => !!asset)) return undefined;
	const [first, ...parts] = assets;
	if (!parts.length) return { tag, ...first };
	const sizes = assets.map((asset) => asset.size);
	return {
		tag,
		...first,
		size: sizes.every((size) => size !== undefined)
			? sizes.reduce((all, size) => all + size, 0)
			: undefined,
		parts,
	};
};

/**
 * Sets `resolved` on every release download of `downloads`, replacing
 * whatever the registry put there. With `fetch` each release is looked up
 * once; otherwise, or when the lookup fails (offline, a rate limit), the file
 * picked for it before is kept, so an offline start still knows it.
 */
const resolveReleases = async (
	downloads: DownloadConfig[],
	previous: DownloadConfig[],
	fetch: boolean,
): Promise<void> => {
	const known = new Map<string, ResolvedRelease>();
	for (const dl of previous)
		if (isRelease(dl) && dl.resolved) known.set(fileKey(dl), dl.resolved);

	const releases = downloads.filter(isRelease);
	const groups = new Map<string, ReleaseDownloadConfig[]>();
	for (const dl of releases)
		groups.set(releaseKey(dl), [...(groups.get(releaseKey(dl)) ?? []), dl]);

	// What each download picked, by fileKey; undefined for nothing
	const found = new Map<string, ResolvedRelease | undefined>();
	// Looked up a short while ago, with every file known already
	const recent = (key: string, group: ReleaseDownloadConfig[]) =>
		Date.now() - (lastLookup.get(key) ?? Number.NEGATIVE_INFINITY) <
			LOOKUP_EVERY && group.every((dl) => known.has(fileKey(dl)));
	if (fetch)
		await eachLimited(groups, LOOKUPS, async ([key, group]) => {
			if (recent(key, group)) return;
			const wanted = [
				...new Map(group.map((dl) => [fileKey(dl), patternsOf(dl)])),
			];
			try {
				const matches = await lookup(
					group[0],
					wanted.map(([, files]) => files),
				);
				lastLookup.set(key, Date.now());
				wanted.forEach(([fileKey, files], index) => {
					const match = matches[index];
					const missing = missingFile(match, files);
					if (missing !== undefined)
						console.warn(
							`No file of ${group[0].repo} ${match.tag} matches "${missing}"`,
						);
					found.set(fileKey, toResolved(match));
				});
			} catch (err) {
				console.warn(`Looking up ${group[0].repo}'s release failed:`, err);
			}
		});

	for (const dl of releases) {
		const key = fileKey(dl);
		// A release that has no such file any more has none to download
		dl.resolved = found.has(key) ? found.get(key) : known.get(key);
	}
};

/**
 * The file a release download brings, with its parts: looked up now when
 * it never was.
 */
const releaseFile = async (
	dl: ReleaseDownloadConfig,
): Promise<ResolvedRelease> => {
	if (dl.resolved) return dl.resolved;
	const files = patternsOf(dl);
	let match: ReleaseMatch;
	try {
		[match] = await lookup(dl, [files]);
	} catch (err) {
		throw toLauncherError(err, "errors.download.release_failed");
	}
	const missing = missingFile(match, files);
	if (missing !== undefined)
		throw new LauncherError(
			"errors.download.release_no_file",
			`No file of ${dl.repo} ${match.tag} matches "${missing}"`,
			{ repo: dl.repo, release: match.tag, file: missing },
		);
	return toResolved(match) as ResolvedRelease;
};

/**
 * What a release download without a checksum records once installed: the
 * addresses of its file and its parts, which change with each release.
 */
const releaseRecord = (resolved: ResolvedRelease): string =>
	[resolved.url, ...(resolved.parts ?? []).map(({ url }) => url)].join("\n");

/**
 * Downloads the file a release download picked. Resolves with what the
 * instance records for it: the checksum checked, or without one the
 * addresses the file and its parts came from, which change with each
 * release.
 */
const downloadRelease = async (
	options: DownloadOptions,
	dl: ReleaseDownloadConfig,
	patchItem: PatchItem,
	signal?: AbortSignal,
): Promise<ChecksumValue | undefined> => {
	const file = await releaseFile(dl);
	if (dl.parts) {
		const files = [file, ...(file.parts ?? [])];
		const checked = await downloadParts(
			options,
			// Looked up just now: the forge's hash was not known before
			{ ...dl, resolvedChecksum: dl.resolvedChecksum ?? file.digest },
			file.url,
			file.name,
			files.map(({ url, name }) => async () => ({ url, name })),
			patchItem,
			signal,
		);
		return checked ?? releaseRecord(file);
	}
	const checked = await downloadHttps(
		options,
		{
			url: file.url,
			name: file.name,
			path: dl.path,
			extract: dl.extract,
			// Looked up just now: the forge's hash was not known before
			resolvedChecksum: dl.resolvedChecksum ?? file.digest,
		},
		patchItem,
		signal,
	);
	return checked ?? releaseRecord(file);
};

/** What to show for a release download: its file, or what it looks for. */
const releaseLabel = (dl: ReleaseDownloadConfig): string =>
	dl.resolved?.name ?? dl.file.replace(/^regex:/, "");

export {
	downloadRelease,
	forgetLookups,
	isRelease,
	releaseLabel,
	releaseRecord,
	resolveReleases,
};
