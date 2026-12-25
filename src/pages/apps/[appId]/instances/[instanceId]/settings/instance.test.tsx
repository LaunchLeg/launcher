// @vitest-environment happy-dom
import { act, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import type { BackendOptions } from "#/test/backend.js";
import { folderOf, games, installed } from "#/test/games.js";

const ENTRY = "C:\\Config\\library\\alpha\\main.json";
const PAGE = "/apps/alpha/instances/main";

const show = (options: BackendOptions = {}) =>
	renderApp(`${PAGE}/settings/instance`, {
		registry: games,
		files: installed("alpha"),
		...options,
	});

afterEach(() => vi.unstubAllGlobals());

test("saves launch arguments once they are applied", async () => {
	const { screen, user, backend } = await show();
	const args = await screen.findByRole("textbox", {
		name: "Launch arguments",
	});
	await user.type(args, "-windowed -width 800{Enter}");
	expect(screen.getByText("1 change not applied yet")).toBeTruthy();
	expect(backend.files.json(ENTRY)).not.toHaveProperty("launchArgs");
	await user.click(screen.getByRole("button", { name: "Apply changes" }));
	await waitFor(() =>
		expect(backend.files.json(ENTRY)).toMatchObject({
			launchArgs: "-windowed -width 800",
			argsMode: "append",
		}),
	);
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "Apply changes" })).toBeNull(),
	);
	expect(screen.getByRole("button", { name: "Remove -windowed" })).toBeTruthy();
});

test("discards what was not applied", async () => {
	const { screen, user, backend } = await show();
	await user.type(
		await screen.findByRole("textbox", {
			name: "Launch arguments",
		}),
		"-windowed{Enter}",
	);
	await user.click(screen.getByRole("button", { name: "Discard" }));
	expect(screen.queryByRole("button", { name: "Remove -windowed" })).toBeNull();
	expect(backend.files.json(ENTRY)).not.toHaveProperty("launchArgs");
});

test("hides the game at once", async () => {
	const { screen, user, backend } = await show();
	await user.click(
		await screen.findByRole("switch", { name: "Hide in sidebar" }),
	);
	await waitFor(() =>
		expect(backend.files.json(ENTRY)).toMatchObject({ hidden: true }),
	);
	expect(screen.queryByRole("button", { name: "Apply changes" })).toBeNull();
});

test("moves the files along to a new folder", async () => {
	const { screen, user, backend } = await show({
		commands: {
			"plugin:dialog|open": () => "D:\\Games",
			move_instance: () => true,
		},
	});
	await user.click(await screen.findByTitle(folderOf("alpha")));
	const dialog = await screen.findByRole("dialog", {
		name: "Change the folder of Alpha",
	});
	expect(within(dialog).getByText("D:\\Games")).toBeTruthy();
	await user.click(within(dialog).getByRole("button", { name: "Move files" }));
	await waitFor(() =>
		expect(backend.files.json(ENTRY)).toMatchObject({
			installPath: "D:\\Games",
		}),
	);
	expect(backend.callsOf("move_instance")).toMatchObject([
		{ installDir: folderOf("alpha"), target: "D:\\Games" },
	]);
});

test("gives the game a folder of its own where others are", async () => {
	const { screen, user } = await show({
		files: { ...installed("alpha"), "D:\\Games\\other.txt": "other" },
		commands: { "plugin:dialog|open": () => "D:\\Games" },
	});
	await user.click(await screen.findByTitle(folderOf("alpha")));
	const dialog = await screen.findByRole("dialog", {
		name: "Change the folder of Alpha",
	});
	expect(within(dialog).getByText("D:\\Games\\alpha\\main")).toBeTruthy();
});

test("only changes the folder, once it is applied", async () => {
	const { screen, user, backend } = await show({
		commands: { "plugin:dialog|open": () => "D:\\Games" },
	});
	await user.click(await screen.findByTitle(folderOf("alpha")));
	await user.click(
		await screen.findByRole("radio", { name: /^Only change the folder/ }),
	);
	await user.click(screen.getByRole("button", { name: "Change folder" }));
	expect(await screen.findByTitle("D:\\Games")).toBeTruthy();
	// They act on the folder in use
	for (const name of ["Verify files", "Uninstall"])
		expect(
			(screen.getByRole("button", { name }) as HTMLButtonElement).disabled,
		).toBe(true);
	expect(backend.files.json(ENTRY)).toMatchObject({
		installPath: folderOf("alpha"),
	});
	await user.click(screen.getByRole("button", { name: "Apply changes" }));
	await waitFor(() =>
		expect(backend.files.json(ENTRY)).toMatchObject({
			installPath: "D:\\Games",
		}),
	);
	expect(backend.callsOf("move_instance")).toEqual([]);
});

test("takes a folder that has the game without asking", async () => {
	const { screen, user } = await show({
		files: { ...installed("alpha"), "D:\\Alpha\\Game.exe": "game" },
		commands: { "plugin:dialog|open": () => "D:\\Alpha" },
	});
	await user.click(await screen.findByTitle(folderOf("alpha")));
	expect(await screen.findByTitle("D:\\Alpha")).toBeTruthy();
	expect(
		screen.queryByRole("dialog", { name: "Change the folder of Alpha" }),
	).toBeNull();
});

test("verifies the files and shows the game's page", async () => {
	const { screen, user, backend } = await show();
	await user.click(await screen.findByRole("button", { name: "Verify files" }));
	await waitFor(() => expect(window.location.pathname).toBe(PAGE));
	await waitFor(() =>
		expect(backend.callsOf("download_file")).toMatchObject([
			{
				dir: folderOf("alpha"),
				url: "https://files.example.com/alpha/Game.exe",
			},
		]),
	);
});

test("uninstalls once it is confirmed", async () => {
	const { screen, user, backend } = await show({
		commands: { uninstall_instance: () => true },
	});
	await user.click(await screen.findByRole("button", { name: "Uninstall" }));
	expect(screen.getByText("Remove all files?")).toBeTruthy();
	await user.click(screen.getByRole("button", { name: "Cancel" }));
	expect(backend.callsOf("uninstall_instance")).toEqual([]);

	await user.click(screen.getByRole("button", { name: "Uninstall" }));
	await user.click(screen.getByRole("button", { name: "Confirm" }));
	await waitFor(() => expect(window.location.pathname).toBe(PAGE));
	expect(backend.files.exists(ENTRY)).toBe(false);
	expect(backend.callsOf("uninstall_instance")).toMatchObject([
		{ installDir: folderOf("alpha"), executable: "Game.exe", force: false },
	]);
});

test("asks about one game only, not the next one opened", async () => {
	const { screen, user, backend } = await show({
		files: { ...installed("alpha"), ...installed("beta") },
	});
	await user.click(await screen.findByRole("button", { name: "Uninstall" }));
	expect(screen.getByText("Remove all files?")).toBeTruthy();
	act(() =>
		window.history.pushState(
			null,
			"",
			"/apps/beta/instances/main/settings/instance",
		),
	);
	expect(await screen.findByTitle(folderOf("beta"))).toBeTruthy();
	expect(screen.queryByText("Remove all files?")).toBeNull();
	expect(backend.callsOf("uninstall_instance")).toEqual([]);
});

test("asks again before deleting a folder without the game", async () => {
	const { screen, user, backend } = await show({
		commands: {
			uninstall_instance: ({ force }) => {
				if (!force)
					throw { key: "errors.launcher.uninstall_not_game", values: {} };
				return true;
			},
		},
	});
	await user.click(await screen.findByRole("button", { name: "Uninstall" }));
	await user.click(screen.getByRole("button", { name: "Confirm" }));
	expect(await screen.findByText(/^The game isn't in/)).toBeTruthy();
	expect(backend.files.exists(ENTRY)).toBe(true);
	await user.click(screen.getByRole("button", { name: "Confirm" }));
	await waitFor(() => expect(backend.files.exists(ENTRY)).toBe(false));
	expect(
		backend.callsOf("uninstall_instance").map(({ force }) => force),
	).toEqual([false, true]);
});

test("keeps the game when its files could not be deleted", async () => {
	const { screen, user, backend } = await show({
		commands: {
			uninstall_instance: () => {
				throw { key: "errors.launcher.uninstall_failed", values: {} };
			},
		},
	});
	await user.click(await screen.findByRole("button", { name: "Uninstall" }));
	await user.click(screen.getByRole("button", { name: "Confirm" }));
	expect(await screen.findByRole("button", { name: "Uninstall" })).toBeTruthy();
	expect(backend.callsOf("plugin:dialog|message")).toHaveLength(1);
	expect(backend.files.exists(ENTRY)).toBe(true);
});

test("adds, updates and removes a shortcut", async () => {
	// No picture loads here, so none is waited for
	vi.stubGlobal(
		"Image",
		class {
			onerror?: () => void;
			set src(_: string) {
				queueMicrotask(() => this.onerror?.());
			}
		},
	);
	let places: string[] = [];
	const { screen, user, backend } = await show({
		commands: {
			shortcut_places: () => places,
			create_shortcuts: (args) => {
				places = args.places as string[];
			},
			remove_shortcuts: () => {
				places = [];
			},
		},
	});
	const [desktop] = await screen.findAllByRole("button", { name: "Add" });
	await user.click(desktop as HTMLElement);
	await user.click(await screen.findByRole("button", { name: "Remove" }));
	await waitFor(() =>
		expect(screen.getAllByRole("button", { name: "Add" })).toHaveLength(2),
	);
	expect(backend.callsOf("create_shortcuts")).toMatchObject([
		{ places: ["desktop"], shortcut: { appId: "alpha", name: "Alpha (Main)" } },
	]);
	expect(backend.callsOf("remove_shortcuts")).toMatchObject([
		{ places: ["desktop"] },
	]);
});

test("offers Steam where it is used", async () => {
	const { screen, user, backend } = await show({
		commands: {
			steam_shortcuts_ready: () => true,
			shortcut_places: () => ["steam"],
			remove_shortcuts: () => null,
		},
	});
	expect(await screen.findByText("Steam library")).toBeTruthy();
	await user.click(await screen.findByRole("button", { name: "Remove" }));
	await waitFor(() =>
		expect(backend.callsOf("remove_shortcuts")).toMatchObject([
			{ places: ["steam"] },
		]),
	);
});

test("imports an installation the library doesn't have", async () => {
	const { screen, user, backend } = await show({
		files: { "D:\\Alpha\\Game.exe": "game" },
		commands: { "plugin:dialog|open": () => "D:\\Alpha" },
	});
	await user.click(
		await screen.findByRole("button", { name: "Import existing installation" }),
	);
	// Checked against the registry right away
	await waitFor(() =>
		expect(backend.callsOf("download_file")).toMatchObject([
			{ dir: "D:\\Alpha" },
		]),
	);
	expect(backend.files.json(ENTRY)).toMatchObject({
		installPath: "D:\\Alpha",
		os: "windows",
	});
});

test("downloads the files again with another choice, once confirmed", async () => {
	const [alpha] = games.apps;
	const option = (id: string, name: string) => ({
		id,
		name,
		tasks: [
			{
				type: "download",
				source: "https",
				url: `https://${id}.example.com/Game.exe`,
				path: "Game.exe",
			},
		],
	});
	const { screen, user, backend } = await show({
		registry: {
			...games,
			apps: [
				{
					...alpha,
					instances: [
						{
							version: "main",
							name: "Main",
							tasks: [
								{
									type: "choice",
									id: "mirror",
									name: "Mirror",
									options: [option("one", "One"), option("two", "Two")],
								},
							],
						},
					],
				},
			],
		},
	});
	await user.click(await screen.findByRole("combobox", { name: "Mirror" }));
	await user.click(await screen.findByRole("option", { name: "Two" }));
	expect(screen.getByText(/^Switch to Two/)).toBeTruthy();
	expect(backend.files.json(ENTRY)).not.toHaveProperty("choices");
	await user.click(screen.getByRole("button", { name: "Confirm" }));
	await waitFor(() =>
		expect(backend.callsOf("download_file")).toMatchObject([
			{ url: "https://two.example.com/Game.exe" },
		]),
	);
	expect(backend.files.json(ENTRY)).toMatchObject({
		choices: { mirror: "two" },
	});
});

test("picks the file to start where the registry names none", async () => {
	const [alpha] = games.apps;
	const { screen, user, backend } = await show({
		registry: { ...games, apps: [{ ...alpha, launch: undefined }] },
		commands: {
			find_executables: () => [
				{ path: "Game.exe", size: 2048 },
				{ path: "Editor.exe", size: 1024 },
			],
			"plugin:dialog|open": () => "C:\\Windows\\notepad.exe",
		},
	});
	// One outside the game's folder is refused
	await user.click(await screen.findByRole("button", { name: "Choose..." }));
	await waitFor(() =>
		expect(backend.callsOf("plugin:dialog|message")).toHaveLength(1),
	);
	await user.click(screen.getByRole("combobox", { name: "File to start" }));
	await user.click(await screen.findByRole("option", { name: /^Editor/ }));
	await user.click(screen.getByRole("button", { name: "Apply changes" }));
	await waitFor(() =>
		expect(backend.files.json(ENTRY)).toMatchObject({
			executable: "Editor.exe",
		}),
	);
});

test("has the Proton settings of a Windows game on Linux", async () => {
	const { screen, user, backend } = await show({ os: "linux" });
	await user.click(
		await screen.findByRole("switch", { name: "Proton debug log" }),
	);
	await waitFor(() =>
		expect(backend.files.json(ENTRY)).toMatchObject({ protonLog: true }),
	);
	await user.type(
		screen.getByRole("textbox", { name: "Wrapper command" }),
		"mangohud",
	);
	await user.click(screen.getByRole("button", { name: "Apply changes" }));
	await waitFor(() =>
		expect(backend.files.json(ENTRY)).toMatchObject({ wrapper: "mangohud" }),
	);
	expect(screen.getByRole("combobox", { name: "Proton" })).toBeTruthy();
	expect(screen.getByRole("button", { name: "Reset prefix" })).toBeTruthy();
	expect(
		screen.queryByRole("combobox", { name: "Steam Linux Runtime" }),
	).toBeNull();
});

test("goes from the files to uninstalling, with the size on disk", async () => {
	const { screen } = await show({
		commands: {
			folder_sizes: ({ dirs }) => (dirs as string[]).map(() => 3 * 1024 ** 3),
		},
	});
	await screen.findByText("3.00 GB");
	const main = within(screen.getByRole("main"));
	expect(
		main
			.getAllByRole("heading", { level: 2 })
			.map((heading) => heading.textContent)
			.filter((title) =>
				[
					"Files",
					"Saves",
					"Shortcuts and sidebar",
					"Launch options",
					"Uninstalling",
				].includes(title ?? ""),
			),
	).toEqual([
		"Files",
		"Saves",
		"Shortcuts and sidebar",
		"Launch options",
		"Uninstalling",
	]);
});

test("the sidebar names the game, and the launcher's settings as such", async () => {
	const { screen, user } = await show();
	const nav = within(
		await screen.findByRole("navigation", {
			name: "Settings sections",
		}),
	);
	const back = nav.getByRole("link");
	expect(back.textContent).toMatch(/^Alpha.*Version main$/);
	// No mods to count
	expect(nav.getByRole("button", { name: /^Mods/ }).textContent).toBe("Mods");
	await user.click(nav.getByRole("button", { name: "Launcher settings" }));
	await screen.findByRole("heading", { level: 1, name: "Launcher settings" });
});

test("finds a setting by its name or description", async () => {
	const { screen, user } = await show();
	await screen.findByRole("switch", { name: "Hide in sidebar" });
	const search = await screen.findByRole("searchbox", {
		name: "Search settings",
	});
	await user.type(search, "sidebar");
	const results = within(screen.getByRole("list", { name: "Search settings" }));
	expect(results.getAllByRole("button")[0].textContent).toBe(
		"Hide in sidebarShortcuts and sidebar",
	);
	await user.keyboard("{Enter}");
	expect(document.activeElement).toBe(
		screen.getByRole("switch", { name: "Hide in sidebar" }),
	);
	expect(screen.queryByRole("list", { name: "Search settings" })).toBeNull();

	await user.type(search, "nothing like it");
	screen.getByText("No settings match “nothing like it”");
	await user.keyboard("{Escape}");
	expect((search as HTMLInputElement).value).toBe("");
});
