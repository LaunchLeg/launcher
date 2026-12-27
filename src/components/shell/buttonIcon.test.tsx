import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import ButtonIcon from "#components/shell/buttonIcon.js";
import { HINT_KEYS, PAD_STYLES } from "#lib/system/gamepad.js";

const drawn = /(background|mask)-image:url\(/;

test("every button the hints name has a drawing", () => {
	for (const pad of PAD_STYLES) {
		const { confirm, back, menu, sections } = HINT_KEYS[pad];
		for (const name of [confirm, back, menu, ...sections]) {
			const html = renderToStaticMarkup(<ButtonIcon name={name} pad={pad} />);
			expect(html, `${pad} ${name}`).toMatch(drawn);
			expect(html).toContain(name);
		}
	}
	for (const name of ["Enter", "Esc", "Q", "E", "M", "/"])
		expect(renderToStaticMarkup(<ButtonIcon name={name} />), name).toMatch(
			drawn,
		);
});
