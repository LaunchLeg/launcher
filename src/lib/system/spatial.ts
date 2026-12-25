/*
 * Where focus goes when a controller moves it: the choice alone, from boxes
 * on the screen. components/shell/controller.ts finds the boxes.
 */

type Direction = "up" | "down" | "left" | "right";

interface Box {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

interface Target {
	box: Box;
	/**
	 * How it relates to where focus is:
	 * - same: in the same scrolling area, in view or not
	 * - pinned: over that area and staying put, like a page's sticky head
	 * - other: elsewhere, like the sidebar. Only what is in view counts
	 */
	area: "same" | "pinned" | "other";
}

// Neighbours may overlap by this much and still be next to each other
const SLOP = 4;
// How much worse a pixel to the side is than one ahead
const ASIDE = 3;
// Prefers the better aligned of two that are otherwise as near
const ALIGNMENT = 0.1;

// A box seen along the direction: every move is then one towards more
const turn = ({ left, top, right, bottom }: Box, direction: Direction) => {
	switch (direction) {
		case "right":
			return { near: left, far: right, start: top, end: bottom };
		case "left":
			return { near: -right, far: -left, start: top, end: bottom };
		case "down":
			return { near: top, far: bottom, start: left, end: right };
		case "up":
			return { near: -bottom, far: -top, start: left, end: right };
	}
};

const contains = (outer: Box, inner: Box) =>
	outer.left <= inner.left &&
	outer.top <= inner.top &&
	outer.right >= inner.right &&
	outer.bottom >= inner.bottom;

/** Whether a box is level with another, seen along the direction. */
const inLine = (from: Box, box: Box, direction: Direction) => {
	const a = turn(from, direction);
	const b = turn(box, direction);
	return b.start < a.end && b.end > a.start;
};

/**
 * How far a box is in the direction, or undefined when it is not that way.
 * A control inside another one, such as a switch on a tile that is a button
 * itself, is that way when its middle is.
 */
const distance = (from: Box, box: Box, direction: Direction) => {
	const a = turn(from, direction);
	const b = turn(box, direction);
	const nested = contains(from, box) || contains(box, from);
	const ahead = nested
		? b.near + b.far > a.near + a.far + 1
		: b.near >= a.far - SLOP;
	if (!ahead) return undefined;
	const along = nested ? 0 : Math.max(0, b.near - a.far);
	const aside = Math.max(0, b.start - a.end, a.start - b.end);
	const off = Math.abs(b.start + b.end - a.start - a.end) / 2;
	return along + aside * ASIDE + off * ALIGNMENT;
};

const nearest = (
	from: Box,
	targets: readonly Target[],
	direction: Direction,
	allowed: (target: Target) => boolean,
): number => {
	let best = -1;
	let shortest = Number.POSITIVE_INFINITY;
	targets.forEach((target, index) => {
		if (!allowed(target)) return;
		const far = distance(from, target.box, direction);
		if (far === undefined || far >= shortest) return;
		shortest = far;
		best = index;
	});
	return best;
};

/**
 * The index of the target focus moves to, "scroll" to show more of the area
 * first (a long list only has the rows near the view), or undefined to stay.
 */
const pickTarget = (
	from: Box,
	targets: readonly Target[],
	direction: Direction,
	// Whether the area can still scroll that way
	canScroll: boolean,
): number | "scroll" | undefined => {
	const level = (target: Target) => inLine(from, target.box, direction);
	const steps =
		direction === "up" || direction === "down"
			? [
					(target: Target) => target.area === "same",
					...(canScroll
						? []
						: [
								(target: Target) => target.area === "pinned",
								(target: Target) => target.area === "other" && level(target),
							]),
				]
			: // Across, only what is on the same row; or else another part of
				// the window, like the sidebar
				[
					(target: Target) => target.area === "same" && level(target),
					level,
					(target: Target) => target.area === "other",
				];
	for (const allowed of steps) {
		const found = nearest(from, targets, direction, allowed);
		if (found !== -1) return found;
	}
	return canScroll && (direction === "up" || direction === "down")
		? "scroll"
		: undefined;
};

export type { Box, Direction, Target };
export { pickTarget };
