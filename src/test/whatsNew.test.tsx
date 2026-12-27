// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { games } from "#/test/games.js";

const commands = { "plugin:app|version": () => "1.0.0" };

test("points out what's new after an update, until it is opened", async () => {
	const { screen, user } = await renderApp("/library", {
		registry: games,
		preferences: { storage: "C:\\Games" },
		commands,
	});
	await user.click(await screen.findByRole("button", { name: "What's new" }));
	const dialog = await screen.findByRole("dialog");
	expect(within(dialog).getByText("Version 1.0.0")).toBeTruthy();
	expect(within(dialog).queryByText(/Unreleased/)).toBeNull();
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "What's new" })).toBeNull(),
	);
});

test("says nothing on the first start", async () => {
	const { screen } = await renderApp("/library", { registry: games, commands });
	await screen.findByRole("heading", { name: "Library" });
	expect(screen.queryByRole("button", { name: "What's new" })).toBeNull();
});
