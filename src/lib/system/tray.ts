import { listen } from "@tauri-apps/api/event";
import { invokeCommand } from "#lib/core/errors.js";
import { translate } from "#lib/core/i18n.js";

/** What an item the page adds to the tray's menu does. */
type TrayAction =
	| { do: "launch"; appId: string; instanceId: string }
	| { do: "pause" | "resume" };

interface TrayItem {
	label: string;
	action: TrayAction;
}

// The page's items, as last set
let groups: TrayItem[][] = [];

/**
 * Shows or removes the tray icon to match the "run in the background"
 * setting, with its menu in the display language. Call it after the setting
 * or the language changed; the Rust side reads the setting itself
 * (src-tauri/src/system/background.rs).
 */
const syncTray = () =>
	invokeCommand<void>("sync_tray", {
		menu: {
			open: translate("tray.open"),
			quit: translate("tray.quit"),
			groups: groups.map((group) =>
				group.map(({ label, action }) => ({
					id: JSON.stringify(action),
					label,
				})),
			),
		},
	});

/** Puts the page's own items in the tray's menu, a line between groups. */
const setTrayItems = (items: TrayItem[][]) => {
	groups = items;
	return syncTray();
};

/** Hears of a click on one of them, until the returned function is called. */
const onTrayItem = (run: (action: TrayAction) => void): (() => void) => {
	const unlisten = listen<string>("tray-item", ({ payload }) =>
		run(JSON.parse(payload)),
	);
	return () => {
		unlisten.then((stop) => stop()).catch(() => {});
	};
};

/** Shows the launcher's window, hidden, minimized or behind others. */
const showWindow = () =>
	invokeCommand<void>("restore_main").catch((err) =>
		console.warn("Showing the window failed:", err),
	);

// A game was started from the tray, and the window may still be hidden
let fromTray = false;

/**
 * Says that a launch began from the tray: whatever it has to ask or show
 * brings the window back (see `revealForTray`), once.
 */
const launchedFromTray = () => {
	fromTray = true;
};

/** Called when the page opens something the user has to see. */
const revealForTray = () => {
	if (!fromTray) return;
	fromTray = false;
	showWindow();
};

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

export type { TrayItem };
export {
	askBeforeQuitting,
	launchedFromTray,
	onTrayItem,
	revealForTray,
	setTrayItems,
	showWindow,
	syncTray,
};
