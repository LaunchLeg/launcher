import type { Command } from "#lib/core/commands.js";
import { invokeCommand, LauncherError } from "#lib/core/errors.js";
import { isSignInCancelled } from "#lib/download/auth.js";

/* Cancelling */

const CANCELLED_KEY = "errors.download.cancelled";

// What a cancelled download rejects with. Never shown to the user: they
// asked for it.
const cancelledError = () =>
	new LauncherError(CANCELLED_KEY, "The download was cancelled.");

// A closed Steam sign-in counts too: the download was stopped by choice
const isCancelled = (err: unknown): boolean =>
	(err instanceof LauncherError && err.key === CANCELLED_KEY) ||
	isSignInCancelled(err);

// What a paused download's signal aborts with. It stops like a cancelled one,
// but runs again: what the user did for it, and the parts of an archive that
// came, stay.
const PAUSED = "paused";

const isPaused = (signal?: AbortSignal) => signal?.reason === PAUSED;

// Rejects once the signal aborts; never settles without one
const whenAborted = (signal?: AbortSignal) =>
	new Promise<never>((_, reject) => {
		if (!signal) return;
		if (signal.aborted) reject(cancelledError());
		else
			signal.addEventListener("abort", () => reject(cancelledError()), {
				once: true,
			});
	});

const sleep = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

// The backend commands still running, by the queue's id. A cancelled one is
// no longer waited for, but writes into the game's folder until it stops.
const running = new Set<{ id: string; run: Promise<unknown> }>();

// How long a cancelled download gets to stop before its files are touched
const STOP_TIMEOUT_MS = 60_000;

/**
 * Settles once no download writes into `installDir` any more, or only the
 * download `only` no longer does.
 */
const whenStopped = async (installDir: string, only?: string) => {
	const runs = [...running].filter(({ id }) =>
		only ? id === only : id.startsWith(`${installDir}|`),
	);
	if (!runs.length) return;
	await Promise.race([
		Promise.allSettled(runs.map(({ run }) => run)),
		sleep(STOP_TIMEOUT_MS),
	]);
};

/**
 * Asks the backend to stop a command started under `id`. It only knows the
 * id once the command started, so this is sent again a few times until it
 * lands.
 */
const stopCommand = async (id: string, settled: () => boolean) => {
	for (const wait of [0, 500, 2000]) {
		await sleep(wait);
		if (settled()) return;
		await invokeCommand("cancel_download", { downloadId: id }).catch((err) =>
			console.warn("Cancelling the download failed:", err),
		);
	}
};

/**
 * Runs a backend download command under the queue's id, so `cancel_download`
 * can stop it. Settles when the command does, or rejects as cancelled as soon
 * as the signal aborts; the backend then stops and cleans up on its own.
 */
const runCancellable = async <T = void>(
	command: Command,
	args: Record<string, unknown>,
	id: string,
	signal?: AbortSignal,
): Promise<T> => {
	// Stopped before it began: nothing would tell the backend
	if (signal?.aborted) throw cancelledError();
	let settled = false;
	const stop = () => stopCommand(id, () => settled);
	signal?.addEventListener("abort", stop, { once: true });
	const run = invokeCommand<T>(command, { ...args, downloadId: id }).finally(
		() => {
			settled = true;
		},
	);
	// Still running after a cancel is fine: only deleting the folder waits
	// for it (whenStopped)
	const listed = { id, run };
	running.add(listed);
	run.catch(() => {}).finally(() => running.delete(listed));
	try {
		return await Promise.race([run, whenAborted(signal)]);
	} finally {
		signal?.removeEventListener("abort", stop);
	}
};

export {
	cancelledError,
	isCancelled,
	isPaused,
	PAUSED,
	runCancellable,
	stopCommand,
	whenAborted,
	whenStopped,
};
