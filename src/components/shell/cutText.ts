import { useEffect } from "react";

// The text itself is cut (one line, or a line clamp), not just what it is in
const isCut = (element: HTMLElement) => {
	const style = getComputedStyle(element);
	if (style.textOverflow === "ellipsis" && style.overflowX !== "visible")
		return element.scrollWidth > element.clientWidth;
	return (
		style.webkitLineClamp !== "" &&
		style.webkitLineClamp !== "none" &&
		element.scrollHeight > element.clientHeight
	);
};

/**
 * A text cut to fit shows whole in a tooltip under the mouse, everywhere in
 * the app. One with a tooltip of its own, or in something that has one, keeps
 * that.
 */
const useCutText = () => {
	useEffect(() => {
		// The text that has its tooltip from here
		let shown: HTMLElement | undefined;
		const onPointerOver = ({ target }: PointerEvent) => {
			if (target === shown) return;
			shown?.removeAttribute("title");
			shown = undefined;
			if (!(target instanceof HTMLElement) || target.closest("[title]")) return;
			// What is under the mouse may be a part of the text, like a match
			// marked in it
			for (const element of [target, target.parentElement]) {
				const text = element?.textContent?.trim();
				if (!element || !text || !isCut(element)) continue;
				element.title = text;
				shown = element;
				return;
			}
		};
		document.addEventListener("pointerover", onPointerOver);
		return () => {
			document.removeEventListener("pointerover", onPointerOver);
			shown?.removeAttribute("title");
		};
	}, []);
};

export default useCutText;
