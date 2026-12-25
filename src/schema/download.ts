import type { Channel } from "@tauri-apps/api/core";
import type { LauncherError } from "#lib/core/errors.js";
import type {
	DownloadConfig,
	Os,
	PatchDetails,
	SteamDownloadConfig,
} from "#schema/registry.js";

interface DownloadOptions {
	instanceId: string;
	installDir: string;
	// What to download; the same config instances and mods use in the registry
	download: DownloadConfig;
	// The variant being installed; Windows when not set
	os?: Os;
	// Set when the download belongs to a mod rather than the instance itself
	modId?: string;
	// What the player keeps in the folder (see lib/instance/keep): put aside
	// while the download runs
	keep?: string[];
	// An earlier run of it was paused or lost its connection: the parts of an
	// archive it brought are still there (a single file's rest the backend
	// knows by itself, see providers::partial)
	resumed?: boolean;
	channel?: Channel<DownloadState>;
}

/**
 * A patch as one step of a download job, in its place among the downloads
 * (see DownloadQueue.enqueue): the run of a mod's or an instance's adjacent
 * patch tasks, or one of the app's patches.
 */
interface PatchStepOptions {
	appId: string;
	instanceId: string;
	installDir: string;
	patch: PatchDetails;
	// Set when the patch belongs to a mod rather than the instance itself
	modId?: string;
	// What the player keeps in the folder: set for a mod's or the instance's
	// patch tasks, which change a kept file only when it just came
	keep?: string[];
}

/** One step of a download job: a download or a patch. */
type JobInput = DownloadOptions | PatchStepOptions;

const isPatchStep = (input: JobInput): input is PatchStepOptions =>
	"patch" in input;

/**
 * Patches to run for an instance after the steps of a download job, in
 * order. Until every `install` one ran, the instance's patches read as
 * pending.
 */
interface PatchJob {
	appId: string;
	instanceId: string;
	installDir: string;
	patches: PatchDetails[];
}

/** Moving an installed game's files to another folder. */
interface MoveJob {
	appId: string;
	instanceId: string;
	from: string;
	to: string;
	// What the game starts, so one that runs is never moved
	executable?: string;
	// The process that is the game when it isn't `executable` in `from`: for
	// a game a tool opens, the tool's with the game's file
	runningAs?: { dir: string; executable: string; file?: string };
}

/** Copying a game Steam has installed into a folder of the launcher's. */
interface CopyJob {
	appId: string;
	instanceId: string;
	steamAppId: number;
	// Where Steam has it, to show
	from: string;
	to: string;
	// Steam has another version: only the files these downloads have are
	// copied, and the ones `keep` lists (see copyLimits)
	only?: SteamDownloadConfig[];
	keep?: string[];
}

interface InstanceManifest {
	manifestId: string;
	// The download's file list the sizes were counted for
	files?: string[];
	creationTime: number;
	totalUncompressedSize: number;
	totalCompressedSize: number;
}

/**
 * What an HTTPS or torrent download takes, read before it starts (see
 * download::size). Steam downloads have their manifest instead.
 */
interface DownloadSize {
	// What is transferred
	download: number;
	// What it takes on disk; with `estimated`, at least this much
	disk: number;
	// An archive is unpacked once it arrived, which takes more space
	estimated: boolean;
}

/** What a job does to files besides transferring them. */
type WorkPhase = "unpacking" | "checking" | "patching" | "restoring";

enum DownloadStatus {
	Queued,
	Preparing,
	Downloading,
	Patching,
	Done,
	// Stopped by an error, its own or that of a step before it, until the
	// user retries or cancels it (see DownloadQueue.retry)
	Failed,
}

interface DownloadItem {
	// Unique within the queue, see downloadId()
	id: string;
	instanceId: string;
	installDir: string;
	// What to download; not set on a patch's item
	download?: DownloadConfig;
	// A patch to run instead, once the downloads queued with it finished
	patch?: PatchDetails;
	// The game's files move to this folder instead (see lib/instance/move)
	moveTo?: string;
	// Files Steam has here are copied to `installDir` instead (see
	// lib/instance/steamCopy)
	copyFrom?: string;
	modId?: string;
	// What the player keeps in the folder, see DownloadOptions and
	// PatchStepOptions
	keep?: string[];
	status: DownloadStatus;
	total: {
		size: number;
		files: number;
	};
	progress: {
		size: number;
		files: number;
		// Bytes actually transferred. Unlike `size`, leaves out files that were
		// already on disk, so the speed and time left stay real while verifying.
		fetched: number;
	};
	workingFile: string;
	// The working file is being read through to check it, not downloaded
	checkingFile?: boolean;
	// What it does now besides transferring files, and how far that is in
	// bytes; a total of 0 is not known (see lib/download/work)
	work?: {
		phase: WorkPhase;
		done: number;
		total: number;
		file?: string;
		// Which of a patch's tasks it is, from 1
		step?: { index: number; count: number };
	};
	// The site this download comes from waits for the user in a window of its
	// own, while that window is open: to verify they're human, or to start the
	// download from its page. While downloads wait behind this one, it may be
	// for one of theirs (see lib/download/ahead). `part` is which part of an
	// archive the page is for, when it comes in parts.
	waitingOn?: {
		host: string;
		step: "verify" | "download";
		part?: { index: number; count: number };
	};
	// A torrent's peers, once it is downloading
	peers?: TorrentPeers["data"];
	// The connection failed: it waits to be tried again on its own, the
	// `attempt`-th time, once `at` came (see lib/download/retries)
	retry?: { attempt: number; at: number };
	// What a failed item failed with; not set on the steps held up by it
	error?: LauncherError;
}

/** Whether an item still waits or runs: neither finished nor failed. */
const isPending = (item: DownloadItem) =>
	item.status !== DownloadStatus.Done && item.status !== DownloadStatus.Failed;

interface DownloadEvent {
	event: string;
	data: unknown;
}

interface DownloadStarted extends DownloadEvent {
	event: "downloadStarted";
	data: {
		totalBytes: number;
		totalFiles: number;
	};
}

interface DownloadFileStart extends DownloadEvent {
	event: "fileStarted";
	data: {
		filename: string;
	};
}

interface DownloadFileChecking extends DownloadEvent {
	event: "fileChecking";
	data: {
		filename: string;
	};
}

interface DownloadFileCompleted extends DownloadEvent {
	event: "fileCompleted";
	data: {
		filename: string;
	};
}

interface DownloadFileSkip extends DownloadEvent {
	event: "fileSkipped";
	data: {
		filename: string;
		bytes?: number;
	};
}

interface DownloadChunkCompleted extends DownloadEvent {
	event: "chunkCompleted";
	data: {
		bytes: number;
	};
}

interface DownloadCompleted extends DownloadEvent {
	event: "downloadCompleted";
	data: {
		bytesDownloaded: number;
		filesCompleted: number;
		filesSkipped: number;
		filesRemoved: number;
	};
}

interface DownloadCancelled extends DownloadEvent {
	event: "downloadCancelled";
	// Sent without data
	data: undefined;
}

// An HTTPS download arrived and its archive is being unpacked
interface DownloadUnpacking extends DownloadEvent {
	event: "downloadUnpacking";
	data: undefined;
}

// How far unpacking, checking or patching files is, in bytes; a total of 0
// is not known
interface DownloadWork extends DownloadEvent {
	event: "workProgress";
	data: {
		phase: WorkPhase;
		file: string;
		done: number;
		total: number;
	};
}

// A torrent's peers, sent when they change
interface TorrentPeers extends DownloadEvent {
	event: "torrentPeers";
	data: {
		// Connected now
		connected: number;
		// Of those, the ones that have the whole torrent
		seeders: number;
		// Every address found so far: trackers, DHT and peer exchange
		found: number;
	};
}

interface DownloadFailed extends DownloadEvent {
	event: "downloadFailed";
	data: {
		error: string;
	};
}

type DownloadState =
	| DownloadStarted
	| DownloadFileStart
	| DownloadFileChecking
	| DownloadFileCompleted
	| DownloadFileSkip
	| DownloadChunkCompleted
	| DownloadCompleted
	| DownloadCancelled
	| DownloadUnpacking
	| DownloadWork
	| TorrentPeers
	| DownloadFailed;

export type {
	CopyJob,
	DownloadCancelled,
	DownloadChunkCompleted,
	DownloadCompleted,
	DownloadFailed,
	DownloadFileChecking,
	DownloadFileCompleted,
	DownloadFileSkip,
	DownloadFileStart,
	DownloadItem,
	DownloadOptions,
	DownloadSize,
	DownloadStarted,
	DownloadState,
	DownloadUnpacking,
	DownloadWork,
	InstanceManifest,
	JobInput,
	MoveJob,
	PatchJob,
	PatchStepOptions,
	TorrentPeers,
	WorkPhase,
};
export { DownloadStatus, isPatchStep, isPending };
