// @vitest-environment happy-dom
import { fireEvent } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import { games, installed } from "#/test/games.js";

/* Sharing in a launcher that takes no other registries */
vi.mock("#lib/core/brand.js", () => ({
	default: { ...__BRAND__, customRegistries: false },
}));

const menuOf = async (apps: typeof games.apps) => {
	const { screen } = await renderApp("/apps", {
		registry: { ...games, apps },
		files: installed("alpha"),
	});
	const [card] = await screen.findAllByRole("link", { name: /Alpha/ });
	fireEvent.contextMenu(card, { button: 2 });
	await screen.findByRole("menuitem", { name: "Settings" });
	return screen;
};

test("doesn't offer to share the only game", async () => {
	const alpha = games.apps.filter(({ id }) => id === "alpha");
	const screen = await menuOf(alpha);
	expect(screen.queryByRole("menuitem", { name: "Share..." })).toBeNull();
});

test("offers to share one of several games", async () => {
	const screen = await menuOf(games.apps);
	expect(screen.getByRole("menuitem", { name: "Share..." })).toBeTruthy();
});
