// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { games, installed } from "#/test/games.js";

const GB = 1024 ** 3;
const first = { welcomed: undefined };

test("the first start asks for a language, a folder and a registry", async () => {
	const { screen, user, backend } = await renderApp("/", {
		preferences: first,
		commands: {
			check_disk_space: () => ({
				totalBytes: 100 * GB,
				availableBytes: 40 * GB,
				usedBytes: 60 * GB,
			}),
			"plugin:dialog|open": () => "D:\\Games",
		},
	});
	const welcome = await screen.findByRole("dialog");
	expect(within(welcome).getByText("Step 1 of 3")).toBeTruthy();
	await user.click(within(welcome).getByRole("button", { name: "Next" }));

	expect(await within(welcome).findByText(/^40.00 GB free/)).toBeTruthy();
	await user.click(within(welcome).getByTitle(/Games/));
	expect(await within(welcome).findByTitle("D:\\Games")).toBeTruthy();
	expect(backend.preferences.get("storage")).toBe("D:\\Games");
	await user.click(within(welcome).getByRole("button", { name: "Next" }));

	expect(backend.preferences.get("welcomed")).toBe(false);
	await user.click(
		within(welcome).getByRole("button", { name: "Add a registry" }),
	);
	await waitFor(() =>
		expect(
			within(screen.getByRole("dialog")).getByPlaceholderText(/registry.json$/),
		).toBeTruthy(),
	);
	await waitFor(() => expect(backend.preferences.get("welcomed")).toBe(true));
});

test("a launcher with games asks for no registry", async () => {
	const { screen } = await renderApp("/", {
		preferences: first,
		registry: games,
	});
	expect(await screen.findByText("Step 1 of 2")).toBeTruthy();
});

test("one that ran before asks nothing", async () => {
	const { screen } = await renderApp("/browse", {
		preferences: { ...first, storage: "C:\\Games" },
		registry: games,
		files: installed("alpha"),
	});
	await screen.findAllByText("Alpha");
	expect(screen.queryByText(/^Step/)).toBeNull();
});

test("one closed in the middle asks again", async () => {
	const { screen } = await renderApp("/", {
		preferences: { welcomed: false, storage: "C:\\Games" },
		registry: games,
	});
	expect(await screen.findByText("Step 1 of 2")).toBeTruthy();
});
