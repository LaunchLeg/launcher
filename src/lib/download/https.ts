import { Channel } from "@tauri-apps/api/core";
import {
	invokeCommand,
	LauncherError,
	toLauncherError,
} from "#lib/core/errors.js";
import { cancelledError, runCancellable } from "#lib/download/cancel.js";
import type { ShowGuide } from "#lib/download/guides.js";
import { downloadId, type PatchItem } from "#lib/download/items.js";
import {
	type DownloadOptions,
	type DownloadState,
	DownloadStatus,
} from "#schema/download.js";
import type { ChecksumValue, HttpsDownloadConfig } from "#schema/registry.js";

/* HTTPS */

// The session a site grants once the user passed its check, see
// src-tauri/src/providers/page/challenge.rs
interface Clearance {
	host: string;
	cookies: string[];
	userAgent: string;
	acceptLanguage?: string;
	// The page download's `referer`, sent as the Referer header
	referer?: string;
}

/**
 * What a site's window sends as a browser. It is of the same webview as this
 * page, so it has the same user agent and languages, put together as
 * Chromium does for `Accept-Language`.
 */
const browser = () => ({
	userAgent: navigator.userAgent,
	acceptLanguage: navigator.languages
		.map((language, index) => {
			const weight = Math.max(10 - index, 1);
			return weight === 10 ? language : `${language};q=0.${weight}`;
		})
		.join(","),
});

const CHALLENGE_KEY = "errors.download.challenge";
const HTTP_FAILED_KEY = "errors.download.http_failed";
const NOT_A_FILE_KEY = "errors.download.not_a_file";

const hasKey = (err: unknown, ...keys: string[]) =>
	err instanceof LauncherError && keys.includes(err.key);

const isChallenge = (err: unknown) => hasKey(err, CHALLENGE_KEY);

/**
 * Whether the server answered with something else than the file, as it does
 * for a link that no longer holds. Nothing was transferred then.
 */
const isRefused = (err: unknown) =>
	hasKey(err, CHALLENGE_KEY, HTTP_FAILED_KEY, NOT_A_FILE_KEY);

/** What a window waiting for the user belongs to: the running download. */
interface WaitingRun {
	id: string;
	patchItem: PatchItem;
	signal?: AbortSignal;
	// Explains page downloads before the first page opens
	showGuide?: ShowGuide;
}

// The sessions sites granted, by the host that asked, until the launcher
// closes: one check then serves every file of that host
const sessions = new Map<string, Clearance>();
// The hosts that gave a file without a check when asked ahead
const unchecked = new Set<string>();

/**
 * Opens the site for the user to verify they're human, and keeps the
 * session it grants for the other files there.
 */
const passCheck = async (
	url: string,
	{ id, patchItem, signal }: WaitingRun,
): Promise<Clearance> => {
	// A window opened for a cancelled download would stay
	if (signal?.aborted) throw cancelledError();
	const host = new URL(url).hostname;
	patchItem((item) => ({
		workingFile: item.workingFile || host,
		waitingOn: { host, step: "verify" },
	}));
	try {
		const clearance = await runCancellable<Clearance>(
			"solve_challenge",
			{ url, browser: browser() },
			id,
			signal,
		);
		sessions.set(host, clearance);
		return clearance;
	} finally {
		patchItem(() => ({ waitingOn: undefined }));
	}
};

/**
 * Whether the site at `url` would ask the user to verify they're human.
 * Each host is asked once; one that can't tell counts as not asking, and
 * the download itself then finds out.
 */
const asksCheck = async (url: string): Promise<boolean> => {
	const host = new URL(url).hostname;
	if (sessions.has(host) || unchecked.has(host)) return false;
	const asks = await invokeCommand<boolean>("asks_check", { url }).catch(
		(err) => {
			console.warn("Asking a site for its check failed:", err);
			return false;
		},
	);
	if (!asks) unchecked.add(host);
	return asks;
};

/** Forgets the sessions sites granted, and which sites asked for none. */
const forgetSessions = () => {
	sessions.clear();
	unchecked.clear();
};

// Only for showing what downloads: the backend picks the real name
const fileNameFromUrl = (url: string): string => {
	const last = new URL(url).pathname.split("/").pop() ?? "";
	let name = last;
	try {
		name = decodeURIComponent(last);
	} catch {
		// Keep the raw segment
	}
	return name.split(/[\\/]/).pop() || "download";
};

// One part of an archive split into parts, see lib/download/parts
interface FilePart {
	// The archive, by the address the registry gives for its first part
	key: string;
	// From 1
	index: number;
	count: number;
	// What the archive shows as
	shown: string;
}

// One file to fetch: an HTTPS download, or the file a release picked
type FileDownload = Pick<
	HttpsDownloadConfig,
	"url" | "path" | "extract" | "resolvedChecksum"
> & {
	// The file's name, when it is not the URL's
	name?: string;
};

/**
 * Downloads a file over HTTPS in the backend, which writes only inside the
 * instance folder (see providers::https), and unpacks it when it is an archive.
 * A cancel stops the transfer itself. The next run goes on from what came of
 * a large file, until `discardPartial` removes it. With a checksum, files
 * already right are skipped and a wrong one fails; resolves with the part of
 * the checksum that was checked. With `part`, the file is only that part of
 * an archive, kept for unpacking with the others: its progress adds to theirs.
 */
const downloadHttps = async (
	options: DownloadOptions,
	dl: FileDownload,
	patchItem: PatchItem,
	signal?: AbortSignal,
	// The session a download page granted, see lib/download/page
	granted?: Clearance,
	part?: FilePart,
): Promise<ChecksumValue | undefined> => {
	const fileName = dl.name ?? fileNameFromUrl(dl.url);
	const shown =
		dl.path && !dl.extract && !/[\\/]$/.test(dl.path) ? dl.path : fileName;
	const label = part ? `${part.shown} (${part.index}/${part.count})` : shown;
	// The parts before this one count towards the progress
	const after = part && part.index > 1;

	const channel = new Channel<DownloadState>();
	channel.onmessage = (message) => {
		if (signal?.aborted) return;
		switch (message.event) {
			case "downloadStarted":
				patchItem((item) => {
					const progress = after
						? item.progress
						: { size: 0, files: 0, fetched: 0 };
					return {
						status: DownloadStatus.Downloading,
						work: undefined,
						workingFile: label,
						progress,
						total: {
							// A part keeps the total of all of them, when known
							size: Math.max(
								part ? item.total.size : 0,
								progress.size + message.data.totalBytes,
							),
							files: 1,
						},
					};
				});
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
			// Already on disk: the file, or what an earlier run brought of it
			case "fileSkipped":
				patchItem((item) => ({
					progress: {
						...item.progress,
						size: item.progress.size + (message.data.bytes || 0),
					},
				}));
				break;
			case "downloadUnpacking":
				patchItem(() => ({
					status: DownloadStatus.Patching,
					work: { phase: "unpacking", done: 0, total: 0 },
				}));
				break;
			case "workProgress":
				patchItem(() => ({ work: message.data }));
				break;
			case "downloadCompleted":
				// A part's archive is done once unpacked
				if (part) break;
				patchItem((item) => ({
					progress: { ...item.progress, files: 1 },
					workingFile: "",
					work: undefined,
				}));
				break;
		}
	};

	const id = downloadId(options);
	const download = (clearance?: Clearance) =>
		runCancellable<ChecksumValue | null>(
			"download_file",
			{
				url: dl.url,
				name: dl.name,
				dir: options.installDir,
				path: dl.path,
				extract: !!dl.extract,
				keepArchive: dl.extract?.keepArchive ?? false,
				stripRoot: dl.extract?.stripRoot ?? false,
				password: dl.extract?.password,
				checksum: dl.resolvedChecksum,
				clearance,
				part: part && { key: part.key, index: part.index },
				channel,
			},
			id,
			signal,
		);

	if (signal?.aborted) throw cancelledError();
	patchItem(() => ({ workingFile: label }));
	try {
		if (granted) return (await download(granted)) ?? undefined;
		// The site let the user in for an earlier file
		const host = new URL(dl.url).hostname;
		const session = sessions.get(host);
		if (session)
			try {
				return (await download(session)) ?? undefined;
			} catch (err) {
				if (!hasKey(err, CHALLENGE_KEY, NOT_A_FILE_KEY)) throw err;
				// It no longer holds
				sessions.delete(host);
			}
		try {
			return (await download()) ?? undefined;
		} catch (err) {
			if (!isChallenge(err)) throw err;
		}
		// The site asks the user to verify they're human first: once they did
		// in its window, the download is tried once more with the session it
		// granted. Asked again, it fails with the challenge error.
		const clearance = await passCheck(dl.url, { id, patchItem, signal });
		return (await download(clearance)) ?? undefined;
	} catch (err) {
		throw toLauncherError(err, "errors.download.failed");
	}
};

export type { Clearance, FileDownload, FilePart, WaitingRun };
export {
	asksCheck,
	browser,
	downloadHttps,
	fileNameFromUrl,
	forgetSessions,
	isRefused,
	passCheck,
};
