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
	expect(within(welcome).getByText("Welcome to LaunchLeg")).toBeTruthy();
	expect(within(welcome).getByLabelText("Language")).toBeTruthy();
	// Only a launcher with a cloud of its own offers one
	expect(within(welcome).queryByText("Play on several computers")).toBeNull();
	expect(await within(welcome).findByText(/^40.00 GB free/)).toBeTruthy();
	await user.click(within(welcome).getByTitle(/Games/));
	expect(await within(welcome).findByTitle("D:\\Games")).toBeTruthy();
	expect(backend.preferences.get("storage")).toBe("D:\\Games");

	expect(backend.preferences.get("welcomed")).toBe(false);
	await user.click(
		within(welcome).getByRole("button", { name: "Add a registry" }),
	);
	// Opens over the welcome, which stays
	await waitFor(() => expect(screen.getAllByRole("dialog")).toHaveLength(2));
	const adding = screen
		.getAllByRole("dialog")
		.find((dialog) => dialog !== welcome) as HTMLElement;
	expect(within(adding).getByPlaceholderText(/registry.json$/)).toBeTruthy();
	await user.click(within(adding).getByRole("button", { name: "Close" }));

	await user.click(
		within(welcome).getByRole("button", { name: "Get started" }),
	);
	await waitFor(() => expect(backend.preferences.get("welcomed")).toBe(true));
});

test("a launcher with games asks for no registry", async () => {
	const { screen } = await renderApp("/", {
		preferences: first,
		registry: games,
	});
	expect(await screen.findByText("Welcome to LaunchLeg")).toBeTruthy();
	expect(screen.queryByRole("button", { name: "Add a registry" })).toBeNull();
});

test("one that ran before asks nothing", async () => {
	const { screen } = await renderApp("/browse", {
		preferences: { ...first, storage: "C:\\Games" },
		registry: games,
		files: installed("alpha"),
	});
	await screen.findAllByText("Alpha");
	expect(screen.queryByText(/^Welcome to/)).toBeNull();
});

test("one never closed asks again", async () => {
	const { screen } = await renderApp("/", {
		preferences: { welcomed: false, storage: "C:\\Games" },
		registry: games,
	});
	expect(await screen.findByText("Welcome to LaunchLeg")).toBeTruthy();
});
