import { invokeCommand } from "#lib/core/errors.js";
import { translate } from "#lib/core/i18n.js";

/* The computer's own power, see src-tauri/src/system/power.rs */

// One call after another, so the last one said is the one that holds
let last: Promise<unknown> = Promise.resolve();

/** Keeps the computer from falling asleep by itself, or no longer does. */
const keepAwake = (on: boolean): Promise<void> => {
	const call = last.then(() =>
		invokeCommand<void>("keep_awake", { on, reason: translate("power.awake") }),
	);
	last = call.catch(() => {});
	return call;
};

type PowerAction = "sleep" | "shutdown";

/** Puts the computer to sleep or shuts it down, now. */
const powerOff = (action: PowerAction) =>
	invokeCommand<void>("power_off", { action });

export type { PowerAction };
export { keepAwake, powerOff };
