// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { LazyCardGrid, LazyCards } from "#components/shell/lazyGrid.js";

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

// One column of cards 100px high in a view 400px high; the card named `wide`
// brings a scrollbar 10px high while it is in the page
const showGrid = (wide?: string) => {
	let scrollTop = 0;
	const style = window.getComputedStyle.bind(window);
	vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
		if (element.classList.contains("grid"))
			return {
				gridTemplateColumns: "100px",
				rowGap: "0px",
			} as CSSStyleDeclaration;
		if (element.tagName === "MAIN")
			return { overflowY: "auto" } as CSSStyleDeclaration;
		return style(element);
	});
	vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
		function (this: Element) {
			const list = this.classList.contains("relative");
			return new DOMRect(0, list ? -scrollTop : 0, 100, 100);
		},
	);
	vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
		() => (wide && document.getElementById(wide) ? 390 : 400),
	);
	const items = Array.from({ length: 50 }, (_, index) => `card-${index}`);
	const { container } = render(
		<main>
			<LazyCards>
				<LazyCardGrid items={items}>
					{(item) => <p key={item} id={item} tabIndex={-1} />}
				</LazyCardGrid>
			</LazyCards>
		</main>,
	);
	return {
		shown: () => [...container.querySelectorAll("p")].map((card) => card.id),
		scrollTo: (top: number) => {
			scrollTop = top;
			act(() => {
				container.querySelector("main")?.dispatchEvent(new Event("scroll"));
			});
		},
	};
};

test("shows the rows near the view as it scrolls", () => {
	const { shown, scrollTo } = showGrid();
	expect(shown()).toHaveLength(6);
	scrollTo(2000);
	expect(shown()[0]).toBe("card-18");
	expect(shown().at(-1)).toBe("card-25");
	scrollTo(0);
	expect(shown()).toHaveLength(6);
});

test("settles when a card changes the height of the view", () => {
	// At 5 the row of card-6 is in reach of the view only without the
	// scrollbar the card brings
	const { shown, scrollTo } = showGrid("card-6");
	scrollTo(5);
	expect(shown().at(-1)).toBe("card-6");
	scrollTo(1000);
	expect(shown()[0]).toBe("card-8");
	expect(shown().at(-1)).toBe("card-15");
});

test("keeps the card that has the focus while it is scrolled away", () => {
	const { shown, scrollTo } = showGrid();
	const card = document.getElementById("card-2");
	act(() => card?.focus());
	scrollTo(2000);
	expect(document.activeElement).toBe(card);
	expect(shown().slice(0, 2)).toEqual(["card-2", "card-18"]);
	act(() => card?.blur());
	expect(shown()[0]).toBe("card-18");
});
