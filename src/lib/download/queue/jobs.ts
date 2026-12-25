import type { LauncherError } from "#lib/core/errors.js";
import { type DownloadItem, DownloadStatus } from "#schema/download.js";

/** One run of a listed item. */
interface Run {
	id: string;
	run: number;
}

/**
 * The jobs of the download queue: which steps wait for which, and how the
 * ones that ran ended.
 */
class Jobs {
	// The jobs each listed item is a step of: the runs of their steps, in
	// order. A step runs once the ones before it in all of its jobs ended
	// well; one that failed ends those after it.
	private readonly jobsOf = new Map<string, Run[][]>();
	// How many times each item was listed anew: a job waits for one run
	private readonly counts = new Map<string, number>();
	// How the runs ended, by run and item id: null when they succeeded
	private readonly results = new Map<string, LauncherError | null>();
	/** The steps of the jobs nothing holds (see EnqueueOptions.now) */
	readonly urgent = new Set<string[]>();

	/** `list`: the queue's items as they are now */
	constructor(private readonly list: () => DownloadItem[]) {}

	/** Adds a job of these items, to be listed next; returns their runs. */
	add(ids: string[]): Run[] {
		// A step listed anew is a new run of it
		for (const id of ids) {
			const listed = this.list().find((item) => item.id === id);
			if (!listed || listed.status === DownloadStatus.Done) {
				this.counts.set(id, (this.counts.get(id) ?? 0) + 1);
				// The jobs of its earlier runs have ended
				this.jobsOf.delete(id);
			}
		}
		const runs = ids.map((id) => this.runOf(id));
		for (const id of ids)
			this.jobsOf.set(id, [...(this.jobsOf.get(id) ?? []), runs]);
		return runs;
	}

	/** Records how an item's current run ended. */
	end(id: string, error?: LauncherError) {
		const run = this.runOf(id);
		this.results.set(`${run.run}|${run.id}`, error ?? null);
	}

	/** Forgets every job, once nothing waits for any step any more. */
	clear() {
		this.jobsOf.clear();
		this.results.clear();
	}

	// The run of an item that is listed now, see `counts`
	runOf(id: string): Run {
		return { id, run: this.counts.get(id) ?? 0 };
	}

	// How a step a job waits for ended: `null` when it succeeded, `undefined`
	// while it hasn't
	resultOf(step: Run): LauncherError | null | undefined {
		return this.results.get(`${step.run}|${step.id}`);
	}

	// Whether `step` comes before the item at `at` in the list. A step of an
	// earlier run is never listed any more: it has ended, so it counts too.
	private listedBefore(step: Run, at: number) {
		if (this.runOf(step.id).run !== step.run) return true;
		const index = this.list().findIndex((item) => item.id === step.id);
		return index !== -1 && index < at;
	}

	// The jobs the item's current run is a step of
	jobsWith(id: string): Run[][] {
		const run = this.runOf(id).run;
		return (this.jobsOf.get(id) ?? []).filter((job) =>
			job.some((step) => step.id === id && step.run === run),
		);
	}

	// The steps of the item's jobs listed before it. Going by the list, which
	// lists each job in its order, two jobs sharing steps never wait for each
	// other.
	private before(id: string): Run[] {
		const at = this.list().findIndex((item) => item.id === id);
		return this.jobsWith(id).flatMap((job) =>
			job.filter((step) => step.id !== id && this.listedBefore(step, at)),
		);
	}

	// The error of a step the item waits for that failed, if one did
	blockedBy(id: string): LauncherError | undefined {
		for (const step of this.before(id)) {
			const result = this.resultOf(step);
			if (result) return result;
		}
		return;
	}

	// Whether a step the item waits for hasn't ended yet
	waiting(id: string): boolean {
		return this.before(id).some((step) => this.resultOf(step) === undefined);
	}

	// Whether the user waits for an item, or for one that waits for it
	isUrgent(id: string): boolean {
		if (!this.urgent.size) return false;
		const needed = new Set([...this.urgent].flat());
		for (const next of needed)
			for (const step of this.before(next))
				if (this.resultOf(step) === undefined) needed.add(step.id);
		return needed.has(id);
	}

	// The steps after an item in its jobs that still wait
	stepsAfter(id: string): string[] {
		const at = this.list().findIndex((item) => item.id === id);
		const after = this.jobsWith(id).flatMap((job) =>
			job
				.filter((step) => {
					if (this.runOf(step.id).run !== step.run) return false;
					const index = this.list().findIndex((item) => item.id === step.id);
					return (
						index > at && this.list()[index].status === DownloadStatus.Queued
					);
				})
				.map((step) => step.id),
		);
		return [...new Set(after)];
	}
}

export type { Run };
export { Jobs };
