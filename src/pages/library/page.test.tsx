// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { folderOf, games, installed } from "#/test/games.js";

const shelf = {
	favourites: [],
	collections: [{ id: "old", name: "Old ones", games: [] }],
};

test.each([
	["with games in the library", installed("alpha")],
	["with an empty library", {}],
])("an empty collection can be deleted %s", async (_, files) => {
	const { screen, user, backend } = await renderApp("/library", {
		registry: games,
		preferences: { shelf },
		files,
	});
	await user.click(await screen.findByRole("button", { name: "Old ones" }));
	// In the menu next to the filters, and in the empty list itself
	await user.click(screen.getByRole("button", { name: 'Manage "Old ones"' }));
	expect(await screen.findByRole("menuitem", { name: "Delete" })).toBeTruthy();
	await user.keyboard("{Escape}");
	await user.click(await screen.findByRole("button", { name: "Delete" }));
	const dialog = await screen.findByRole("dialog", {
		name: 'Delete "Old ones"?',
	});
	await user.click(within(dialog).getByRole("button", { name: "Delete" }));
	await waitFor(() =>
		expect(backend.preferences.get("shelf")).toMatchObject({ collections: [] }),
	);
	expect(screen.queryByRole("button", { name: "Old ones" })).toBeNull();
});

const alone = (appId: string) => ({
	...games,
	apps: games.apps.filter(({ id }) => id === appId),
});
const UNLISTED = { startFile: "Game.exe", appName: "Beta", os: "windows" };

test("a game its registry dropped can be started and uninstalled", async () => {
	const { screen, user, backend } = await renderApp("/library", {
		registry: alone("alpha"),
		files: { ...installed("alpha"), ...installed("beta", UNLISTED) },
		commands: {
			start_game: () => "native",
			uninstall_instance: () => true,
		},
	});
	const heading = await screen.findByRole("heading", {
		name: "Without a registry",
	});
	const section = within(heading.closest("section") as HTMLElement);
	section.getByText("Beta");
	await user.click(section.getByRole("button", { name: "Launch" }));
	await waitFor(() =>
		expect(backend.callsOf("start_game")[0]?.request).toMatchObject({
			dir: folderOf("beta"),
			executable: "Game.exe",
		}),
	);

	await waitFor(() =>
		expect(section.getByRole("button", { name: "Starting" })).toBeDefined(),
	);
	backend.on("running_games", () => []);
});

test("uninstalling it asks first, then forgets it", async () => {
	const { screen, user, backend } = await renderApp("/library", {
		registry: alone("alpha"),
		files: { ...installed("alpha"), ...installed("beta", UNLISTED) },
		commands: { uninstall_instance: () => true },
	});
	await user.click(await screen.findByRole("button", { name: "Uninstall" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Uninstall Beta?" }),
	);
	expect(backend.callsOf("uninstall_instance")).toHaveLength(0);
	await user.click(dialog.getByRole("button", { name: "Uninstall" }));
	await waitFor(() =>
		expect(
			screen.queryByRole("heading", { name: "Without a registry" }),
		).toBeNull(),
	);
	expect(backend.callsOf("uninstall_instance")[0]).toMatchObject({
		installDir: folderOf("beta"),
		executable: "Game.exe",
		force: false,
	});
	expect(backend.files.exists("C:\\Config\\library\\beta\\main.json")).toBe(
		false,
	);
});

test("an old entry without a file to start has no Launch button", async () => {
	const { screen } = await renderApp("/library", {
		registry: alone("alpha"),
		files: installed("beta"),
	});
	await screen.findByRole("heading", { name: "Without a registry" });
	expect(screen.queryByRole("button", { name: "Launch" })).toBeNull();
	screen.getByRole("button", { name: "Open folder" });
});

test("an installed game's entry remembers the file it starts", async () => {
	const { screen, backend } = await renderApp("/library", {
		registry: games,
		files: installed("alpha"),
	});
	await screen.findAllByText("Alpha");
	await waitFor(() =>
		expect(
			backend.files.json("C:\\Config\\library\\alpha\\main.json"),
		).toMatchObject({ startFile: "Game.exe" }),
	);
});

test("the filter is kept for the next start", async () => {
	const { screen, user, backend } = await renderApp("/library", {
		registry: games,
		files: {
			...installed("alpha"),
			...installed("beta", { status: "incomplete" }),
		},
	});
	await user.click(await screen.findByRole("button", { name: "Installed 1" }));
	await waitFor(() =>
		expect(backend.preferences.get("libraryFilter")).toBe("installed"),
	);
	const next = await renderApp("/library", {
		registry: games,
		preferences: Object.fromEntries(backend.preferences),
		files: {
			...installed("alpha"),
			...installed("beta", { status: "incomplete" }),
		},
	});
	await next.screen.findByRole("button", {
		name: "Installed 1",
		pressed: true,
	});
	expect(
		next.screen.queryByRole("heading", { name: "Not installed" }),
	).toBeNull();
});
