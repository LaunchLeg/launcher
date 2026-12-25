// @vitest-environment happy-dom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import useCutText from "#components/shell/cutText.js";

const Texts = () => {
	useCutText();
	return (
		<>
			<span style={{ overflowX: "hidden", textOverflow: "ellipsis" }}>
				Hollow <mark>Lantern</mark>
			</span>
			<button type="button" title="Its own">
				<b style={{ overflowX: "hidden", textOverflow: "ellipsis" }}>Other</b>
			</button>
		</>
	);
};

const widths = (element: HTMLElement, text: number, box: number) => {
	Object.defineProperty(element, "scrollWidth", {
		value: text,
		configurable: true,
	});
	Object.defineProperty(element, "clientWidth", {
		value: box,
		configurable: true,
	});
};

it("shows a cut text whole under the mouse, and only while it is cut", () => {
	render(<Texts />);
	const match = screen.getByText("Lantern");
	const text = match.parentElement as HTMLElement;
	const other = screen.getByText("Other");
	widths(text, 200, 100);
	widths(other, 200, 100);

	fireEvent.pointerOver(match);
	expect(text.title).toBe("Hollow Lantern");
	// Something with a tooltip keeps it
	fireEvent.pointerOver(other);
	expect(text.title).toBe("");
	expect(other.title).toBe("");

	widths(text, 100, 100);
	fireEvent.pointerOver(match);
	expect(text.title).toBe("");
});
