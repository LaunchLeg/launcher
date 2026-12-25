import {
	invokeCommand,
	LauncherError,
	toLauncherError,
} from "#lib/core/errors.js";
import { eachLimited } from "#lib/core/utils.js";
import { downloadHttps } from "#lib/download/https.js";
import type { PatchItem } from "#lib/download/items.js";
import type { DownloadOptions } from "#schema/download.js";
import type {
	ActionsDownloadConfig,
	ChecksumValue,
	DownloadConfig,
	ResolvedArtifact,
} from "#schema/registry.js";

/*
 * Actions downloads: an artifact of a branch's newest successful GitHub
 * Actions build. Which one that is gets looked up whenever the registry is
 * fetched (providers::actions), always with the hash GitHub gives it, so a new
 * build shows as an update; the file itself then downloads like an HTTPS one.
 */

const isActions = (dl: DownloadConfig): dl is ActionsDownloadConfig =>
	dl.source === "actions";

/** The builds a download takes its artifact from: one lookup serves them all. */
const buildsKey = (dl: ActionsDownloadConfig): string =>
	JSON.stringify([dl.repo, dl.workflow, dl.branch]);

const artifactKey = (dl: ActionsDownloadConfig): string =>
	JSON.stringify([dl.repo, dl.workflow, dl.branch, dl.artifact]);

// As for releases: refreshes come every 10 minutes, and GitHub answers 60
// requests an hour without signing in. A lookup takes at least two.
const LOOKUP_EVERY = 30 * 60 * 1000;
// Builds looked up at once
const LOOKUPS = 6;
// When each was last looked up, by buildsKey
const lastLookup = new Map<string, number>();

/** Forgets when builds were looked up, so the next fetch looks again. */
const forgetBuildLookups = () => lastLookup.clear();

const lookup = (dl: ActionsDownloadConfig, artifacts: string[]) =>
	invokeCommand<(ResolvedArtifact | null)[]>("resolve_actions", {
		repo: dl.repo,
		workflow: dl.workflow,
		branch: dl.branch,
		artifacts,
	});

/**
 * Sets `resolved` on every actions download of `downloads`, replacing
 * whatever the registry put there. With `fetch` each branch's builds are
 * looked up once; otherwise, or when the lookup fails (offline, a rate limit),
 * the artifact picked before is kept, so an offline start still knows it.
 */
const resolveActions = async (
	downloads: DownloadConfig[],
	previous: DownloadConfig[],
	fetch: boolean,
): Promise<void> => {
	const known = new Map<string, ResolvedArtifact>();
	for (const dl of previous)
		if (isActions(dl) && dl.resolved) known.set(artifactKey(dl), dl.resolved);

	const actions = downloads.filter(isActions);
	const groups = new Map<string, ActionsDownloadConfig[]>();
	for (const dl of actions)
		groups.set(buildsKey(dl), [...(groups.get(buildsKey(dl)) ?? []), dl]);

	// What each download picked, by artifactKey; null for nothing
	const found = new Map<string, ResolvedArtifact | null>();
	// Looked up a short while ago, with every artifact known already
	const recent = (key: string, group: ActionsDownloadConfig[]) =>
		Date.now() - (lastLookup.get(key) ?? Number.NEGATIVE_INFINITY) <
			LOOKUP_EVERY && group.every((dl) => known.has(artifactKey(dl)));
	if (fetch)
		await eachLimited(groups, LOOKUPS, async ([key, group]) => {
			if (recent(key, group)) return;
			const wanted = [
				...new Map(group.map((dl) => [artifactKey(dl), dl.artifact])),
			];
			try {
				const artifacts = await lookup(
					group[0],
					wanted.map(([, artifact]) => artifact),
				);
				lastLookup.set(key, Date.now());
				wanted.forEach(([key, artifact], index) => {
					if (!artifacts[index])
						console.warn(
							`No artifact of ${group[0].repo}'s newest builds of ${group[0].branch} matches "${artifact}"`,
						);
					found.set(key, artifacts[index] ?? null);
				});
			} catch (err) {
				console.warn(`Looking up ${group[0].repo}'s builds failed:`, err);
			}
		});

	for (const dl of actions) {
		const key = artifactKey(dl);
		dl.resolved = found.has(key)
			? (found.get(key) ?? undefined)
			: known.get(key);
	}
};

/** The artifact a download brings: looked up now when it never was. */
const artifactOf = async (
	dl: ActionsDownloadConfig,
): Promise<ResolvedArtifact> => {
	if (dl.resolved) return dl.resolved;
	const [artifact] = await lookup(dl, [dl.artifact]).catch((err) => {
		throw toLauncherError(err, "errors.download.actions_failed");
	});
	if (!artifact)
		throw new LauncherError(
			"errors.download.actions_no_file",
			`No artifact of ${dl.repo}'s newest builds of ${dl.branch} matches "${dl.artifact}"`,
			{ repo: dl.repo, branch: dl.branch, file: dl.artifact },
		);
	return artifact;
};

// What a download fails with when nightly.link, which passes the artifacts on
// (see providers::actions), is down
const NO_ANSWER: ReadonlySet<string> = new Set([
	"errors.download.connection_lost",
	"errors.download.server_busy",
]);

/**
 * Downloads the artifact an actions download picked. Resolves with the
 * checksum checked, which the instance records.
 */
const downloadActions = async (
	options: DownloadOptions,
	dl: ActionsDownloadConfig,
	patchItem: PatchItem,
	signal?: AbortSignal,
): Promise<ChecksumValue | undefined> => {
	const artifact = await artifactOf(dl);
	return downloadHttps(
		options,
		{
			url: artifact.url,
			name: artifact.name,
			path: dl.path,
			extract: dl.extract,
			// Looked up just now: GitHub's hash was not known before
			resolvedChecksum: dl.resolvedChecksum ?? artifact.digest,
		},
		patchItem,
		signal,
	).catch((err) => {
		if (!(err instanceof LauncherError && NO_ANSWER.has(err.key))) throw err;
		throw new LauncherError(
			"errors.download.actions_unavailable",
			`nightly.link did not send the artifact: ${err.key}`,
			{ repo: dl.repo },
		);
	});
};

/** What to show for an actions download: its artifact, or what it looks for. */
const actionsLabel = (dl: ActionsDownloadConfig): string =>
	dl.resolved?.name ?? dl.artifact.replace(/^regex:/, "");

export { actionsLabel, downloadActions, forgetBuildLookups, resolveActions };
