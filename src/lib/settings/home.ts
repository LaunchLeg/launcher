const SETTINGS = /^((?:\/apps\/[^/]+\/instances\/[^/]+)?)\/settings(?:\/|$)/;

/**
 * Whose settings a path shows: an instance's page, or "" for the launcher's
 * own. Undefined for a path outside the settings.
 */
const settingsHome = (path: string): string | undefined =>
	SETTINGS.exec(path)?.[1];

export { settingsHome };
