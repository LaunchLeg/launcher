import { LauncherError } from "#lib/core/errors.js";

/*
 * Which failures of a download pass on their own, and when it is tried
 * again after one: a few times, each later than the one before, before it
 * counts as failed.
 */

// The network or a server for now. Never what would only fail again: a file
// with another checksum, a full disk, a refusal, or a sign-in.
const TEMPORARY: ReadonlySet<string> = new Set([
	"errors.download.connection_lost",
	"errors.download.server_busy",
	"errors.download.request_failed",
	"errors.download.actions_unavailable",
	"errors.steam.connect_failed",
	"errors.cdn.get_servers_failed",
	"errors.cdn.http_client_error",
	"errors.cdn.no_servers_available",
	"errors.manifest.fetch_timeout",
	"errors.manifest.download_failed",
	"errors.manifest.request_code_failed",
]);

/** How long to wait before each new try, in milliseconds. */
const RETRY_DELAYS: readonly number[] = [10_000, 30_000, 90_000];

/** Whether a download that failed with `err` may work a moment later. */
const isTemporary = (err: unknown): boolean =>
	err instanceof LauncherError && TEMPORARY.has(err.key);

export { isTemporary, RETRY_DELAYS };
