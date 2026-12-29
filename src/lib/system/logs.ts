import { invokeCommand } from "#lib/core/errors.js";

/*
 * Reading the logs (<config>/logs): the games' launch logs and the launcher's
 * own. The backend cleans what it hands out (system/reports/bundle.rs), so
 * what is shown can be passed on.
 */

interface LogFile {
	name: string;
	size: number;
	// Milliseconds since 1970
	modified: number;
}

/** What the launcher itself writes when its window fails (crash_log.rs). */
const LAUNCHER_LOG = "launcher.log";

/** The file an instance's launch log is in, named as launch/start.rs does. */
const gameLog = (appId: string, instanceId: string) =>
	`${`${appId}-${instanceId}`.replace(/[^\p{Alphabetic}\p{N}_.-]/gu, "_")}.log`;

/** The logs there are, the newest first. */
const listLogs = () => invokeCommand<LogFile[]>("list_logs");

/** The end of a log; none when there is no such log. */
const readLog = (name: string) =>
	invokeCommand<string | null>("read_log", { name });

export type { LogFile };
export { gameLog, LAUNCHER_LOG, listLogs, readLog };
