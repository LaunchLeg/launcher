/*
 * Turns what a controller reports into presses, with a held direction
 * repeating like a key. Only the "standard" layout (Xbox, PlayStation, Steam
 * Input): elsewhere the numbers mean something else on every device.
 * components/shell/controller.ts acts on them.
 */

import type { Direction } from "#lib/system/spatial.js";

type PadButton = Direction | "confirm" | "back" | "menu" | "previous" | "next";

interface PadEvent {
	button: PadButton;
	type: "down" | "repeat" | "up";
}

/** The parts of the browser's Gamepad used here. */
interface PadReading {
	mapping: string;
	buttons: readonly { pressed: boolean }[];
	axes: readonly number[];
}

// A, B, Y and Menu, the bumpers and the d-pad in the standard layout
const BUTTONS: readonly (readonly [number, PadButton])[] = [
	[0, "confirm"],
	[1, "back"],
	[3, "menu"],
	[9, "menu"],
	[4, "previous"],
	[5, "next"],
	[12, "up"],
	[13, "down"],
	[14, "left"],
	[15, "right"],
];

// How far the left stick has to go to count, and to come back to stop: apart,
// so a stick held near the edge doesn't flutter
const STICK_ON = 0.6;
const STICK_OFF = 0.4;
// What the right stick rests within
const SCROLL_DEAD = 0.15;

/** Whose names and symbols the buttons go by. */
const PAD_STYLES = ["xbox", "playstation", "nintendo"] as const;
type PadStyle = (typeof PAD_STYLES)[number];

/** What to call the buttons the hints name; `sections` are the bumpers. */
interface HintKeys {
	confirm: string;
	back: string;
	menu: string;
	sections: readonly [string, string];
}

// By where the buttons are, as the standard layout numbers them: Nintendo's
// A and B, and X and Y, are the other way round
const HINT_KEYS: Record<PadStyle, HintKeys> = {
	xbox: { confirm: "A", back: "B", menu: "Y", sections: ["LB", "RB"] },
	playstation: {
		confirm: "\u2715",
		back: "\u25cb",
		menu: "\u25b3",
		sections: ["L1", "R1"],
	},
	nintendo: { confirm: "B", back: "A", menu: "X", sections: ["L", "R"] },
};

// By the name or the maker's number a controller goes by
const SONY = /054c|dualsense|dualshock|playstation/i;
const NINTENDO = /057e|nintendo|joy-con|switch pro/i;

/** The connected controller's style; Xbox, the most common, without one. */
const padStyle = (
	pads: readonly (Pick<
		Gamepad,
		"id" | "connected"
	> | null)[] = navigator.getGamepads?.() ?? [],
): PadStyle => {
	const id = pads.find((found) => found?.connected)?.id ?? "";
	return SONY.test(id)
		? "playstation"
		: NINTENDO.test(id)
			? "nintendo"
			: "xbox";
};

const REPEAT_DELAY_MS = 400;
const REPEAT_MS = 110;

const isDirection = (button: PadButton): button is Direction =>
	button === "up" ||
	button === "down" ||
	button === "left" ||
	button === "right";

/** Where the left stick points, if anywhere; `held` is where it pointed. */
const stickDirection = (
	x: number,
	y: number,
	held: Direction | undefined,
): Direction | undefined => {
	const towards: Record<Direction, number> = {
		up: -y,
		down: y,
		left: -x,
		right: x,
	};
	if (held && towards[held] > STICK_OFF) return held;
	const [direction, amount] =
		Math.abs(x) > Math.abs(y)
			? ([x > 0 ? "right" : "left", Math.abs(x)] as const)
			: ([y > 0 ? "down" : "up", Math.abs(y)] as const);
	return amount > STICK_ON ? direction : undefined;
};

/** How fast the right stick scrolls, -1 to 1: slow at first, for precision. */
const scrollSpeed = (pads: readonly PadReading[]): number => {
	let speed = 0;
	for (const pad of pads) {
		if (pad.mapping !== "standard") continue;
		const y = pad.axes[3] ?? 0;
		const past = Math.max(0, Math.abs(y) - SCROLL_DEAD) / (1 - SCROLL_DEAD);
		const own = Math.sign(y) * past * past;
		if (Math.abs(own) > Math.abs(speed)) speed = own;
	}
	return speed;
};

/** Keeps what is held between readings. */
class PadInput {
	private held = new Map<PadButton, number>();
	private stick: Direction | undefined;
	// Held since before the launcher listened: means nothing until let go
	private ignored = new Set<PadButton>();
	private fresh = true;

	/** What changed since the last reading; `now` in milliseconds. */
	update(pads: readonly PadReading[], now: number): PadEvent[] {
		const pressed = new Set<PadButton>();
		let x = 0;
		let y = 0;
		for (const pad of pads) {
			if (pad.mapping !== "standard") continue;
			for (const [index, button] of BUTTONS)
				if (pad.buttons[index]?.pressed) pressed.add(button);
			const [padX = 0, padY = 0] = pad.axes;
			if (Math.hypot(padX, padY) > Math.hypot(x, y)) [x, y] = [padX, padY];
		}
		this.stick = stickDirection(x, y, this.stick);
		if (this.stick) pressed.add(this.stick);

		if (this.fresh) {
			this.ignored = new Set(pressed);
			this.fresh = false;
		}
		for (const button of this.ignored)
			if (pressed.has(button)) pressed.delete(button);
			else this.ignored.delete(button);

		const events: PadEvent[] = [];
		for (const button of [...this.held.keys()])
			if (!pressed.has(button)) {
				this.held.delete(button);
				events.push({ button, type: "up" });
			}
		for (const button of pressed) {
			const next = this.held.get(button);
			if (next === undefined) {
				this.held.set(button, now + REPEAT_DELAY_MS);
				events.push({ button, type: "down" });
			} else if (isDirection(button) && now >= next) {
				this.held.set(button, now + REPEAT_MS);
				events.push({ button, type: "repeat" });
			}
		}
		return events;
	}

	/**
	 * Lets go of everything, when the window stops listening. What is still
	 * held when it listens again counts only once pressed anew: a button that
	 * closed a game must not press something here.
	 */
	release(): PadEvent[] {
		const events = [...this.held.keys()].map(
			(button): PadEvent => ({ button, type: "up" }),
		);
		this.held.clear();
		this.ignored.clear();
		this.stick = undefined;
		this.fresh = true;
		return events;
	}
}

export type { PadButton, PadEvent, PadReading, PadStyle };
export { HINT_KEYS, isDirection, PAD_STYLES, PadInput, padStyle, scrollSpeed };
