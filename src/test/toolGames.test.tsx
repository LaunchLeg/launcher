// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import type { BackendOptions } from "#/test/backend.js";
import { games } from "#/test/games.js";

/*
 * A game a tool opens lives in the tool's games folder: no folder can be
 * picked for it, in the install dialog or in the settings, unless the
 * registry says the tool's games may be anywhere (gamesFolder).
 */

const file = (name: string, path: string) => ({
	type: "download",
	source: "https",
	url: `https://files.example.com/${name}`,
	path,
});

const registry = {
	...games,
	apps: [
		...games.apps,
		{
			...games.apps[0],
			id: "rom",
			name: "Rom",
			platform: "switch",
			launch: { file: "game.nsp" },
			instances: [
				{ version: "main", name: "Main", tasks: [file("rom", "game.nsp")] },
			],
		},
	],
	tools: ["eden", "other"].map((id) => ({
		id,
		name: id === "eden" ? "Eden" : "Other",
		platforms: ["switch"],
		assets: { logo: "/logo.svg" },
		launch: { executable: "tool.exe" },
		run: { args: ["{file}"] },
		tasks: [file(id, "tool.exe")],
	})),
};

const STORAGE = "C:\\Store";
const EDEN_GAMES = `${STORAGE}\\eden\\Games`;
const ENTRY = "C:\\Config\\library\\rom\\main.json";

/** The library's file of the game, installed in `installPath`. */
const romIn = (installPath: string) => ({
	[ENTRY]: {
		appId: "rom",
		instanceId: "main",
		appName: "Rom",
		instanceName: "Main",
		os: "windows",
		installPath,
		status: "installed",
	},
	[`${installPath}\\game.nsp`]: "game",
});

const show = (path: string, options: BackendOptions = {}) =>
	renderApp(path, {
		registry,
		preferences: { storage: STORAGE },
		...options,
		commands: {
			check_disk_space: () => ({
				availableBytes: 50 * 1024 ** 3,
				totalBytes: 100 * 1024 ** 3,
			}),
			probe_download_size: () => ({ download: 1, disk: 1, estimated: false }),
			// Asked for a folder, the user would pick this one
			"plugin:dialog|open": () => "D:\\Mine",
			...options.commands,
		},
	});

const openInstall = async (
	options: BackendOptions = {},
	button = "Install",
) => {
	const app = await show("/apps/rom/instances/main", options);
	await app.user.click(await app.screen.findByRole("button", { name: button }));
	const dialog = within(
		await app.screen.findByRole("dialog", { name: "Installation details" }),
	);
	return { ...app, dialog };
};

test("installs into the tool's games folder, whatever was set for the game", async () => {
	const { dialog, user, backend } = await openInstall({
		files: {
			"C:\\Config\\library\\rom\\settings.json": {
				defaultInstallPath: "D:\\Old",
			},
		},
	});
	const folder = await dialog.findByTitle(`${EDEN_GAMES}\\rom\\main`);
	expect(folder.tagName).toBe("OUTPUT");
	expect(dialog.queryByRole("button", { name: "Install folder" })).toBeNull();
	expect(
		dialog.getByRole("link", { name: "Eden settings" }).getAttribute("href"),
	).toBe("/apps/eden/instances/app/settings/app");

	// Another tool picked: into that one's, at once
	await user.click(dialog.getByRole("radio", { name: /Other/ }));
	const other = `${STORAGE}\\other\\Games\\rom\\main`;
	expect(await dialog.findByTitle(other)).toBeTruthy();
	expect(dialog.getByRole("link", { name: "Other settings" })).toBeTruthy();
	await user.click(dialog.getByRole("button", { name: "Download" }));
	await waitFor(() =>
		expect(backend.files.json(ENTRY)).toMatchObject({
			installPath: other,
			tool: "other",
		}),
	);
	await waitFor(() =>
		expect(
			backend.callsOf("download_file").find(({ path }) => path === "game.nsp"),
		).toMatchObject({ dir: other }),
	);
});

test("downloads again into the games folder once its files elsewhere are gone", async () => {
	const files = romIn("D:\\Old\\rom");
	const { dialog } = await openInstall({ files: { [ENTRY]: files[ENTRY] } });
	expect(await dialog.findByTitle(`${EDEN_GAMES}\\rom\\main`)).toBeTruthy();
});

test("goes on where files of a stopped download are", async () => {
	const files = romIn("D:\\Old\\rom");
	const { dialog } = await openInstall(
		{
			files: {
				...files,
				[ENTRY]: { ...(files[ENTRY] as object), status: "incomplete" },
			},
		},
		"Resume download",
	);
	expect(await dialog.findByTitle("D:\\Old\\rom")).toBeTruthy();
});

test("moves a game from another folder into the games folder, and nowhere else", async () => {
	const { screen, user, backend } = await show(
		"/apps/rom/instances/main/settings/instance",
		{ files: romIn("D:\\Old\\rom"), commands: { move_instance: () => true } },
	);
	const folder = await screen.findByTitle("D:\\Old\\rom");
	expect(folder.tagName).toBe("OUTPUT");
	await user.click(
		await screen.findByRole("button", { name: "Move to the Games folder" }),
	);
	await waitFor(() =>
		expect(backend.files.json(ENTRY)).toMatchObject({
			installPath: `${EDEN_GAMES}\\rom\\main`,
		}),
	);
	expect(backend.callsOf("move_instance")).toMatchObject([
		{ installDir: "D:\\Old\\rom", target: `${EDEN_GAMES}\\rom\\main` },
	]);
	await waitFor(() =>
		expect(
			screen.queryByRole("button", { name: "Move to the Games folder" }),
		).toBeNull(),
	);
});

test("still verifies and uninstalls a game in another folder", async () => {
	const { screen, user, backend } = await show(
		"/apps/rom/instances/main/settings/instance",
		{
			files: romIn("D:\\Old\\rom"),
			commands: { uninstall_instance: () => true },
		},
	);
	await user.click(await screen.findByRole("button", { name: "Uninstall" }));
	const dialog = within(await screen.findByRole("dialog"));
	await user.click(dialog.getByRole("button", { name: "Uninstall" }));
	await waitFor(() =>
		expect(backend.callsOf("uninstall_instance")).toMatchObject([
			{ installDir: "D:\\Old\\rom" },
		]),
	);

	const again = await show("/apps/rom/instances/main/settings/instance", {
		files: romIn("D:\\Old\\rom"),
	});
	await again.user.click(
		await again.screen.findByRole("button", { name: "Verify files" }),
	);
	await waitFor(() =>
		expect(again.backend.callsOf("download_file")).toMatchObject([
			{ dir: "D:\\Old\\rom" },
		]),
	);
});

test("imports a game only from the games folder", async () => {
	const { screen, user, backend } = await show(
		"/apps/rom/instances/main/settings/instance",
		{
			files: {
				"D:\\Mine\\game.nsp": "game",
				[`${EDEN_GAMES}\\mine\\game.nsp`]: "game",
			},
		},
	);
	const button = await screen.findByRole("button", {
		name: "Import existing installation",
	});
	await user.click(button);
	await waitFor(() =>
		expect(backend.callsOf("plugin:dialog|message")[0]?.message).toContain(
			EDEN_GAMES,
		),
	);
	expect(backend.files.exists(ENTRY)).toBe(false);

	backend.on("plugin:dialog|open", () => `${EDEN_GAMES}\\mine`);
	await user.click(button);
	await waitFor(() =>
		expect(backend.files.json(ENTRY)).toMatchObject({
			installPath: `${EDEN_GAMES}\\mine`,
		}),
	);
});

test("has no default folder of its own to pick, as other games do", async () => {
	const { screen } = await show("/apps/rom/instances/main/settings/app");
	const folder = await screen.findByTitle(`${EDEN_GAMES}\\rom`);
	expect(folder.tagName).toBe("OUTPUT");

	const plain = await show("/apps/alpha/instances/main/settings/app");
	const button = await plain.screen.findByTitle(`${STORAGE}\\alpha`);
	expect(button.tagName).toBe("BUTTON");
	await plain.user.click(button);
	expect(await plain.screen.findByTitle("D:\\Mine")).toBeTruthy();
});

test("moves games to a new folder, but a tool's only into its games folder", async () => {
	const { screen, user, backend } = await show(
		"/settings/launcher?tab=downloads",
		{
			files: {
				...romIn("E:\\Old\\rom"),
				"C:\\Config\\library\\alpha\\main.json": {
					appId: "alpha",
					instanceId: "main",
					appName: "Alpha",
					os: "windows",
					installPath: "E:\\Old\\alpha",
					status: "installed",
				},
				"E:\\Old\\alpha\\Game.exe": "game",
			},
			commands: { move_instance: () => true },
		},
	);
	await user.click(
		await screen.findByRole("button", { name: "Choose games..." }),
	);
	const dialog = within(
		await screen.findByRole("dialog", { name: "Move installed games" }),
	);
	await user.click(dialog.getByTitle(STORAGE));
	expect(await dialog.findByTitle("D:\\Mine")).toBeTruthy();
	expect(
		dialog.getByText(
			`Goes into its tool's Games folder: ${EDEN_GAMES}\\rom\\main`,
		),
	).toBeTruthy();
	for (const box of await dialog.findAllByRole("checkbox"))
		await user.click(box);
	await user.click(dialog.getByRole("button", { name: "Move 2 games" }));
	await waitFor(() =>
		expect(
			backend
				.callsOf("move_instance")
				.map(({ target }) => target)
				.sort(),
		).toEqual([`${EDEN_GAMES}\\rom\\main`, "D:\\Mine\\alpha\\main"]),
	);
});

/** The registry with tools whose games may be anywhere, all or one. */
const anywhere = (...ids: string[]) => ({
	...registry,
	tools: registry.tools.map((tool) =>
		ids.includes(tool.id) ? { ...tool, gamesFolder: "any" } : tool,
	),
});

test("installs where the user picks when the tool allows any folder", async () => {
	const { dialog, user, backend } = await openInstall({
		registry: anywhere("eden", "other"),
	});
	const folder = () => dialog.getByRole("button", { name: "Install folder" });
	await waitFor(() => expect(folder().title).toBe(`${EDEN_GAMES}\\rom\\main`));
	expect(dialog.queryByRole("link", { name: "Eden settings" })).toBeNull();
	// Until one is picked, it follows the tool
	await user.click(dialog.getByRole("radio", { name: /Other/ }));
	await waitFor(() =>
		expect(folder().title).toBe(`${STORAGE}\\other\\Games\\rom\\main`),
	);
	await user.click(folder());
	await waitFor(() => expect(folder().title).toBe("D:\\Mine"));
	await user.click(dialog.getByRole("radio", { name: /Eden/ }));
	await waitFor(() =>
		expect(
			dialog.getByRole<HTMLInputElement>("radio", { name: /Eden/ }).checked,
		).toBe(true),
	);
	expect(folder().title).toBe("D:\\Mine");
	await user.click(dialog.getByRole("button", { name: "Download" }));
	await waitFor(() =>
		expect(backend.files.json(ENTRY)).toMatchObject({
			installPath: "D:\\Mine",
		}),
	);
});

test("drops a picked folder for a tool that requires its own", async () => {
	const { dialog, user } = await openInstall({ registry: anywhere("eden") });
	await user.click(
		await dialog.findByRole("button", { name: "Install folder" }),
	);
	expect(await dialog.findByTitle("D:\\Mine")).toBeTruthy();
	await user.click(dialog.getByRole("radio", { name: /Other/ }));
	const folder = await dialog.findByTitle(
		`${STORAGE}\\other\\Games\\rom\\main`,
	);
	expect(folder.tagName).toBe("OUTPUT");
});

test("lets an installed game's folder be changed when the tool allows any", async () => {
	const { screen, user, backend } = await show(
		"/apps/rom/instances/main/settings/instance",
		{
			registry: anywhere("eden"),
			files: romIn("D:\\Old\\rom"),
			commands: { move_instance: () => true },
		},
	);
	const folder = await screen.findByTitle("D:\\Old\\rom");
	expect(folder.tagName).toBe("BUTTON");
	expect(
		screen.queryByRole("button", { name: "Move to the Games folder" }),
	).toBeNull();
	await user.click(folder);
	await user.click(await screen.findByRole("button", { name: "Move files" }));
	await waitFor(() =>
		expect(backend.callsOf("move_instance")).toMatchObject([
			{ installDir: "D:\\Old\\rom", target: "D:\\Mine" },
		]),
	);
	await waitFor(() =>
		expect(backend.files.json(ENTRY)).toMatchObject({
			installPath: "D:\\Mine",
		}),
	);
});

test("a tool that isn't installed leads to the games it opens", async () => {
	const { screen, user } = await show("/apps/eden/instances/app", {
		// Enough games for Browse to have filters
		registry: {
			...registry,
			apps: [
				...registry.apps,
				...Array.from({ length: 12 }, (_, index) => ({
					...games.apps[0],
					id: `more-${index}`,
				})),
			],
		},
		files: {
			"C:\\Config\\library\\eden\\settings.json": {
				playtime: { app: { seconds: 2340, launches: 2 } },
			},
		},
	});
	const cards = within(
		await screen.findByRole("region", { name: "About the tool" }),
	);
	// What it was played before stays
	cards.getByRole("button", { name: /^Activity/ });
	expect(screen.queryByText("No games installed for it")).toBeNull();

	await user.click(screen.getByRole("button", { name: "Nintendo Switch" }));
	expect(window.location.pathname).toBe("/browse");
	const platform = await screen.findByRole("combobox", { name: "Platform" });
	expect(platform.textContent).toContain("Nintendo Switch");
});

// Browse has its filters from a screenful of games on
const manyGames = {
	...registry,
	apps: [
		...registry.apps,
		...Array.from({ length: 10 }, (_, index) => ({
			...games.apps[0],
			id: `more${index}`,
			name: `More ${index}`,
		})),
	],
};
const total = manyGames.apps.length;
const allButOne = `${total - 1} of ${total} games`;

test("lists only the games for a PC, and remembers it", async () => {
	const { screen, user, backend } = await show("/browse", {
		registry: manyGames,
	});
	await user.click(await screen.findByRole("combobox", { name: "Platform" }));
	await user.click(await screen.findByRole("option", { name: "PC" }));
	expect(await screen.findByText(allButOne)).toBeTruthy();
	await waitFor(() =>
		expect(backend.preferences.get("browsePlatform")).toBe("pc"),
	);
});

test("starts with the platform picked before", async () => {
	const { screen } = await show("/browse", {
		registry: manyGames,
		preferences: { storage: STORAGE, browsePlatform: "pc" },
	});
	expect(await screen.findByText(allButOne)).toBeTruthy();
});
