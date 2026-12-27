import type { LauncherError } from "#lib/core/errors.js";
import type { Translate } from "#lib/core/i18n.js";
import type { WithAccount } from "#lib/download/auth.js";
import type { DownloadGuide } from "#lib/download/guides.js";
import type { Ended } from "#lib/download/history.js";
import type {
	discardParts,
	processDownload,
	QueueOptions,
} from "#lib/download/index.js";
import type { KeepRunner } from "#lib/instance/keep.js";
import type { runMove } from "#lib/instance/move.js";
import type { runCopy } from "#lib/instance/steamCopy.js";
import type { ModFilesRunner } from "#lib/mods/files.js";
import type { runPatch, ScriptRequest } from "#lib/patches/run.js";
import type { PatchJob } from "#schema/download.js";
import type { LibraryEntry } from "#schema/library.js";
import type { JobRecord } from "#schema/queue.js";

/* What the download queue (lib/download/queue) takes and needs. */

type EnqueueOptions = Pick<QueueOptions, "manifests" | "sizes"> & {
	patches?: PatchJob;
	notify?: boolean;
	// Goes before whatever else still waits, see `enqueue`
	priority?: boolean;
	// A step that fails stays listed for the user to retry, see `enqueue`
	retry?: boolean;
	// Called once, when a step of it begins to change files in the folder. Not
	// called for a download that finds all it brings there already.
	onChange?: () => void;
	// The user waits for it (a launch): neither a pause nor the download
	// hours hold it, and a lost connection fails it at once
	now?: boolean;
	// What to put it together from after a restart, see `savedJobs`; without
	// it, the job ends with the launcher
	record?: JobRecord;
	// The job comes from before a restart: the steps that had finished, and
	// what it had failed with
	restored?: RestoredJob;
};

interface RestoredJob {
	// The steps that had finished
	done: string[];
	// What it had failed with: it waits for a retry
	error?: LauncherError;
	// It waits until the user resumes it
	paused?: boolean;
	// See SavedJob
	kept?: string[];
}

/**
 * Why a queued item doesn't run: the user paused it, it is outside the
 * download hours, a game runs, or there is no network.
 */
type Hold = "paused" | "hours" | "game" | "offline";

/** Where a game goes in the queue, see `moveGroup`. */
type GroupMove = "up" | "down" | "front";

/** What the queue needs from the rest of the launcher. */
interface QueueServices {
	// Some error messages name the game: the library knows which one is
	// installed in a folder. Read when a failure surfaces, long after the
	// download was queued.
	entries: LibraryEntry[];
	updateEntry: (
		appId: string,
		instanceId: string,
		patch: (entry: LibraryEntry) => Partial<LibraryEntry>,
	) => Promise<void>;
	showError: (
		error: LauncherError,
		options: { params: Record<string, unknown> },
	) => Promise<unknown>;
	// The notifications are written in the display language at the time they
	// show, long after the download was queued
	t: Translate;
	// Steam downloads that need an account ask for the sign-in here, once
	// they are started (see processDownload), so the queue never runs one
	// twice while the user is signing in
	withAccount: WithAccount;
	// Scripts a patch runs ask the user first (see components/providers/script). Stopping
	// or declining one stops everything going into that folder.
	runScript: (request: ScriptRequest, stop: () => void) => Promise<boolean>;
	// Explains the first torrent and the first page download before it starts
	// (see components/providers/guide). Declining it stops everything going
	// into that folder.
	showGuide?: (
		guide: DownloadGuide,
		stop: () => void,
		signal?: AbortSignal,
	) => Promise<void>;
	// The folder a tool's games go into, for {gamesDir} in its patches;
	// undefined for an app that is not a tool
	gamesDir?: (appId: string) => Promise<string | undefined>;
	// The games folder of the tool a game opens in, when it can't be moved
	// out of it; undefined for any other game
	toolGamesOf?: (
		appId: string,
		instanceId: string,
	) => Promise<string | undefined>;
	// Everything listed is over. `well`: something finished, nothing failed,
	// and it didn't end with the user cancelling the rest.
	onFinished?: (well: boolean) => void;
	// Nothing goes into a folder any more: what ended there since it was last
	// so, for the history
	onEnded?: (target: Target, ended: Ended[]) => void;
}

/** What runs an item; tests replace them. */
interface QueueRunners {
	download: typeof processDownload;
	patch: typeof runPatch;
	move: typeof runMove;
	copy: typeof runCopy;
	keep: KeepRunner;
	discard: typeof discardParts;
	modFiles?: ModFilesRunner;
}

/** The folder of a queue item, and whose it is. */
interface Target {
	instanceId: string;
	installDir: string;
}

export type {
	EnqueueOptions,
	GroupMove,
	Hold,
	QueueRunners,
	QueueServices,
	RestoredJob,
	Target,
};
