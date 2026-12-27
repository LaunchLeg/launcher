import { useEffect, useState, useSyncExternalStore } from "react";
import {
	getControllerNavigation,
	onControllerNavigationChange,
} from "#lib/settings/preferences.js";
import {
	isDirection,
	type PadButton,
	PadInput,
	scrollSpeed,
} from "#lib/system/gamepad.js";
import {
	type Box,
	type Direction,
	pickTarget,
	type Target,
} from "#lib/system/spatial.js";

/*
 * Using the launcher with a controller. It works on the page as it is, the
 * way a keyboard does: it moves focus, clicks what has it, and sends menus,
 * lists and tabs the keys they know, so no component needs to know about it.
 * Some attributes help it along:
 * - data-focus-first: what to start from on a page, like the Launch button
 * - data-section: the sidebar's links the bumpers go through
 * - data-controller-skip: what it can do without, like a card's own Launch
 *   button, which the card's menu has too
 * - data-back and data-menu: what the back and menu buttons press, in the full
 *   screen view, where the keyboard goes the same ways (see useArrowKeys)
 */

const FOCUSABLE = [
	"a[href]",
	"button:not(:disabled)",
	"input:not(:disabled)",
	"textarea:not(:disabled)",
	"summary",
	"[tabindex]",
].join(",");

// Pixels a second the right stick scrolls at its edge
const SCROLL_SPEED = 1400;
// How close to the edge of its scrolling area focus may come, so what is next
// shows, and nothing hides under a pinned head
const COMFORT = 72;

interface Found extends Target {
	element: HTMLElement;
	scroller: Element;
	inView: boolean;
}

/** What the launcher is used with. A mouse has no buttons to name. */
type InputKind = "controller" | "keyboard";

// The one used last; undefined until either is
let lastInput: InputKind | undefined;
const inputListeners = new Set<() => void>();

const noteInput = (kind: InputKind) => {
	if (kind === lastInput) return;
	lastInput = kind;
	for (const listener of inputListeners) listener();
};

const subscribeInput = (listener: () => void) => {
	inputListeners.add(listener);
	return () => {
		inputListeners.delete(listener);
	};
};

/** Whether a controller or the keyboard was used last, if either was yet. */
const useLastInput = () =>
	useSyncExternalStore(subscribeInput, () => lastInput);

// While a key from here is on its way, which is no press of the keyboard
let sending = false;

/** Sends an element a key; true when something on the page took it. */
const press = (element: Element, key: string, type = "keydown") => {
	sending = true;
	try {
		return !element.dispatchEvent(
			new KeyboardEvent(type, { key, bubbles: true, cancelable: true }),
		);
	} finally {
		sending = false;
	}
};

const ARROWS: Record<Direction, string> = {
	up: "ArrowUp",
	down: "ArrowDown",
	left: "ArrowLeft",
	right: "ArrowRight",
};

/** The list, menu or panel open over everything else. */
const openPopover = () =>
	[...document.querySelectorAll<HTMLElement>("[popover]:popover-open")].at(-1);

/** The modal dialog on top. */
const openModal = () => {
	const dialogs = [
		...document.querySelectorAll<HTMLDialogElement>("dialog:modal"),
	];
	if (dialogs.length < 2) return dialogs[0];
	return (
		dialogs.find((dialog) => dialog.contains(document.activeElement)) ??
		dialogs.find((dialog) => {
			const { left, top, width, height } = dialog.getBoundingClientRect();
			const hit = document.elementFromPoint(left + width / 2, top + height / 2);
			return dialog.contains(hit);
		}) ??
		dialogs.at(-1)
	);
};

const scrolls = (element: Element) => {
	const { overflowY } = getComputedStyle(element);
	return overflowY === "auto" || overflowY === "scroll";
};

/**
 * What scrolls an element, and what pins it in place over the rest of that
 * (a sticky head), if anything. `known` keeps the answers for one search.
 */
const placeOf = (
	element: Element,
	known: Map<Element, { scroller: Element; pin?: Element }>,
): { scroller: Element; pin?: Element } => {
	const parent = element.parentElement;
	if (!parent) return { scroller: document.documentElement };
	const seen = known.get(parent);
	if (seen) return seen;
	const { position } = getComputedStyle(parent);
	let place: { scroller: Element; pin?: Element };
	if (scrolls(parent)) place = { scroller: parent };
	else {
		place = placeOf(parent, known);
		if (position === "sticky" || position === "fixed")
			place = { scroller: place.scroller, pin: parent };
	}
	known.set(parent, place);
	return place;
};

// A checkbox or radio is a dot itself, or not drawn at all: its label is what
// is chosen
const drawnAs = (element: HTMLElement): HTMLElement =>
	element instanceof HTMLInputElement &&
	(element.offsetWidth < 4 || element.classList.contains("choice-mark"))
		? (element.closest("label") ?? element)
		: element;

const within = (box: Box, area: Box) =>
	box.bottom > area.top + 1 &&
	box.top < area.bottom - 1 &&
	box.right > area.left + 1 &&
	box.left < area.right - 1;

/** Everything focus can go to in a part of the page, in reading order. */
const findAll = (scope: Element, from?: Element): Found[] => {
	const known = new Map<Element, { scroller: Element; pin?: Element }>();
	const home = from && placeOf(from, known);
	const areas = new Map<Element, Box>();
	const areaOf = (scroller: Element): Box => {
		let area = areas.get(scroller);
		if (!area) {
			area =
				scroller === document.documentElement
					? { left: 0, top: 0, right: innerWidth, bottom: innerHeight }
					: scroller.getBoundingClientRect();
			areas.set(scroller, area);
		}
		return area;
	};
	const found: Found[] = [];
	for (const element of scope.querySelectorAll<HTMLElement>(FOCUSABLE)) {
		if (
			element === from ||
			element.tabIndex < 0 ||
			element.closest("[data-controller-skip], [popover]:not(:popover-open)") ||
			!element.checkVisibility({ visibilityProperty: true })
		)
			continue;
		const box = drawnAs(element).getBoundingClientRect();
		if (!box.width || !box.height) continue;
		const { scroller, pin } = placeOf(element, known);
		const inView = within(box, areaOf(scroller));
		const area =
			scroller !== home?.scroller
				? "other"
				: pin === home.pin
					? "same"
					: "pinned";
		// Scrolled away in another list: it would be focused out of sight
		if (area !== "same" && !inView) continue;
		found.push({ element, box, area, scroller, inView });
	}
	return found;
};

/** Focuses an element and shows it with some of what is around it. */
const focusOn = (element: HTMLElement) => {
	element.focus({ preventScroll: true });
	const drawn = drawnAs(element);
	const box = drawn.getBoundingClientRect();
	const { scroller, pin } = placeOf(element, new Map());
	if (pin) return;
	const area = scroller.getBoundingClientRect();
	if (box.top < area.top + COMFORT || box.bottom > area.bottom - COMFORT)
		drawn.scrollIntoView({ block: "center", inline: "nearest" });
};

/** Where to start: the page's main action, or else its first control. */
const focusFirst = (scope: Element) => {
	const all = findAll(scope).filter((found) => found.inView);
	const first =
		all.find((found) => found.element.closest("[data-focus-first]")) ??
		all.find((found) => found.element.closest("main")) ??
		all[0];
	if (first) focusOn(first.element);
};

const canScroll = (scroller: Element, direction: Direction) =>
	direction === "up"
		? scroller.scrollTop > 1
		: direction === "down" &&
			scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1;

const move = (direction: Direction) => {
	const popover = openPopover();
	const focused = document.activeElement;
	const role = popover?.getAttribute("role");
	if (popover && role === "menu") {
		if (direction === "up" || direction === "down")
			press(
				popover.contains(focused) && focused ? focused : popover,
				ARROWS[direction],
			);
		return;
	}
	if (popover && role === "listbox") {
		// The field keeps the focus while its list is open
		const field = document.querySelector(
			`[role="combobox"][aria-controls="${CSS.escape(popover.id)}"]`,
		);
		if (field && (direction === "up" || direction === "down"))
			press(field, ARROWS[direction]);
		return;
	}
	const scope = popover ?? openModal() ?? document.body;
	if (
		!(focused instanceof HTMLElement) ||
		focused === scope ||
		!scope.contains(focused) ||
		focused.tabIndex < 0
	) {
		focusFirst(scope);
		return;
	}
	if (
		focused.role === "tab" &&
		(direction === "left" || direction === "right")
	) {
		const beside =
			direction === "left"
				? focused.previousElementSibling
				: focused.nextElementSibling;
		if (beside?.getAttribute("role") === "tab") {
			press(focused, ARROWS[direction]);
			return;
		}
	}

	const targets = findAll(scope, focused);
	const { scroller, pin } = placeOf(focused, new Map());
	const box = drawnAs(focused).getBoundingClientRect();
	// The right stick scrolled it away: go on from what shows now
	if (!pin && !within(box, scroller.getBoundingClientRect())) {
		const shown = targets.filter(
			(found) => found.area === "same" && found.inView,
		);
		const next = direction === "up" ? shown.at(-1) : shown[0];
		if (next) {
			focusOn(next.element);
			return;
		}
	}
	const picked = pickTarget(
		box,
		targets,
		direction,
		!pin && canScroll(scroller, direction),
	);
	if (picked === "scroll")
		scroller.scrollBy({
			top: (direction === "up" ? -0.6 : 0.6) * scroller.clientHeight,
		});
	else if (picked !== undefined) focusOn(targets[picked].element);
};

/** Presses what has focus; returns it when it wants to be held (HoldButton). */
const confirm = (): Element | undefined => {
	const popover = openPopover();
	const focused = document.activeElement;
	if (popover?.getAttribute("role") === "listbox") {
		const field = document.querySelector(
			`[role="combobox"][aria-controls="${CSS.escape(popover.id)}"]`,
		);
		if (field) press(field, "Enter");
		return;
	}
	const scope = popover ?? openModal() ?? document.body;
	if (
		!(focused instanceof HTMLElement) ||
		focused === scope ||
		!scope.contains(focused) ||
		focused.tabIndex < 0
	) {
		focusFirst(scope);
		return;
	}
	// A key the page sends clicks nothing by itself: controls that act on
	// Enter take it, the others are clicked
	if (press(focused, "Enter")) return focused;
	focused.click();
};

const back = () => {
	const popover = openPopover();
	if (popover) {
		popover.hidePopover();
		return;
	}
	const dialog = openModal();
	if (dialog) {
		// As Escape does: a dialog that has to stay open refuses
		if (dialog.dispatchEvent(new Event("cancel", { cancelable: true })))
			dialog.close();
		return;
	}
	const button = document.querySelector<HTMLElement>("[data-back]");
	if (button) {
		button.click();
		return;
	}
	// Nothing comes before the Library
	if (window.location.pathname !== "/library") window.history.back();
};

const openMenu = () => {
	const popover = openPopover();
	if (popover) {
		popover.hidePopover();
		return;
	}
	const button = document.querySelector<HTMLElement>("[data-menu]");
	if (button) {
		if (!openModal()) button.click();
		return;
	}
	const focused = document.activeElement;
	if (!focused || focused === document.body) return;
	const { left, top } = focused.getBoundingClientRect();
	focused.dispatchEvent(
		new MouseEvent("contextmenu", {
			bubbles: true,
			cancelable: true,
			clientX: left,
			clientY: top,
		}),
	);
};

/** Opens the section before or after the open one: a dialog's tabs, or the sidebar's. */
const switchSection = (step: 1 | -1) => {
	if (openPopover()) return;
	const dialog = openModal();
	const sections = [
		...(dialog ?? document).querySelectorAll<HTMLElement>(
			dialog ? '[role="tab"]' : "[data-section]",
		),
	];
	if (!sections.length) return;
	const at = sections.findIndex(
		(section) =>
			section.getAttribute("aria-current") === "page" ||
			section.ariaSelected === "true",
	);
	const next =
		at === -1
			? step === 1
				? 0
				: sections.length - 1
			: (at + step + sections.length) % sections.length;
	// The section's page takes the focus once it shows (see accessibility.tsx)
	if (!dialog && document.activeElement instanceof HTMLElement)
		document.activeElement.blur();
	sections[next].click();
	if (dialog) sections[next].focus();
};

/** Scrolls what has the focus, or else what is in the middle of the window. */
const scroll = (distance: number) => {
	const popover = openPopover();
	const scope = popover ?? openModal() ?? document.body;
	const focused = document.activeElement;
	const starts = [
		popover,
		scope.contains(focused) ? focused : undefined,
		document.elementFromPoint(innerWidth / 2, innerHeight / 2),
	];
	for (const start of starts) {
		let element: Element | null | undefined = start;
		while (element && scope.contains(element)) {
			if (element.scrollHeight > element.clientHeight + 1 && scrolls(element)) {
				element.scrollBy({ top: distance });
				return;
			}
			element = element.parentElement;
		}
	}
};

const act = (button: PadButton) => {
	if (isDirection(button)) move(button);
	else if (button === "back") back();
	else if (button === "menu") openMenu();
	else if (button === "previous") switchSection(-1);
	else if (button === "next") switchSection(1);
};

const ARROW_KEYS: Partial<Record<string, Direction>> = {
	ArrowUp: "up",
	ArrowDown: "down",
	ArrowLeft: "left",
	ArrowRight: "right",
};

const isInput = (element: Element | null, types: string[]) =>
	element instanceof HTMLInputElement && types.includes(element.type);

/** Does what a key stands for in the full screen view; false when nothing. */
const actOnKey = ({ key, target }: KeyboardEvent): boolean => {
	const element = target instanceof HTMLElement ? target : null;
	const ticked = isInput(element, ["checkbox", "radio"]);
	const field =
		!!element &&
		!ticked &&
		(element.isContentEditable || element.matches("input, textarea"));
	const free = !openPopover() && !openModal();
	const direction = ARROW_KEYS[key];
	if (direction) {
		const own =
			direction === "left" || direction === "right"
				? field
				: field &&
					(element.matches("textarea") ||
						element.isContentEditable ||
						isInput(element, ["number", "range"]));
		if (!own) move(direction);
		return !own;
	}
	if (key === "Enter" && ticked) {
		element?.click();
		return true;
	}
	if (field) {
		// Out of the search box: to what it found
		if (!free || (key !== "Enter" && key !== "Escape")) return false;
		element.blur();
		focusFirst(document.body);
		return true;
	}
	if (key === "Escape" && free) {
		back();
		return true;
	}
	const letter = key.toLowerCase();
	if (letter === "q" || letter === "e") switchSection(letter === "q" ? -1 : 1);
	else if (letter === "m" && free) openMenu();
	else return false;
	return true;
};

/**
 * Has the keyboard move through the page the way a controller does: the
 * arrows, Q and E for the bumpers, M for the menu button and Escape for back.
 */
const useArrowKeys = () => {
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (
				sending ||
				event.defaultPrevented ||
				event.isComposing ||
				event.ctrlKey ||
				event.altKey ||
				event.metaKey
			)
				return;
			// Only a direction goes on while its key is held
			if (event.repeat && !ARROW_KEYS[event.key]) return;
			if (actOnKey(event)) event.preventDefault();
		};
		// A closed list would open with the arrows: here they go past it, and
		// Enter opens it
		const onListKey = (event: KeyboardEvent) => {
			const direction = ARROW_KEYS[event.key];
			if (
				sending ||
				!direction ||
				!(event.target instanceof HTMLElement) ||
				!event.target.matches('button[role="combobox"][aria-expanded="false"]')
			)
				return;
			event.preventDefault();
			event.stopPropagation();
			move(direction);
		};
		document.addEventListener("keydown", onListKey, { capture: true });
		document.addEventListener("keydown", onKeyDown);
		return () => {
			document.removeEventListener("keydown", onListKey, { capture: true });
			document.removeEventListener("keydown", onKeyDown);
		};
	}, []);
};

/** Listens to controllers while the window has the focus; returns the stop. */
const listen = () => {
	const input = new PadInput();
	const root = document.documentElement;
	let frame = 0;
	let last = 0;
	let holding: Element | undefined;

	const letGo = () => {
		if (holding) press(holding, "Enter", "keyup");
		holding = undefined;
	};
	const pads = () =>
		navigator.getGamepads().filter((pad): pad is Gamepad => !!pad?.connected);

	const read = (now: number) => {
		frame = 0;
		const connected = pads();
		if (!connected.length || !document.hasFocus()) {
			stop();
			return;
		}
		for (const { button, type } of input.update(connected, now)) {
			if (type === "up") {
				if (button === "confirm") letGo();
				continue;
			}
			// Shows the focus ring whatever the browser thinks was used last
			root.dataset.controller = "";
			noteInput("controller");
			if (button === "confirm") holding = confirm();
			else act(button);
		}
		const speed = scrollSpeed(connected);
		if (speed) scroll((speed * SCROLL_SPEED * Math.min(50, now - last)) / 1000);
		last = now;
		frame = requestAnimationFrame(read);
	};
	// Each frame only while there is a controller to read and someone at it: a
	// game being played gets the same presses, and they are not for us
	const start = () => {
		if (frame || !document.hasFocus() || !pads().length) return;
		last = performance.now();
		frame = requestAnimationFrame(read);
	};
	const stop = () => {
		cancelAnimationFrame(frame);
		frame = 0;
		letGo();
		input.release();
	};
	// A mouse or a keyboard took over. Scrolling moves the page under a
	// resting pointer, which reports a move of nothing
	const handOver = (event: Event) => {
		if (!event.isTrusted) return;
		if (event instanceof MouseEvent && !event.movementX && !event.movementY)
			return;
		delete root.dataset.controller;
	};

	start();
	window.addEventListener("gamepadconnected", start);
	window.addEventListener("focus", start);
	window.addEventListener("blur", stop);
	document.addEventListener("mousemove", handOver);
	document.addEventListener("keydown", handOver);
	return () => {
		stop();
		delete root.dataset.controller;
		window.removeEventListener("gamepadconnected", start);
		window.removeEventListener("focus", start);
		window.removeEventListener("blur", stop);
		document.removeEventListener("mousemove", handOver);
		document.removeEventListener("keydown", handOver);
	};
};

/** Lets a controller move through the launcher, unless the user turned it off. */
const useController = () => {
	const [on, setOn] = useState(false);

	useEffect(() => {
		const read = () =>
			getControllerNavigation()
				.then(setOn)
				.catch(() => {});
		read();
		const watching = onControllerNavigationChange(read);
		return () => {
			watching.then((stop) => stop()).catch(() => {});
		};
	}, []);

	useEffect(() => (on ? listen() : undefined), [on]);

	useEffect(() => {
		const onKeyDown = () => {
			if (!sending) noteInput("keyboard");
		};
		// Before anything on the page can stop it
		document.addEventListener("keydown", onKeyDown, { capture: true });
		return () =>
			document.removeEventListener("keydown", onKeyDown, { capture: true });
	}, []);
};

export { useArrowKeys, useLastInput };
export default useController;
