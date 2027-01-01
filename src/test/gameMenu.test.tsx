// @vitest-environment happy-dom
import { fireEvent, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { folderOf, games, installed } from "#/test/games.js";

const [alpha, ...others] = games.apps;
const linked = {
	...games,
	apps: [
		{
			...alpha,
			links: {
				website: "https://example.com",
				discord: "https://discord.gg/example",
			},
		},
		...others,
	],
};

const opened = async (commands: Record<string, () => unknown> = {}) => {
	const app = await renderApp("/library", {
		registry: linked,
		files: installed("alpha"),
		commands,
	});
	// Its card in the library: other lists of it don't select games
	const cover = await app.screen.findByRole("img", { name: "Alpha" });
	fireEvent.contextMenu(cover, { button: 2 });
	await app.screen.findByRole("menuitem", { name: "Settings" });
	return app;
};

test("ends with uninstalling and the settings, without the website and look", async () => {
	const { screen } = await opened();
	const names = screen
		.getAllByRole("menuitem")
		.map(({ textContent }) => textContent);
	expect(names.slice(-2)).toEqual(["Uninstall...", "Settings"]);
	expect(names).toContain("Select");
	expect(names.join()).not.toMatch(/website|look/i);
});

test("uninstalls the game once it is confirmed", async () => {
	const { screen, user, backend } = await opened({
		uninstall_instance: () => true,
	});
	await user.click(screen.getByRole("menuitem", { name: "Uninstall..." }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Uninstall Alpha?" }),
	);
	dialog.getByText(folderOf("alpha"));
	expect(backend.callsOf("uninstall_instance")).toEqual([]);
	await user.click(dialog.getByRole("button", { name: "Uninstall" }));
	await waitFor(() =>
		expect(backend.files.exists("C:\\Config\\library\\alpha\\main.json")).toBe(
			false,
		),
	);
	expect(backend.callsOf("uninstall_instance")).toMatchObject([
		{ installDir: folderOf("alpha"), force: false },
	]);
});

test("asks again before deleting a folder without the game", async () => {
	let calls = 0;
	const { screen, user, backend } = await opened({
		uninstall_instance: () => {
			if (!calls++) throw { key: "errors.launcher.uninstall_not_game" };
			return true;
		},
	});
	await user.click(screen.getByRole("menuitem", { name: "Uninstall..." }));
	const dialog = within(await screen.findByRole("dialog"));
	await user.click(dialog.getByRole("button", { name: "Uninstall" }));
	await dialog.findByText(/Delete this folder and everything in it anyway/);
	await user.click(dialog.getByRole("button", { name: "Uninstall" }));
	await waitFor(() =>
		expect(
			backend.callsOf("uninstall_instance").map(({ force }) => force),
		).toEqual([false, true]),
	);
});
