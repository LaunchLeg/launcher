import { invokeCommand } from "#lib/core/errors.js";
import { translate } from "#lib/core/i18n.js";

/**
 * Shows or removes the tray icon to match the "run in the background"
 * setting, with its menu in the display language. Call it after the setting
 * or the language changed; the Rust side reads the setting itself
 * (src-tauri/src/system/background.rs).
 */
const syncTray = () =>
	invokeCommand<void>("sync_tray", {
		open: translate("tray.open"),
		quit: translate("tray.quit"),
	});

/**
 * Whether quitting now would stop downloads or changes to a game's files:
 * then the Rust side asks first, in the display language.
 */
const askBeforeQuitting = (busy: boolean) =>
	invokeCommand<void>("set_quit_question", {
		question: busy
			? {
					title: translate("tray.busy.title"),
					text: translate("tray.busy.text"),
					quit: translate("tray.busy.quit"),
					stay: translate("tray.busy.stay"),
				}
			: null,
	});

export { askBeforeQuitting, syncTray };
