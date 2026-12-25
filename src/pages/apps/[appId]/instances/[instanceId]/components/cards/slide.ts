import { type RefObject, useLayoutEffect, useRef } from "react";

/**
 * Slides a grid's items to their places when these change, from wherever
 * they are then. Off, it only forgets where they were.
 */
const useSlide = (grid: RefObject<HTMLElement | null>, on: boolean) => {
	const places = useRef(new Map<Element, { left: number; top: number }>());
	const slides = useRef(new Map<Element, Animation>());
	useLayoutEffect(() => {
		const before = places.current;
		places.current = new Map();
		if (!on || !grid.current) return;
		const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
		for (const item of grid.current.children) {
			if (!(item instanceof HTMLElement)) continue;
			// Without the transform of a slide that is still going
			const place = { left: item.offsetLeft, top: item.offsetTop };
			places.current.set(item, place);
			const was = before.get(item);
			if (!was || still) continue;
			if (was.left === place.left && was.top === place.top) continue;
			const now = new DOMMatrix(getComputedStyle(item).transform);
			const x = was.left + now.e - place.left;
			const y = was.top + now.f - place.top;
			slides.current.get(item)?.cancel();
			// The held card is under the pointer already
			if (item.querySelector("[data-held]")) continue;
			slides.current.set(
				item,
				item.animate(
					[{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }],
					{ duration: 200, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
				),
			);
		}
	});
};

export default useSlide;
