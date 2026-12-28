// @vitest-environment happy-dom
import { within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { games } from "#/test/games.js";

/* Browse: picking a registry, and the filters behind their button. */

const many = {
	...games,
	apps: Array.from({ length: 10 }, (_, index) => ({
		...games.apps[0],
		id: `game${index}`,
		name: `Game ${index}`,
		...(index === 0 ? { tags: ["puzzle"] } : {}),
	})),
};
const other = {
	...games,
	id: "other",
	name: "Other games",
	url: "https://other.example/registry.json",
	apps: [{ ...games.apps[0], id: "lonely", name: "Lonely" }],
};
const open = () =>
	renderApp("/browse", {
		registry: many,
		files: { "C:\\Config\\registries\\other\\registry.json": other },
		commands: {
			fetch_registry: ({ url }) =>
				String(url).includes("other.example")
					? { body: JSON.stringify(other) }
					: { body: JSON.stringify(many) },
		},
	});

test("a registry is picked in Browse, and left again", async () => {
	const { screen, user } = await open();
	const nav = await screen.findByRole("navigation", { name: "Main menu" });
	expect(within(nav).queryByText("Other games")).toBeNull();

	await user.click(await screen.findByRole("combobox", { name: "Registry" }));
	await user.click(screen.getByRole("option", { name: /Other games/ }));
	expect(window.location.pathname).toBe("/browse/other");
	expect(
		await screen.findByRole("heading", { name: "Other games" }),
	).toBeTruthy();
	expect(screen.queryByRole("button", { name: "Filters" })).toBeNull();

	// Too few games for filters, but the way back is there
	await user.click(screen.getByRole("combobox", { name: "Registry" }));
	await user.click(screen.getByRole("option", { name: "All registries" }));
	expect(window.location.pathname).toBe("/browse");
});

test("the filters used less often open from a button that counts them", async () => {
	const { screen, user } = await open();
	const button = await screen.findByRole("button", { name: "Filters" });
	expect(screen.queryByRole("button", { name: "Runs on this PC" })).toBeNull();

	await user.click(button);
	await user.click(screen.getByRole("button", { name: "Runs on this PC" }));
	await user.click(button);
	expect(screen.queryByRole("button", { name: "Runs on this PC" })).toBeNull();
	expect(within(button).getByText("1")).toBeTruthy();

	await user.click(screen.getByRole("button", { name: "Clear filters" }));
	expect(within(button).queryByText("1")).toBeNull();
});
