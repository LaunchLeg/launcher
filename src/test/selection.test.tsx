// @vitest-environment happy-dom
import { fireEvent, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { folderOf, games, installed } from "#/test/games.js";

/* Several games at once in the library: see components/shell/selection */

const show = async (commands = {}) => {
	const app = await renderApp("/library", {
		registry: games,
		files: {
			...installed("alpha"),
			...installed("beta"),
			...installed("gamma"),
		},
		commands: {
			folder_sizes: ({ dirs }: Record<string, unknown>) =>
				(dirs as string[]).map(() => 1024 ** 3),
			uninstall_instance: () => true,
			...commands,
		},
	});
	const link = (name: string) =>
		app.screen.getAllByRole("link", { name: new RegExp(name) })[0];
	await app.screen.findByRole("img", { name: "Alpha" });
	const card = (name: string) =>
		app.screen.getByRole("img", { name }).closest("a") as HTMLElement;
	return { ...app, link, card };
};

test("Ctrl and a click selects games, and uninstalls them after a list", async () => {
	const { screen, user, card, backend } = await show();
	fireEvent.click(card("Alpha"), { ctrlKey: true });
	const bar = within(
		await screen.findByRole("region", { name: "Selected games" }),
	);
	bar.getByText("1 game selected");
	// From here on a click is enough, and stays on the page
	await user.click(card("Beta"));
	bar.getByText("2 games selected");
	expect(window.location.pathname).toBe("/library");

	await user.click(bar.getByRole("button", { name: "Uninstall..." }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Uninstall 2 installations?" }),
	);
	dialog.getByText(folderOf("alpha"));
	dialog.getByText(folderOf("beta"));
	await dialog.findByText(/^Frees 2/);
	expect(backend.callsOf("uninstall_instance")).toHaveLength(0);
	await user.click(dialog.getByRole("button", { name: "Uninstall" }));
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Selected games" })).toBeNull(),
	);
	expect(backend.callsOf("uninstall_instance")).toHaveLength(2);
	expect(screen.queryByRole("img", { name: "Alpha" })).toBeNull();
	expect(card("Gamma")).toBeDefined();
});

test("a game that can't be uninstalled stays, with the reason", async () => {
	const { screen, user, card } = await show({
		uninstall_instance: ({
			dir,
			path,
			installDir,
		}: Record<string, unknown>) => {
			if (String(dir ?? path ?? installDir).includes("alpha"))
				throw { key: "errors.launcher.uninstall_not_game" };
			return true;
		},
	});
	fireEvent.click(card("Alpha"), { ctrlKey: true });
	await user.click(card("Beta"));
	await user.click(screen.getByRole("button", { name: "Uninstall..." }));
	const dialog = within(await screen.findByRole("dialog"));
	await user.click(dialog.getByRole("button", { name: "Uninstall" }));
	expect((await dialog.findByRole("alert")).textContent).toContain(
		"not in this folder",
	);
	await waitFor(() =>
		expect(screen.queryByRole("img", { name: "Beta" })).toBeNull(),
	);
});

test("puts the selected games into a collection, and Escape lets go", async () => {
	const { screen, user, card, backend } = await show();
	fireEvent.contextMenu(card("Alpha"), { button: 2 });
	await user.click(await screen.findByRole("menuitem", { name: "Select" }));
	await user.click(card("Gamma"));
	const bar = within(screen.getByRole("region", { name: "Selected games" }));
	await user.click(bar.getByRole("button", { name: "Collections..." }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Collections" }),
	);
	await user.type(dialog.getByRole("textbox"), "Friends");
	await user.click(dialog.getByRole("button", { name: "Create" }));
	await waitFor(() =>
		expect(backend.preferences.get("shelf")).toMatchObject({
			collections: [
				{ name: "Friends", games: [{ ids: ["alpha"] }, { ids: ["gamma"] }] },
			],
		}),
	);
	await user.click(dialog.getByRole("button", { name: "Done" }));
	await user.keyboard("{Escape}");
	await waitFor(() =>
		expect(screen.queryByRole("region", { name: "Selected games" })).toBeNull(),
	);
});

test("moves only the selected games", async () => {
	const { screen, user, card } = await show();
	fireEvent.click(card("Beta"), { ctrlKey: true });
	await user.click(screen.getByRole("button", { name: "Move" }));
	const dialog = within(await screen.findByRole("dialog"));
	const boxes = await dialog.findAllByRole("checkbox");
	expect(boxes).toHaveLength(1);
	dialog.getByText(folderOf("beta"));
});

test("verifies the selected games", async () => {
	const { screen, user, card, backend } = await show({
		download_https: () => undefined,
	});
	fireEvent.click(card("Alpha"), { ctrlKey: true });
	await user.click(card("Beta"));
	await user.click(screen.getByRole("button", { name: "Verify files" }));
	await waitFor(() =>
		expect(
			backend.calls.filter(({ args }) =>
				JSON.stringify(args).includes("files.example.com"),
			).length,
		).toBeGreaterThanOrEqual(1),
	);
	expect(screen.queryByRole("region", { name: "Selected games" })).toBeNull();
});
