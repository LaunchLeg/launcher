import { invokeCommand } from "#lib/core/errors.js";
import { setErrorReports } from "#lib/settings/preferences.js";

/**
 * Turns error reports on or off: saved for the next start, and handed to the
 * backend (src-tauri/src/system/reports), which sends the page's too, so it
 * applies at once.
 */
const changeErrorReports = async (enabled: boolean) => {
	await setErrorReports(enabled);
	await invokeCommand<void>("set_error_reports", { enabled });
};

export { changeErrorReports };
