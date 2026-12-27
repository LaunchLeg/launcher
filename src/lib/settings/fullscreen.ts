import {
	type FullscreenSettings,
	getFullscreenSettings,
	setFullscreenSetting,
} from "#lib/settings/preferences.js";

/*
 * How the full screen view looks and whether the launcher opens in it. Kept
 * here once read, for the pages of the view to show at once.
 */

let settings: FullscreenSettings = {
	covers: "medium",
	sort: "played",
	buttons: "auto",
	start: false,
};
const listeners = new Set<() => void>();

const use = (next: FullscreenSettings) => {
	settings = next;
	for (const listener of listeners) listener();
};

/** Reads the saved ones; called before the first render. */
const loadFullscreenSettings = async () => use(await getFullscreenSettings());

/** Applies one at once and saves it. */
const changeFullscreenSetting = async <K extends keyof FullscreenSettings>(
	key: K,
	value: FullscreenSettings[K],
) => {
	const before = settings[key];
	use({ ...settings, [key]: value });
	try {
		await setFullscreenSetting(key, value);
	} catch (err) {
		use({ ...settings, [key]: before });
		throw err;
	}
};

const currentFullscreenSettings = () => settings;

const subscribeFullscreenSettings = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

export {
	changeFullscreenSetting,
	currentFullscreenSettings,
	loadFullscreenSettings,
	subscribeFullscreenSettings,
};
