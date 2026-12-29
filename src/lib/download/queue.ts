import { LauncherError, toLauncherError } from "#lib/core/errors.js";
import { isSignInCancelled, needsAccount } from "#lib/download/auth.js";
import type { Ended } from "#lib/download/history.js";
import {
	type AskAhead,
	cancelledError,
	discardParts,
	downloadId,
	downloadKey,
	forgetPicks,
	isCancelled,
	type JobStep,
	listJob,
	PAUSED,
	patchItemId,
	processDownload,
	stepId,
	stepItem,
	stepKey,
	whenAborted,
	whenStopped,
} from "#lib/download/index.js";
import {
	copyItemId,
	moveItemId,
	queueCopy,
	queueMove,
} from "#lib/download/items.js";
import { originOf } from "#lib/download/origin.js";
import { Batches } from "#lib/download/queue/batches.js";
import { Jobs, type Run } from "#lib/download/queue/jobs.js";
import { KeptFiles } from "#lib/download/queue/kept.js";
import savedError from "#lib/download/queue/savedError.js";
import {
	type After,
	copyTask,
	moveTask,
	patchTask,
	type TaskContext,
} from "#lib/download/queue/tasks.js";
import type {
	EnqueueOptions,
	GroupMove,
	Hold,
	QueueRunners,
	QueueServices,
	RestoredJob,
} from "#lib/download/queue/types.js";
import { isTemporary, RETRY_DELAYS } from "#lib/download/retries.js";
import {
	type DownloadHours,
	isOpen,
	untilChange,
} from "#lib/download/schedule.js";
import { keepRunner } from "#lib/instance/keep.js";
import { runMove } from "#lib/instance/move.js";
import { runCopy } from "#lib/instance/steamCopy.js";
import { ModFilesWatch } from "#lib/mods/files.js";
import { runPatch } from "#lib/patches/run.js";
import {
	type CopyJob,
	type DownloadItem,
	type DownloadOptions,
	DownloadStatus,
	isPatchStep,
	isPending,
	type JobInput,
	type MoveJob,
	type PatchJob,
	type PatchStepOptions,
} from "#schema/download.js";
import type { JobRecord, SavedJob } from "#schema/queue.js";
import type { ChecksumValue } from "#schema/registry.js";

/*
 * The download queue, kept out of React: components read it through
 * useSyncExternalStore (see components/providers/download), which also hands
 * it what it needs from the other providers on every render.
 */

// The hours are looked at again at least this often: a timer stands still
// while the computer sleeps
const LOOK_AGAIN_MS = 60_000;

type Waiter = (error?: LauncherError) => void;

// Something else moves, deletes or writes the folder
const FOLDER_BUSY = "errors.download.folder_busy";

/**
 * Whether a running download may be changing the game's files by now. One of
 * single files writes beside them until it is whole, and only then replaces
 * or unpacks; Steam writes in place once it transfers, a torrent at any time.
 */
const writesFiles = ({ status, download }: DownloadItem): boolean =>
	status === DownloadStatus.Patching ||
	download?.source === "torrent" ||
	(download?.source === "steam" && status === DownloadStatus.Downloading);

// A job to put together again after a restart, see `savedJobs`
interface RecordedJob {
	record: JobRecord;
	installDir: string;
	steps: Run[];
	// The steps left out of it, as they had finished before the last restart
	done: string[];
}

// A job whose install patches haven't all run yet, see `touch`
interface Unpatched {
	ids: ReadonlySet<string>;
	at: PatchStepOptions;
	// Set once a step of it changed files: the record of that
	marked?: Promise<void>;
}

// A job whose first change to the files is told, see `onChange`
interface Untouched {
	ids: ReadonlySet<string>;
	tell: () => void;
}

class DownloadQueue {
	private items: DownloadItem[] = [];
	private readonly listeners = new Set<() => void>();
	private services: QueueServices | undefined;
	private readonly runners: QueueRunners;
	// Records which files each mod puts in its folder
	private readonly modFiles: ModFilesWatch;
	private readonly kept: KeptFiles;
	// Which steps wait for which
	private readonly jobs = new Jobs(() => this.items);
	private readonly batches = new Batches(
		() => this.use.t,
		(target) => this.gameName(target),
	);
	// The queue looks at its list again once the current task is done, the
	// way an effect runs after a render
	private scheduled = false;

	private readonly waiters = new Map<string, Waiter[]>();
	// One per running download, so a cancel reaches exactly that run
	private readonly controllers = new Map<string, AbortController>();
	// The runs themselves: a cancelled one is marked done at once, and may
	// still be cleaning up
	private readonly runs = new Map<string, Promise<unknown>>();
	// Folders being moved or deleted: nothing else may go into them
	private readonly held = new Set<string>();
	// The moves listed, by item id
	private readonly moves = new Map<string, MoveJob>();
	// The copies listed, by item id
	private readonly copies = new Map<string, CopyJob>();
	// The queue's own run is going (a job beside it has its own)
	private busy = false;
	// The waiting downloads the user was asked for already, see `askAhead`
	private readonly asked = new Set<string>();
	// What runs beside the queue's own turn, by item id: see `enqueue`
	private readonly beside = new Set<string>();
	// The folders the user paused, or all of them
	private readonly pausedDirs = new Set<string>();
	private pausedAll = false;
	// The runs stopped to go on later: their items are queued again already
	private readonly interrupted = new Set<string>();
	// The downloads an earlier run left parts of, see DownloadOptions
	private readonly resumed = new Map<
		string,
		Parameters<typeof discardParts>[0]
	>();
	// How many times in a row each download lost its connection
	private readonly attempts = new Map<string, number>();
	// The hours downloads may run in, if any; whether it is another time now
	private hours: DownloadHours | undefined;
	private closed = false;
	// A game runs, and downloads wait for its end
	private playing = false;
	// The system says there is no network
	private offline = false;
	// What the user started the downloads in spite of, see `downloadNow`
	private readonly passed = new Set<Hold>();
	// How what was listed since the queue was last empty ended so far
	private ended: { failed: boolean; last: "done" | "cancelled" } | undefined;
	// What is over in each folder something still goes into, see `tellEnded`
	private readonly over = new Map<string, Ended[]>();
	// The running ones a cancel told of already: they settle once they stop
	private readonly stopped = new Set<string>();
	// What each download transferred before it was last stopped
	private readonly brought = new Map<string, number>();
	// Looks at the list again when a countdown ends or the hours change
	private timer: ReturnType<typeof setTimeout> | undefined;
	// Archive parts being removed, by folder
	private readonly discards = new Map<string, Promise<unknown>>();
	private readonly recorded = new Set<RecordedJob>();
	// The jobs whose failed steps wait for a retry, see `park`
	private readonly retryable = new WeakSet<Run[]>();
	private readonly unpatched = new Set<Unpatched>();
	private readonly untouched = new Set<Untouched>();
	constructor(runners: Partial<QueueRunners> = {}) {
		this.runners = {
			download: runners.download ?? processDownload,
			patch: runners.patch ?? runPatch,
			move: runners.move ?? runMove,
			copy: runners.copy ?? runCopy,
			keep: runners.keep ?? keepRunner,
			discard: runners.discard ?? discardParts,
		};
		this.modFiles = new ModFilesWatch(runners.modFiles);
		this.kept = new KeptFiles(this.runners.keep, (target, change) =>
			this.updateKeptPatched(target, change),
		);
	}

	/** Hands the queue the current services; called on every render. */
	setServices = (services: QueueServices) => {
		this.services = services;
	};

	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};

	/** The list as it is now; a new array whenever anything changed. */
	getSnapshot = (): DownloadItem[] => this.items;

	private get use(): QueueServices {
		if (!this.services)
			throw new LauncherError(
				"errors.download.manager_not_found",
				"The download queue has no services yet",
			);
		return this.services;
	}

	private update = (change: (current: DownloadItem[]) => DownloadItem[]) => {
		const next = change(this.items);
		if (next === this.items) return;
		this.items = next;
		for (const listener of this.listeners) listener();
		this.schedule();
	};

	// Tells the page that something besides the items changed (a pause, say),
	// and has the queue look at its list again
	private changed() {
		this.update((current) => [...current]);
	}

	private schedule() {
		if (this.scheduled) return;
		this.scheduled = true;
		queueMicrotask(() => {
			this.scheduled = false;
			this.process();
		});
	}

	private gameName(target: { instanceId: string; installDir: string }) {
		return (
			this.use.entries.find((entry) => entry.installPath === target.installDir)
				?.appName ?? target.instanceId
		);
	}

	// Shows a failure. Never waited for by the queue: the dialog stays until
	// the user closes it, and the other downloads go on meanwhile.
	private reportFailure(
		error: LauncherError,
		failed: { instanceId: string; installDir: string },
	) {
		this.use
			.showError(error, { params: { game: this.gameName(failed) } })
			.catch((err) => console.error("Showing the failure failed:", err));
	}

	// Keeps a failed item listed with its error, and the steps after it, until
	// the user retries or cancels them. Their jobs stay open meanwhile, so
	// whoever queued them goes on as usual once a retry succeeds. False when a
	// job of theirs has to hear about the failure now.
	private park(item: DownloadItem, error: LauncherError): boolean {
		const after = this.jobs.stepsAfter(item.id);
		const jobs = [item.id, ...after].flatMap((id) => this.jobs.jobsWith(id));
		if (!jobs.length || !jobs.every((job) => this.retryable.has(job)))
			return false;
		const held = new Set(after);
		this.update((current) =>
			current.map((i) =>
				i.id === item.id
					? { ...i, status: DownloadStatus.Failed, error }
					: held.has(i.id)
						? { ...i, status: DownloadStatus.Failed }
						: i,
			),
		);
		this.batches.tellFailed(item.installDir);
		this.tellEnded(item.id, error);
		return true;
	}

	// Ends a failed item, or keeps it for a retry
	private endFailed(item: DownloadItem, error: LauncherError) {
		if (!isCancelled(error)) {
			if (this.park(item, error)) return;
			this.reportFailure(error, item);
		}
		this.markDone(new Set([item.id]));
		this.settle(item.id, error);
	}

	// `told`: how it ended was told already, when it failed
	private settle(id: string, error?: LauncherError, told = false) {
		if (!this.stopped.delete(id) && !told) this.tellEnded(id, error);
		this.brought.delete(id);
		const cancelled = !!error && isCancelled(error);
		this.ended = {
			failed: !!this.ended?.failed || (!!error && !cancelled),
			last: error ? "cancelled" : "done",
		};
		this.jobs.end(id, error);
		if (error) this.skipAfter(id, error);
		this.asked.delete(id);
		forgetPicks(id);
		this.interrupted.delete(id);
		this.beside.delete(id);
		this.attempts.delete(id);
		this.kept.first.delete(id);
		const left =
			this.resumed.get(id) ??
			(isTemporary(error) ? this.listed(id) : undefined);
		this.resumed.delete(id);
		if (error && left?.download)
			this.discard({ installDir: left.installDir, download: left.download });
		const pending = this.waiters.get(id);
		this.waiters.delete(id);
		for (const waiter of pending ?? []) waiter(error);
	}

	// Notes how an item ended, and tells of its folder once nothing goes into
	// it any more: right after what ends together did
	private tellEnded(id: string, error?: LauncherError) {
		const item = this.listed(id);
		if (!item) return;
		const { installDir, instanceId } = item;
		const bytes = (this.brought.get(id) ?? 0) + item.progress.fetched;
		const ended = { item, bytes, error, cancelled: isCancelled(error) };
		this.over.set(installDir, [...(this.over.get(installDir) ?? []), ended]);
		queueMicrotask(() => {
			const all = this.over.get(installDir);
			if (!all || this.pendingIn(installDir).length) return;
			this.over.delete(installDir);
			this.services?.onEnded?.({ instanceId, installDir }, all);
		});
	}

	// Removes what an earlier run of a download left for it to go on from
	private discard(left: Parameters<typeof discardParts>[0]) {
		const { installDir } = left;
		const before = this.discards.get(installDir);
		const done = Promise.resolve(before)
			// Its last part is still open for a moment
			.then(() => whenStopped(installDir))
			.then(() => this.runners.discard(left))
			.catch((err) => console.warn("Removing what is left failed:", err))
			.finally(() => {
				if (this.discards.get(installDir) === done)
					this.discards.delete(installDir);
			});
		this.discards.set(installDir, done);
	}

	private markDone(ids: Set<string>) {
		this.update((current) =>
			current.map((item) =>
				ids.has(item.id) ? { ...item, status: DownloadStatus.Done } : item,
			),
		);
	}

	// Records the checksum a download was checked against in the
	// instance's entry, the one installed in that folder. That is what later
	// tells a new version in the registry apart from the installed one.
	private async recordChecksum(
		options: DownloadOptions,
		checksum: ChecksumValue,
	) {
		const entry = this.use.entries.find(
			(e) =>
				e.installPath === options.installDir &&
				e.instanceId === options.instanceId,
		);
		if (!entry) return;
		const key = downloadKey(options.download);
		await this.use
			.updateEntry(entry.appId, entry.instanceId, (current) => ({
				checksums: { ...(current.checksums ?? {}), [key]: checksum },
			}))
			.catch((err) => console.warn("Recording the checksum failed:", err));
	}

	// The user closed the sign-in: the downloads still waiting for an account
	// would only ask again, so they stop as well, as if cancelled
	private dropAccountDownloads(error: LauncherError) {
		const waiting = this.items.filter(
			(item) =>
				item.status === DownloadStatus.Queued &&
				!!item.download &&
				needsAccount(item.download) &&
				// What is paused doesn't ask yet
				!this.holdOf(item),
		);
		if (!waiting.length) return;
		for (const item of waiting) this.settle(item.id, error);
		this.markDone(new Set(waiting.map((item) => item.id)));
	}

	// Ends a queue item that failed or was cancelled
	private fail(item: DownloadItem, err: unknown) {
		const error = toLauncherError(err, "errors.download.failed");
		if (!isCancelled(error)) {
			// The user only sees the translated text; keep the real cause
			console.error("Download failed:", error.key, error.message, err);
		}
		this.endFailed(item, error);
		if (isSignInCancelled(error)) this.dropAccountDownloads(error);
	}

	// Goes through what still waits to go into `installDir`, before the
	// download that starts now transfers anything: what those need from the
	// user is asked at once, not hours later. Each is asked for once; the
	// list is read again after each, as mods are queued on their own. One the
	// user closes the window of ends there, as when it is asked on its turn.
	private async askAhead(
		installDir: string,
		signal: AbortSignal,
		prepare: Parameters<AskAhead>[0],
	) {
		while (!signal.aborted) {
			const next = this.items.find(
				(item) =>
					item.installDir === installDir &&
					item.status === DownloadStatus.Queued &&
					!!item.download &&
					!this.asked.has(item.id),
			);
			if (!next?.download) return;
			this.asked.add(next.id);
			try {
				// A cancel doesn't wait for files being checked
				await Promise.race([
					prepare({
						instanceId: next.instanceId,
						installDir,
						download: next.download,
						modId: next.modId,
					}),
					whenAborted(signal),
				]);
			} catch (err) {
				// Everything going into the folder was cancelled
				if (signal.aborted) return;
				this.fail(next, err);
			}
		}
	}

	// Runs a download under its own controller, which `cancel` can abort.
	// `ahead`: the user is asked for the ones waiting behind it too.
	private run(options: DownloadOptions, ahead = false) {
		return this.watched(downloadId(options), this.runDownload(options, ahead));
	}

	// Keeps a run listed until it is over, see `runs`
	private watched(id: string, run: Promise<void>) {
		this.runs.set(id, run);
		return run.finally(() => {
			if (this.runs.get(id) === run) this.runs.delete(id);
		});
	}

	private async runDownload(options: DownloadOptions, ahead: boolean) {
		const id = downloadId(options);
		const controller = new AbortController();
		this.controllers.set(id, controller);
		try {
			await this.discards.get(options.installDir);
			// One that was just paused or cancelled may still be writing
			await whenStopped(options.installDir, id);
			if (controller.signal.aborted) throw cancelledError();
			const checksum = await this.kept.run(options, (options) =>
				this.modFiles.watch(
					this.modFolder(options),
					{
						type: "download",
						modId: options.modId,
						key: downloadKey(options.download),
					},
					options.keep ?? [],
					() =>
						this.runners.download(
							options,
							// What a stopped one still says is no news
							(change) => {
								if (controller.signal.aborted) return;
								this.update(change);
								const now = this.listed(id);
								if (now && writesFiles(now)) {
									this.touch(id);
									this.tellChange(id);
								}
							},
							(needed, attempt) => this.use.withAccount(needed, attempt),
							controller.signal,
							ahead
								? (prepare) =>
										this.askAhead(
											options.installDir,
											controller.signal,
											prepare,
										)
								: undefined,
							async (guide, signal) =>
								this.use.showGuide?.(
									guide,
									() => this.cancel(options.installDir),
									signal,
								),
						),
				),
			);
			// What an earlier run left is put in place without fetching any
			if (this.resumed.has(id) || this.listed(id)?.progress.fetched)
				this.tellChange(id);
			await this.touch(id);
			if (checksum !== undefined) await this.recordChecksum(options, checksum);
		} finally {
			if (this.controllers.get(id) === controller) this.controllers.delete(id);
		}
	}

	// Whose folder it is; none for one the library doesn't know
	private modFolder(target: { instanceId: string; installDir: string }) {
		const entry = this.entryAt(target);
		return (
			entry && {
				appId: entry.appId,
				instanceId: entry.instanceId,
				dir: target.installDir,
			}
		);
	}

	private entryAt(target: { instanceId: string; installDir: string }) {
		return this.use.entries.find(
			(e) =>
				e.installPath === target.installDir &&
				e.instanceId === target.instanceId,
		);
	}

	private updateKeptPatched(
		target: { instanceId: string; installDir: string },
		change: (patched: string[]) => string[],
	) {
		const entry = this.entryAt(target);
		if (!entry) return Promise.resolve();
		return this.use
			.updateEntry(entry.appId, entry.instanceId, (current) => {
				const patched = change(current.keptPatched ?? []);
				return { keptPatched: patched.length ? patched : undefined };
			})
			.catch((err) => console.warn("Recording the kept files failed:", err));
	}

	/**
	 * Brings back the kept files a download put aside and could not bring
	 * back itself, such as when the launcher closed during it. Left to the
	 * download while one goes into the folder; one that only waits puts them
	 * aside again on its turn.
	 */
	restoreKept = async (installDir: string): Promise<number> => {
		if (
			this.kept.isAside(installDir) ||
			this.pendingIn(installDir).some(
				(item) =>
					item.status !== DownloadStatus.Queued ||
					this.controllers.has(item.id),
			)
		)
			return 0;
		return this.kept.restore(installDir);
	};

	// Settles once the queue item `id` finished, or rejects with its error
	private waitFor(id: string) {
		return new Promise<void>((resolve, reject) => {
			const pending = this.waiters.get(id) ?? [];
			pending.push((error) => (error ? reject(error) : resolve()));
			this.waiters.set(id, pending);
		});
	}

	private setPatchesPending(
		job: Pick<PatchJob, "appId" | "instanceId" | "installDir">,
		pending: boolean,
	) {
		return this.use
			.updateEntry(job.appId, job.instanceId, (current) =>
				current.installPath === job.installDir
					? { patchesPending: pending || undefined }
					: {},
			)
			.catch((err) => console.warn("Recording the patches failed:", err));
	}

	// The step `id` changes the instance's files: until the install patches of
	// its jobs ran, the next launch runs them again. Not before that, as a
	// download that brought nothing leaves a game that can be played.
	private async touch(id: string) {
		await Promise.all(
			[...this.unpatched]
				.filter((job) => job.ids.has(id))
				.map((job) => {
					job.marked ??= this.setPatchesPending(job.at, true);
					return job.marked;
				}),
		);
	}

	private tellChange(id: string) {
		for (const job of this.untouched)
			if (job.ids.has(id)) {
				this.untouched.delete(job);
				job.tell();
			}
	}

	// A step that failed or was cancelled ends the steps after it in its
	// jobs that still wait, with its error, unreported
	private skipAfter(id: string, error: LauncherError) {
		const doomed = this.jobs.stepsAfter(id);
		if (!doomed.length) return;
		this.markDone(new Set(doomed));
		for (const skipped of doomed) this.settle(skipped, error);
	}

	// Runs one item: a move, a patch or a download, settling it
	private async runStep(item: DownloadItem) {
		const { patch } = item;
		if (patch) {
			this.touch(item.id);
			this.tellChange(item.id);
			return this.runTask(
				item,
				DownloadStatus.Patching,
				"errors.patch.failed",
				(ctx) => patchTask(ctx, item, patch),
			);
		}
		const move = this.moves.get(item.id);
		if (move)
			return this.runTask(
				item,
				DownloadStatus.Preparing,
				"errors.move.failed",
				(ctx) => moveTask(ctx, item, move),
			);
		const copy = this.copies.get(item.id);
		if (copy)
			return this.runTask(
				item,
				DownloadStatus.Preparing,
				"errors.copy_steam_game.failed",
				(ctx) => copyTask(ctx, item, copy),
			);
		if (!item.download) {
			// Nothing to run: never hold up the queue
			this.markDone(new Set([item.id]));
			this.settle(item.id);
			return;
		}
		try {
			await this.run(
				{
					instanceId: item.instanceId,
					installDir: item.installDir,
					download: item.download,
					modId: item.modId,
					...(item.keep && { keep: item.keep }),
					...(this.resumed.has(item.id) && { resumed: true }),
				},
				true,
			);
			// It was done just before a pause could stop it
			if (this.interrupted.has(item.id)) this.markDone(new Set([item.id]));
			this.settle(item.id);
		} catch (err) {
			// Stopped to go on later: queued again already
			if (this.interrupted.delete(item.id)) return;
			if (this.tryLater(item, err)) return;
			// Damaged, say: a retry brings all of it again
			if (!isTemporary(err) && !isCancelled(err)) this.resumed.delete(item.id);
			this.fail(item, err);
		}
	}

	// Queues a download that lost its connection again, to run after a while.
	// False when it has to count as failed: another error, one try too many,
	// or somebody waiting for it.
	private tryLater(item: DownloadItem, err: unknown): boolean {
		const { id, installDir, download } = item;
		const now = this.items.find((listed) => listed.id === id);
		if (!isTemporary(err) || !download || !now || !isPending(now)) return false;
		if (this.jobs.isUrgent(id)) return false;
		// Goes on once the network is back: no try is spent on it meanwhile
		if (this.offline && !this.passed.has("offline")) {
			this.attempts.delete(id);
			this.resumed.set(id, { installDir, download });
			this.requeue(id);
			return true;
		}
		// Steam and torrent downloads go on where they were: one that got
		// further since the last try starts counting again
		const further =
			(download.source === "steam" || download.source === "torrent") &&
			now.progress.fetched > 0;
		const attempt = (further ? 0 : (this.attempts.get(id) ?? 0)) + 1;
		if (attempt > RETRY_DELAYS.length) {
			this.attempts.delete(id);
			return false;
		}
		console.warn("The download lost its connection:", err);
		this.attempts.set(id, attempt);
		this.resumed.set(id, { installDir, download });
		this.requeue(id, {
			attempt,
			at: Date.now() + RETRY_DELAYS[attempt - 1],
		});
		return true;
	}

	// Lists a download that stopped as waiting again, as far as it was
	private requeue(id: string, retry?: DownloadItem["retry"]) {
		this.brought.set(
			id,
			(this.brought.get(id) ?? 0) + (this.listed(id)?.progress.fetched ?? 0),
		);
		this.update((current) =>
			current.map((item) =>
				item.id === id
					? {
							...item,
							status: DownloadStatus.Queued,
							waitingOn: undefined,
							checkingFile: undefined,
							work: undefined,
							peers: undefined,
							workingFile: "",
							progress: { ...item.progress, fetched: 0 },
							retry,
						}
					: item,
			),
		);
	}

	/* Pausing, hours and order */

	private listed(id: string) {
		return this.items.find((item) => item.id === id);
	}

	/**
	 * What keeps an item from running, besides the ones before it: the user
	 * paused it, it is outside the download hours, a game runs, or there is no
	 * network. A patch on its own (a mod's setting, say) runs although the
	 * whole queue is paused.
	 */
	holdOf = (item: DownloadItem): Hold | undefined => {
		const { installDir } = item;
		if (!isPending(item) || this.jobs.isUrgent(item.id)) return undefined;
		if (this.pausedDirs.has(installDir)) return "paused";
		if (
			this.pausedAll &&
			this.pendingIn(installDir).some(
				(i) => i.download || i.moveTo || i.copyFrom,
			)
		)
			return "paused";
		return item.download && this.outsideHold(item);
	};

	// What keeps downloads waiting that the user didn't pause
	private outsideHold(item: DownloadItem): Hold | undefined {
		if (this.closed && !this.passed.has("hours")) return "hours";
		if (this.playing && !this.passed.has("game")) return "game";
		// One that runs may still get through; it waits once it fails
		const runs =
			item.status !== DownloadStatus.Queued || this.controllers.has(item.id);
		if (this.offline && !this.passed.has("offline") && !runs) return "offline";
		return undefined;
	}

	/** Whether the user paused what goes into a folder. */
	isPaused = (installDir: string): boolean =>
		this.pausedDirs.has(installDir) ||
		this.pendingIn(installDir).some((item) => this.holdOf(item) === "paused");

	// A running download that can stop where it is. Patches and moves can't,
	// nor can an archive being unpacked: those run to their end.
	private canStop(item: DownloadItem) {
		return (
			!!item.download &&
			isPending(item) &&
			item.status !== DownloadStatus.Patching &&
			this.controllers.get(item.id)?.signal.aborted === false
		);
	}

	// Stops a running download, to go on from what it brought
	private interrupt(item: DownloadItem) {
		this.interrupted.add(item.id);
		const { installDir, download } = item;
		if (download) this.resumed.set(item.id, { installDir, download });
		this.controllers.get(item.id)?.abort(PAUSED);
		// What it asked for the ones behind it is asked again, unless done
		for (const next of this.items)
			if (next.installDir === item.installDir) this.asked.delete(next.id);
		this.requeue(item.id);
	}

	private stopHeld() {
		for (const item of this.items)
			if (this.canStop(item) && this.holdOf(item)) this.interrupt(item);
	}

	// Whether an item could start now, if the queue were idle
	private isReady(item: DownloadItem) {
		return (
			item.status === DownloadStatus.Queued &&
			!this.controllers.has(item.id) &&
			!this.jobs.waiting(item.id) &&
			!this.holdOf(item) &&
			!(item.retry && item.retry.at > Date.now())
		);
	}

	// Makes room for what is listed before the running download now
	private preempt() {
		for (const item of this.items) {
			if (this.beside.has(item.id)) continue;
			if (this.isReady(item)) {
				const running = this.items.find(
					(i) => !this.beside.has(i.id) && this.canStop(i),
				);
				if (running) this.interrupt(running);
				return;
			}
			if (this.canStop(item)) return;
		}
	}

	/**
	 * Pauses what goes into a folder. The running download stops, keeping what
	 * it brought; a patch, a move or an archive being unpacked ends first.
	 */
	pause = (installDir: string) => {
		if (!this.pendingIn(installDir).length) return;
		this.pausedDirs.add(installDir);
		this.stopHeld();
		this.changed();
	};

	/** Pauses the whole queue, and what is added to it. */
	pauseAll = () => {
		this.pausedAll = true;
		this.stopHeld();
		this.changed();
	};

	private clearCountdowns(which: (item: DownloadItem) => boolean) {
		for (const item of this.items)
			if (which(item)) this.attempts.delete(item.id);
		this.update((current) =>
			current.map((item) =>
				item.retry && which(item) ? { ...item, retry: undefined } : item,
			),
		);
	}

	/** Goes on with a folder, before what is listed behind it. */
	resume = (installDir: string) => {
		if (this.pausedAll) {
			// Only this one goes on: each of the others is paused by itself
			this.pausedAll = false;
			for (const item of this.items)
				if (isPending(item)) this.pausedDirs.add(item.installDir);
		}
		this.pausedDirs.delete(installDir);
		this.clearCountdowns((item) => item.installDir === installDir);
		this.preempt();
		this.changed();
	};

	resumeAll = () => {
		this.pausedAll = false;
		this.pausedDirs.clear();
		this.clearCountdowns(() => true);
		this.changed();
	};

	/** The hours downloads may run in; undefined for any time. */
	setHours = (hours: DownloadHours | undefined) => {
		this.hours = hours;
		this.passed.delete("hours");
		this.changed();
	};

	/** The hours that hold the queue back now, if any. */
	waitsForHours = (): DownloadHours | undefined =>
		this.items.some((item) => this.holdOf(item) === "hours")
			? this.hours
			: undefined;

	/** Whether downloads wait because a game runs. */
	setPlaying = (playing: boolean) => {
		if (playing === this.playing) return;
		this.playing = playing;
		this.passed.delete("game");
		this.changed();
	};

	/** Whether there is a network, as the system says. */
	setOnline = (online: boolean) => {
		if (online !== this.offline) return;
		this.offline = !online;
		this.passed.delete("offline");
		// What was counting down waits for the network instead, and starts at
		// once when it is back
		this.clearCountdowns(() => true);
		this.changed();
	};

	/** What holds the queue back now besides the user, if anything. */
	heldBy = (): Exclude<Hold, "paused"> | undefined => {
		for (const item of this.items) {
			const hold = this.holdOf(item);
			if (hold && hold !== "paused") return hold;
		}
		return undefined;
	};

	/**
	 * Runs what is queued in spite of what holds it back now, until it is done
	 * or that is over: outside the download hours, during a game, or without a
	 * network the system knows of.
	 */
	downloadNow = () => {
		if (this.closed) this.passed.add("hours");
		if (this.playing) this.passed.add("game");
		if (this.offline) this.passed.add("offline");
		this.changed();
	};

	/** The folders with something listed, in the order they run. */
	groups = (): string[] => [
		...new Set(
			this.items
				.filter((item) => item.status !== DownloadStatus.Done)
				.map((item) => item.installDir),
		),
	];

	/**
	 * Moves what goes into a folder before or behind the others. The steps of
	 * each folder stay in their order. Moved before the running download, it
	 * starts and that one goes on after it.
	 */
	moveGroup = (installDir: string, where: GroupMove) => {
		const order = this.groups();
		const at = order.indexOf(installDir);
		if (at === -1) return;
		const to =
			where === "front"
				? 0
				: Math.min(
						order.length - 1,
						Math.max(0, at + (where === "up" ? -1 : 1)),
					);
		if (to === at) return;
		order.splice(to, 0, ...order.splice(at, 1));
		this.update((current) => [
			// Finished ones of folders with nothing left
			...current.filter((item) => !order.includes(item.installDir)),
			...order.flatMap((dir) =>
				current.filter((item) => item.installDir === dir),
			),
		]);
		this.preempt();
	};

	/* Across restarts */

	/** What to put the queue together from after a restart, in its order. */
	savedJobs = (): SavedJob[] => {
		const order = this.groups();
		return [...this.recorded]
			.filter((job) => order.includes(job.installDir))
			.sort((a, b) => order.indexOf(a.installDir) - order.indexOf(b.installDir))
			.map(({ record, installDir, steps, done }) => {
				const left = steps.findIndex(
					(step) => this.jobs.resultOf(step) !== null,
				);
				const error = steps
					.map((step) => this.listed(step.id))
					.find(
						(item) => item?.status === DownloadStatus.Failed && item.error,
					)?.error;
				// The one it stands at
				const next = left === -1 ? undefined : steps[left].id;
				const kept =
					next && this.listed(next)?.download?.source === "torrent"
						? this.kept.first.get(next)
						: undefined;
				return {
					...record,
					installDir,
					done: [
						...done,
						...steps
							.slice(0, left === -1 ? steps.length : left)
							.map((step) => stepKey(installDir, step.id)),
					],
					paused: this.pausedAll || this.pausedDirs.has(installDir),
					...(kept && { kept }),
					...(error && { error: savedError(error) }),
				};
			});
	};

	private async enqueueAll(inputs: JobInput[], options?: EnqueueOptions) {
		const job = options?.patches;
		// The steps in order, then the patches of `patches`
		let all: JobInput[] = [...inputs];
		if (job) {
			const { patches, ...at } = job;
			all.push(...patches.map((patch) => ({ ...at, patch })));
		}
		const held = all.find((target) => this.held.has(target.installDir));
		if (held) {
			const error = new LauncherError(
				FOLDER_BUSY,
				"The folder is being moved or deleted",
			);
			this.reportFailure(error, held);
			throw error;
		}
		const target = all[0];
		if (!target) return;
		const { installDir } = target;
		const toStep = (input: JobInput): JobStep =>
			isPatchStep(input)
				? { patch: input.patch, keep: input.keep }
				: { download: input };
		// What had finished before the launcher closed
		const finished = options?.restored?.done ?? [];
		let skipped = 0;
		while (
			skipped < finished.length &&
			skipped < all.length &&
			stepKey(installDir, stepId(installDir, toStep(all[skipped]))) ===
				finished[skipped]
		)
			skipped++;
		all = all.slice(skipped);
		if (!all.length) return;
		const steps = all.map(toStep);
		const ids = [...new Set(steps.map((step) => stepId(installDir, step)))];
		// Asked for again: what failed there runs again with it
		if (
			this.items.some(
				(item) =>
					item.status === DownloadStatus.Failed && ids.includes(item.id),
			)
		)
			this.retry(installDir);
		// So does what is paused, once the user asks for the same again
		if (
			!options?.restored &&
			!options?.now &&
			this.isPaused(installDir) &&
			this.pendingIn(installDir).some((item) => ids.includes(item.id))
		)
			this.resume(installDir);

		// Once files changed, the next launch runs these again until all ran
		const installs = all.filter(
			(input): input is PatchStepOptions =>
				isPatchStep(input) && input.patch.when === "install",
		);
		const installIds = installs.map((input) =>
			patchItemId(installDir, input.patch),
		);
		// One file each, and patches: quick enough to run beside the queue,
		// when nothing else goes into the folder first
		const quick = steps.every(
			(step) =>
				!!step.patch ||
				step.download.download.source === "https" ||
				step.download.download.source === "release" ||
				step.download.download.source === "actions" ||
				step.download.download.source === "request",
		);
		const beside =
			!!options?.priority &&
			quick &&
			!this.items.some(
				(item) =>
					item.installDir === installDir &&
					isPending(item) &&
					// What is paused goes nowhere meanwhile
					(!options.now ||
						!this.holdOf(item) ||
						this.controllers.has(item.id) ||
						ids.includes(item.id)),
			);
		const runs = this.jobs.add(ids);
		if (options?.retry) this.retryable.add(runs);
		const done = Promise.all(ids.map((id) => this.waitFor(id))).then(
			() => undefined,
		);
		const pendingFor = installs[0];
		if (pendingFor) {
			const job: Unpatched = { ids: new Set(ids), at: pendingFor };
			this.unpatched.add(job);
			// Not awaited: what the caller queues next must land behind this
			Promise.all(installIds.map((id) => this.waitFor(id)))
				.then(() => job.marked)
				.then(() => this.setPatchesPending(pendingFor, false))
				.catch(() => {})
				.finally(() => this.unpatched.delete(job));
		}
		const untouched = options?.onChange && {
			ids: new Set(ids),
			tell: options.onChange,
		};
		if (untouched) this.untouched.add(untouched);
		if (options?.now) this.jobs.urgent.add(ids);
		const recorded = options?.record && {
			record: options.record,
			installDir,
			steps: runs,
			done: finished.slice(0, skipped),
		};
		if (recorded) this.recorded.add(recorded);
		if (beside) for (const id of ids) this.beside.add(id);
		const restored = options?.restored;
		if (restored?.paused) this.pausedDirs.add(installDir);
		// Only while the job still stands where it did
		if (restored?.kept && skipped === finished.length)
			this.kept.first.set(ids[0], restored.kept);
		// An archive's parts may be there from before
		if (restored)
			for (const step of steps)
				if ("download" in step && step.download)
					this.resumed.set(stepId(installDir, step), step.download);
		const items = steps.map((step) => stepItem(target, step, options));
		this.update((current) =>
			listJob(current, installDir, items, !!options?.priority),
		);
		const failure = options?.restored?.error;
		if (failure) {
			const at = this.items.findIndex((item) => ids.includes(item.id));
			this.update((current) =>
				current.map((item, index) =>
					ids.includes(item.id) && item.status === DownloadStatus.Queued
						? {
								...item,
								status: DownloadStatus.Failed,
								...(index === at && { error: failure }),
							}
						: item,
				),
			);
		}
		try {
			await done;
		} finally {
			if (recorded) this.recorded.delete(recorded);
			if (untouched) this.untouched.delete(untouched);
			this.jobs.urgent.delete(ids);
			// Said to those who look at `savedJobs`
			this.changed();
		}
	}

	/**
	 * Adds a job to the queue: its steps, downloads and patches, in the order
	 * given, then the patches of `patches`. Each step runs once the ones
	 * before it succeeded (see lib/patches/run). Resolves once all of them
	 * finished and rejects when one fails or is cancelled, which ends the
	 * steps after it; a failure is already reported to the user by then,
	 * once, so callers only need to stop what they were doing. `isCancelled`
	 * tells the two apart.
	 *
	 * The queue runs one step at a time, the first one listed whose earlier
	 * steps ended, behind whatever already goes into the same folder. With
	 * `priority` the job goes before whatever else still waits, and one of
	 * only HTTPS and release downloads and patches starts at once, beside the
	 * queue, when nothing else goes into its folder. What is paused, or
	 * outside the download hours, waits meanwhile (see `holdOf`), and a
	 * download that loses its connection is tried again by itself a few times
	 * before it fails (see lib/download/retries).
	 *
	 * With `retry`, a step that fails stays listed instead, with its error, and
	 * the steps after it wait: the promise settles once the user retried or
	 * cancelled it. A step shared with a job without it fails at once.
	 *
	 * A step listed already and not finished is shared rather than run twice:
	 * the job waits for it too.
	 *
	 * With `notify` (an install, update or verify), a system notification
	 * names the game once everything going into its folder finished: these
	 * downloads and patches, and whatever else is queued for that folder
	 * meanwhile, such as the mods installed along with it. A failure gets a
	 * notification of its own; a cancel gets none.
	 */
	enqueue = (steps: JobInput[], options?: EnqueueOptions): Promise<void> => {
		const done = this.enqueueAll(steps, options);
		// Nothing queued finishes nothing worth a notification
		const target = steps[0] ?? options?.patches;
		if (target && (steps.length || options?.patches?.patches.length))
			this.batches.track(target, !!options?.notify, done);
		// Its failure was told before the launcher closed
		if (target && options?.restored?.error)
			this.batches.setTold(target.installDir, true);
		return done;
	};

	// Runs an item that is no download under its own controller, which
	// `cancel` can abort. `status` keeps the queue from picking it up again.
	private runTask(
		item: DownloadItem,
		status: DownloadStatus,
		failed: string,
		task: (ctx: TaskContext) => Promise<After>,
	) {
		return this.watched(item.id, this.runTaskJob(item, status, failed, task));
	}

	private async runTaskJob(
		item: DownloadItem,
		status: DownloadStatus,
		failed: string,
		task: (ctx: TaskContext) => Promise<After>,
	) {
		const controller = new AbortController();
		const { signal } = controller;
		this.controllers.set(item.id, controller);
		const patchItem: TaskContext["patchItem"] = (change) => {
			if (signal.aborted) return;
			this.update((current) =>
				current.map((i) => (i.id === item.id ? { ...i, ...change(i) } : i)),
			);
		};
		patchItem(() => ({ status, work: undefined }));
		try {
			const after = await task({
				services: () => this.use,
				runners: this.runners,
				modFiles: this.modFiles,
				signal,
				patchItem,
				entryAt: (target) => this.entryAt(target),
				modFolder: (target) => this.modFolder(target),
				gameName: (target) => this.gameName(target),
				updateKeptPatched: (target, change) =>
					this.updateKeptPatched(target, change),
				reportFailure: (error, target) => this.reportFailure(error, target),
				cancel: this.cancel,
			});
			this.markDone(new Set([item.id]));
			this.settle(item.id);
			after?.();
		} catch (err) {
			const error = toLauncherError(err, failed);
			if (!isCancelled(error)) {
				// The user only sees the translated text; keep the real cause
				console.error("A task failed:", error.key, error.message, err);
			}
			this.endFailed(item, error);
		} finally {
			if (this.controllers.get(item.id) === controller)
				this.controllers.delete(item.id);
		}
	}

	// What goes into a folder, or moves it, and is not over yet
	private pendingIn(installDir: string) {
		return this.items.filter(
			(item) => item.installDir === installDir && isPending(item),
		);
	}

	private failedIn(installDir: string) {
		return this.items.filter(
			(item) =>
				item.installDir === installDir && item.status === DownloadStatus.Failed,
		);
	}

	/**
	 * Runs what failed in a folder again, and the steps that waited for it.
	 * One counting down to its next try runs now.
	 */
	retry = (installDir: string) => {
		if (this.isPaused(installDir)) this.resume(installDir);
		else this.clearCountdowns((item) => item.installDir === installDir);
		const failed = new Set(this.failedIn(installDir).map((item) => item.id));
		if (!failed.size) return;
		for (const id of failed) {
			this.asked.delete(id);
			this.attempts.delete(id);
			forgetPicks(id);
		}
		this.batches.setTold(installDir, false);
		this.update((current) =>
			current.map((item) =>
				failed.has(item.id)
					? {
							...item,
							status: DownloadStatus.Queued,
							error: undefined,
							waitingOn: undefined,
							progress: { size: 0, files: 0, fetched: 0 },
						}
					: item,
			),
		);
	};

	/** Whether a folder is being moved or deleted: nothing may use it then. */
	isHeld = (installDir: string) => this.held.has(installDir);

	/**
	 * Stops everything going into a folder: the running download and the ones
	 * still waiting. Files already written stay; verifying picks up from them.
	 * What failed there ends with its error, for good.
	 */
	cancel = (installDir: string) => {
		this.pausedDirs.delete(installDir);
		const failed = this.failedIn(installDir);
		if (failed.length) {
			this.markDone(new Set(failed.map((item) => item.id)));
			const cause = failed.find((item) => item.error)?.error;
			for (const item of failed)
				this.settle(item.id, item.error ?? cause ?? cancelledError(), true);
		}
		const targets = this.pendingIn(installDir);
		if (!targets.length) return;
		for (const item of targets) {
			const controller = this.controllers.get(item.id);
			// Not to go on later any more, if it was just paused
			this.interrupted.delete(item.id);
			// What it brought so far goes, see `settle`
			if (controller && item.download)
				this.resumed.set(item.id, { installDir, download: item.download });
			// A running one settles its waiters when it stops
			if (controller) {
				this.tellEnded(item.id, cancelledError());
				this.stopped.add(item.id);
				controller.abort();
			} else this.settle(item.id, cancelledError());
		}
		this.markDone(new Set(targets.map((item) => item.id)));
	};

	/**
	 * Cancels like `cancel`, then runs `remove`, which deletes the files, once
	 * nothing writes into the folder any more. Until then nothing new can be
	 * queued for it.
	 */
	cancelAndRemove = async (
		installDir: string,
		remove: () => Promise<void>,
	): Promise<void> => {
		if (this.held.has(installDir)) return;
		this.held.add(installDir);
		try {
			const runs = this.pendingIn(installDir).flatMap(
				(item) => this.runs.get(item.id) ?? [],
			);
			this.cancel(installDir);
			await Promise.allSettled(runs);
			await whenStopped(installDir);
			await this.discards.get(installDir);
			await remove();
		} finally {
			this.held.delete(installDir);
		}
	};

	/**
	 * Moves a game's files to another folder, as a queue item of its own.
	 * Resolves once the library names the new folder; a failure was reported
	 * by then, like with `enqueue`. Nothing else can be queued for the folder
	 * meanwhile, and one that something goes into already is refused.
	 */
	move = async (job: MoveJob): Promise<void> => {
		if (this.held.has(job.from) || this.pendingIn(job.from).length) {
			const error = new LauncherError(
				FOLDER_BUSY,
				"Something else is using the folder",
			);
			this.reportFailure(error, { ...job, installDir: job.from });
			throw error;
		}
		// The folder it would be retried in goes away
		this.cancel(job.from);
		const id = moveItemId(job.from);
		this.held.add(job.from);
		this.moves.set(id, job);
		const done = this.waitFor(id);
		queueMove(job, this.update);
		try {
			await done;
		} finally {
			this.held.delete(job.from);
			this.moves.delete(id);
		}
	};

	// Starts an item, in the queue's own turn or beside it
	private start(item: DownloadItem) {
		const beside = this.beside.has(item.id);
		if (!beside) this.busy = true;
		if (item.retry)
			this.update((current) =>
				current.map((i) => (i.id === item.id ? { ...i, retry: undefined } : i)),
			);
		this.runStep(item).finally(() => {
			if (!beside) this.busy = false;
			this.schedule();
		});
	}

	// Looks at the hours again, and sets the timer for the next look: when a
	// countdown ends, or the hours do
	private look() {
		const now = Date.now();
		const closed = !!this.hours && !isOpen(this.hours, new Date(now));
		if (closed !== this.closed) {
			this.closed = closed;
			// "Download now" lasts until they open, not through the next time
			if (!closed) this.passed.delete("hours");
			this.changed();
		}
		this.stopHeld();
		clearTimeout(this.timer);
		const waits = this.items.flatMap((item) =>
			item.retry && item.retry.at > now ? [item.retry.at - now] : [],
		);
		const change = this.hours && untilChange(this.hours, new Date(now));
		if (change !== undefined && this.items.some(isPending))
			waits.push(Math.min(change, LOOK_AGAIN_MS));
		if (waits.length)
			this.timer = setTimeout(() => this.schedule(), Math.min(...waits) + 1);
	}

	/**
	 * Copies a game Steam has installed to an instance folder, as a queue item
	 * of its own. Resolves once the files are there; a failure was reported by
	 * then, and nothing of the copy stays. The folder is held as for a move.
	 */
	copy = async (job: CopyJob): Promise<void> => {
		if (this.held.has(job.to) || this.pendingIn(job.to).length) {
			const error = new LauncherError(
				FOLDER_BUSY,
				"Something else is using the folder",
			);
			this.reportFailure(error, { ...job, installDir: job.to });
			throw error;
		}
		// What failed there before is done anew
		this.cancel(job.to);
		const id = copyItemId(job.to);
		this.held.add(job.to);
		this.copies.set(id, job);
		const done = this.waitFor(id);
		queueCopy(job, this.update);
		try {
			await done;
		} finally {
			this.held.delete(job.to);
			this.copies.delete(id);
		}
	};

	// Starts the first item listed that waits for nothing, once the queue's
	// own run before it is over, and those that run beside it; ends one whose
	// earlier steps failed. A download counting down to its next try holds back
	// the others from the same place, which would most likely fail the same
	// way, and those into its folder. Looks again after every change to the
	// list.
	private process() {
		const list = this.items;
		if (!list.length) this.tellFinished();
		if (list.length && list.every((x) => x.status === DownloadStatus.Done)) {
			this.pausedAll = false;
			this.pausedDirs.clear();
			this.passed.clear();
			this.update(() => []);
			// Nothing waits for any step any more
			this.jobs.clear();
			return;
		}
		// A pause ends with what it paused, not with the whole queue
		for (const dir of this.pausedDirs)
			if (
				!list.some(
					(item) =>
						item.installDir === dir && item.status !== DownloadStatus.Done,
				)
			)
				this.pausedDirs.delete(dir);
		this.look();
		const counting = new Set<string>();
		for (const { id } of list) {
			const item = this.listed(id);
			if (item?.status !== DownloadStatus.Queued) continue;
			// Its last run is still ending
			if (this.controllers.has(id)) continue;
			const blocked = this.jobs.blockedBy(id);
			if (blocked) {
				this.markDone(new Set([id]));
				this.settle(id, blocked);
				return;
			}
			if (this.jobs.waiting(id) || this.holdOf(item)) continue;
			const beside = this.beside.has(id);
			if (item.retry && item.retry.at > Date.now()) {
				if (!beside && item.download)
					counting.add(originOf(item.download)).add(item.installDir);
				continue;
			}
			if (!beside && this.busy) continue;
			if (
				!beside &&
				item.download &&
				(counting.has(originOf(item.download)) || counting.has(item.installDir))
			)
				continue;
			this.start(item);
		}
	}

	// Says once that everything is over. A download reads as done a moment
	// before its run is, which then has the queue look again.
	private tellFinished() {
		if (!this.ended || this.busy || this.runs.size) return;
		const { failed, last } = this.ended;
		this.ended = undefined;
		this.services?.onFinished?.(!failed && last === "done");
	}
}

export type {
	EnqueueOptions,
	GroupMove,
	Hold,
	QueueRunners,
	QueueServices,
	RestoredJob,
};
export { DownloadQueue };
