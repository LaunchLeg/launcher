import type { Translate } from "#lib/core/i18n.js";
import { isCancelled } from "#lib/download/index.js";
import type { Target } from "#lib/download/queue/types.js";
import { announce } from "#lib/system/announce.js";
import { notify } from "#lib/system/notify.js";

interface Batch {
	instanceId: string;
	pending: number;
	failed: boolean;
	cancelled: boolean;
	// The notification of the failure was shown already
	told?: boolean;
}

/**
 * What `enqueue` with `notify` waits for, by folder: how many enqueue calls
 * for it are still running and how they ended. Notifies once all of them did.
 */
class Batches {
	private readonly batches = new Map<string, Batch>();

	constructor(
		private readonly t: () => Translate,
		private readonly gameName: (target: Target) => string,
	) {}

	/** Tells of a failure that waits for a retry, once until `again`. */
	tellFailed(installDir: string) {
		const batch = this.batches.get(installDir);
		if (!batch || batch.told) return;
		batch.told = true;
		this.notifyBatch(batch.instanceId, installDir, "failed");
	}

	/** Whether the failure in a folder counts as told already. */
	setTold(installDir: string, told: boolean) {
		const batch = this.batches.get(installDir);
		if (batch) batch.told = told;
	}

	// Counts a call into its folder's batch: a call with `notify` starts one,
	// and later calls for that folder join it until all of them settled. The
	// install's own call and its mods' are made back to back, so the batch
	// covers all of them.
	track(
		target: { instanceId: string; installDir: string },
		notifyDone: boolean,
		done: Promise<void>,
	) {
		const { installDir } = target;
		let batch = this.batches.get(installDir);
		if (!batch) {
			if (!notifyDone) return;
			batch = {
				instanceId: target.instanceId,
				pending: 0,
				failed: false,
				cancelled: false,
			};
			this.batches.set(installDir, batch);
		}
		const current = batch;
		current.pending++;
		done
			.catch((err) => {
				if (isCancelled(err)) current.cancelled = true;
				else current.failed = true;
			})
			.finally(() => {
				current.pending--;
				if (current.pending) return;
				this.batches.delete(installDir);
				if (current.cancelled || (current.failed && current.told)) return;
				this.notifyBatch(
					current.instanceId,
					installDir,
					current.failed ? "failed" : "done",
				);
			});
	}

	private notifyBatch(
		instanceId: string,
		installDir: string,
		outcome: "failed" | "done",
	) {
		const game = this.gameName({ instanceId, installDir });
		const t = this.t();
		const title = t(`notifications.download.${outcome}.title`, { game });
		announce(title);
		notify(title, t(`notifications.download.${outcome}.body`));
	}
}

export { Batches };
