// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { games } from "#/test/games.js";

/* Games the player adds from this computer: see lib/library/own */

const GAME = "D:\\Old\\old-game.exe";
const COVER = "D:\\Pictures\\old.png";

const add = async () => {
	let pick = GAME;
	const app = await renderApp("/library", {
		registry: games,
		files: { [GAME]: "game", [COVER]: "image" },
		commands: { "plugin:dialog|open": () => pick },
	});
	const { user, screen } = app;
	const [button] = await screen.findAllByRole("button", {
		name: "Add a game from this computer",
	});
	await user.click(button);
	const dialog = within(
		await screen.findByRole("dialog", {
			name: "Add a game from this computer",
		}),
	);
	await user.click(
		dialog.getByRole("button", { name: /File to start|Choose the file/ }),
	);
	const name = dialog.getByRole("textbox", { name: "Name" });
	await waitFor(() => expect(name).toHaveProperty("value", "old game"));
	await user.clear(name);
	await user.type(name, "Old Game");
	await user.type(
		dialog.getByRole("textbox", { name: "Launch arguments" }),
		"-windowed",
	);
	pick = COVER;
	await user.click(
		dialog.getByRole("button", { name: "Choose an image (Cover)" }),
	);
	await dialog.findByText("old.png");
	await user.click(dialog.getByRole("button", { name: "Add game" }));
	await screen.findByRole("heading", { level: 1, name: "Old Game" });
	const [, , appId] = window.location.pathname.split("/");
	return { ...app, appId, entry: `C:\\Config\\library\\${appId}\\own.json` };
};

test("adds a game and starts it like any other", async () => {
	const { backend, user, screen, entry, appId } = await add();
	expect(backend.files.json(entry)).toMatchObject({
		appName: "Old Game",
		installPath: "D:\\Old",
		launchArgs: "-windowed",
		own: { file: "old-game.exe" },
	});
	expect(backend.files.list(`C:\\Config\\library\\${appId}`)).toHaveLength(
		// The entry, the cover and the settings the page keeps, if any
		backend.files.exists(`C:\\Config\\library\\${appId}\\settings.json`)
			? 3
			: 2,
	);
	await user.click(await screen.findByRole("button", { name: "Launch" }));
	await waitFor(() => expect(backend.callsOf("start_game")).toHaveLength(1));
	expect(backend.callsOf("start_game")[0].request).toMatchObject({
		executable: "old-game.exe",
		args: ["-windowed"],
	});
});

test("removing it leaves its files", async () => {
	const { backend, user, screen, entry, appId } = await add();
	const [settings] = (
		await screen.findAllByRole("link", { name: "Settings" })
	).filter((link) =>
		link.getAttribute("href")?.endsWith(`${appId}/instances/own/settings`),
	);
	await user.click(settings);
	await user.click(await screen.findByRole("button", { name: "Remove" }));
	expect(screen.queryByText("Verify files")).toBeNull();
	const dialog = within(
		await screen.findByRole("dialog", { name: "Remove from library" }),
	);
	await user.click(dialog.getByRole("button", { name: "Remove" }));
	await waitFor(() => expect(backend.files.exists(entry)).toBe(false));
	expect(backend.files.exists(GAME)).toBe(true);
	expect(backend.callsOf("uninstall_instance")).toHaveLength(0);
	await waitFor(() => expect(window.location.pathname).toBe("/library"));
	expect(screen.queryByText("Old Game")).toBeNull();
	expect(appId).toMatch(/^own\./);
});
