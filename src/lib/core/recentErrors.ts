import type { LauncherError } from "#lib/core/errors.js";

/*
 * The errors shown since the launcher started, for the report a player saves
 * (see lib/system/problemReport). Kept in memory only.
 */

interface RecentError {
	at: string;
	key: string;
	message?: string;
	params?: Record<string, unknown>;
}

const MAX_ERRORS = 50;

let recent: RecentError[] = [];

const noteError = ({ key, message, params }: LauncherError) => {
	recent = [
		...recent,
		{
			at: new Date().toISOString(),
			key,
			// An error without a text of its own has its key there
			...(message !== key && { message }),
			...(params && { params }),
		},
	].slice(-MAX_ERRORS);
};

/** The newest last. */
const recentErrors = (): readonly RecentError[] => recent;

export type { RecentError };
export { MAX_ERRORS, noteError, recentErrors };
