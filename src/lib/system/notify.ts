import {
	isPermissionGranted,
	requestPermission,
	sendNotification,
} from "@tauri-apps/plugin-notification";
import { getNotifications } from "#lib/settings/preferences.js";

/**
 * Shows a system notification, unless the user turned them off in the
 * launcher settings. Clicking it shows the launcher's window, where the
 * system reports the click (src-tauri/src/system/background.rs). Never throws: a
 * notification that cannot be shown is only logged.
 */
const notify = async (title: string, body: string) => {
	try {
		if (!(await getNotifications())) return;
		const granted =
			(await isPermissionGranted()) ||
			(await requestPermission()) === "granted";
		if (granted) sendNotification({ title, body });
	} catch (err) {
		console.warn("Showing a notification failed:", err);
	}
};

export { notify };
