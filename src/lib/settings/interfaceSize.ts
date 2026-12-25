import { getCurrentWebview } from "@tauri-apps/api/webview";
import {
	getInterfaceSize,
	setInterfaceSize,
} from "#lib/settings/preferences.js";

/*
 * How big the launcher draws everything, in percent: the webview's own zoom,
 * so lengths, menus and pointer positions stay in step with each other.
 */

const INTERFACE_SIZES: readonly number[] = [80, 90, 100, 110, 125, 150];
const DEFAULT_SIZE = 100;

let size = DEFAULT_SIZE;
const listeners = new Set<() => void>();

const apply = async (percent: number) => {
	await getCurrentWebview().setZoom(percent / 100);
	size = percent;
	for (const listener of listeners) listener();
};

/** Applies the saved size; called before the first render. */
const loadInterfaceSize = async () => {
	const saved = await getInterfaceSize();
	if (saved !== undefined && saved !== size && INTERFACE_SIZES.includes(saved))
		await apply(saved);
};

/** Applies a size at once and saves it. */
const changeInterfaceSize = async (percent: number) => {
	await apply(percent);
	await setInterfaceSize(percent === DEFAULT_SIZE ? undefined : percent);
};

/** The next size up or down; the same one at either end. */
const stepSize = (from: number, step: 1 | -1): number =>
	(step === 1
		? INTERFACE_SIZES.find((other) => other > from)
		: INTERFACE_SIZES.filter((other) => other < from).at(-1)) ?? from;

/** The size a key press asks for: Ctrl with +, - or 0, as in a browser. */
const sizeForKey = (
	event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">,
	from: number,
): number | undefined => {
	if (!(event.ctrlKey || event.metaKey) || event.altKey) return undefined;
	switch (event.key) {
		// The plus key without Shift, on many keyboards
		case "=":
		case "+":
			return stepSize(from, 1);
		case "-":
		case "_":
			return stepSize(from, -1);
		case "0":
			return DEFAULT_SIZE;
	}
	return undefined;
};

const currentInterfaceSize = () => size;

const subscribeInterfaceSize = (listener: () => void) => {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
};

export {
	changeInterfaceSize,
	currentInterfaceSize,
	INTERFACE_SIZES,
	loadInterfaceSize,
	sizeForKey,
	subscribeInterfaceSize,
};
