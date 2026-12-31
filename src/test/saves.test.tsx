// @vitest-environment happy-dom
import { waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { games, installed } from "#/test/games.js";

test("names a save backup and locks it", async () => {
	const backup = {
		file: "one.zip",
		instanceId: "main",
		reason: "manual",
		created: Date.UTC(2026, 11, 20),
		size: 10,
		files: 1,
		unchanged: false,
		name: "",
		locked: false,
	};
	const { screen, user, backend } = await renderApp(
		"/apps/alpha/instances/main/settings/instance",
		{
			registry: games,
			files: installed("alpha"),
			commands: {
				list_save_backups: () => [{ ...backup }],
				label_save_backup: ({ name, locked }) => {
					Object.assign(backup, { name, locked });
				},
			},
		},
	);
	await user.click(await screen.findByRole("button", { name: /^Name of the/ }));
	await user.type(
		screen.getByRole("textbox", { name: /^Name of the/ }),
		" Before the boss {Enter}",
	);
	await screen.findByText("Before the boss");
	await user.click(screen.getByRole("button", { name: /^Lock the backup/ }));
	await waitFor(() =>
		expect(
			screen
				.getByRole("button", { name: /^Lock the backup/ })
				.getAttribute("aria-pressed"),
		).toBe("true"),
	);
	expect(backend.callsOf("label_save_backup").at(-1)).toEqual({
		appId: "alpha",
		file: "one.zip",
		name: "Before the boss",
		locked: true,
	});
});

test("finds a folder for the saves, and uses it once picked", async () => {
	const folder = "C:\\Users\\player\\Documents\\My Games\\Alpha";
	const { screen, user, backend } = await renderApp(
		"/apps/alpha/instances/main/settings/instance",
		{
			registry: games,
			files: installed("alpha", { executable: "bin\\Alpha-Win64.exe" }),
			commands: {
				guess_saves: () => [
					{ folder, files: 2, bytes: 2048, modified: Date.UTC(2026, 11, 20) },
				],
				find_saves: () => ({ files: 2, bytes: 2048, folders: [folder] }),
			},
		},
	);
	await user.click(await screen.findByRole("button", { name: "Find folder" }));
	expect(backend.callsOf("guess_saves").at(-1)).toMatchObject({
		request: { installDir: "C:\\Games\\alpha\\main", saves: [] },
		names: ["Alpha", "Alpha-Win64"],
	});
	expect(backend.callsOf("find_saves")).toHaveLength(0);
	await user.click(
		await screen.findByRole("button", { name: `Use ${folder}` }),
	);
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "Find folder" })).toBeNull(),
	);
	expect(backend.callsOf("find_saves")[0]?.request).toMatchObject({ folder });
});

test("asks before playing over another computer's newer saves", async () => {
	const { screen, user, backend } = await renderApp(
		"/apps/alpha/instances/main",
		{
			registry: {
				...games,
				apps: games.apps.map((app) => ({ ...app, saves: [{ path: "save" }] })),
			},
			files: installed("alpha"),
			commands: {
				start_game: () => "native",
				newer_save_backup: () => ({
					file: "deck.zip",
					instanceId: "main",
					reason: "session",
					created: Date.UTC(2026, 11, 20),
					saved: Date.UTC(2026, 11, 20),
					size: 10,
					files: 1,
					unchanged: false,
					name: "",
					locked: false,
					computer: "deck",
				}),
			},
		},
	);
	const launch = await screen.findByRole("button", { name: "Launch" });
	await user.click(launch);
	expect(await screen.findByText(/made on deck/)).toBeTruthy();
	// Closed: nothing starts, nothing is restored
	await user.click(screen.getByRole("button", { name: "Close" }));
	await waitFor(() => expect(launch).toHaveProperty("disabled", false));
	expect(backend.callsOf("start_game")).toHaveLength(0);
	expect(backend.callsOf("restore_saves")).toHaveLength(0);

	await user.click(launch);
	await user.click(
		await screen.findByRole("button", { name: "Restore and play" }),
	);
	await waitFor(() => expect(backend.callsOf("start_game")).toHaveLength(1));
	expect(backend.callsOf("restore_saves")).toMatchObject([
		{ file: "deck.zip" },
	]);
});

test("backs up only the files the player chose in their folder", async () => {
	const folder = "C:\\Saves\\Alpha";
	const { screen, user, backend } = await renderApp(
		"/apps/alpha/instances/main/settings/instance",
		{
			registry: games,
			files: installed("alpha"),
			commands: {
				guess_saves: () => [{ folder, files: 9, bytes: 9, modified: 0 }],
				find_saves: () => ({ files: 1, bytes: 1024, folders: [folder] }),
				list_save_folder: ({ path }) =>
					path === "slots"
						? [{ name: "1.dat", folder: false, size: 10 }]
						: [
								{ name: "slots", folder: true, size: null },
								{ name: "save.dat", folder: false, size: 10 },
								{ name: "config.ini", folder: false, size: 10 },
							],
			},
		},
	);
	const files = () =>
		(
			backend.callsOf("find_saves").at(-1)?.request as
				| { files?: string[] }
				| undefined
		)?.files;
	await user.click(await screen.findByRole("button", { name: "Find folder" }));
	await user.click(
		await screen.findByRole("button", { name: `Use ${folder}` }),
	);
	await user.click(
		await screen.findByRole("switch", { name: "Back up only some files" }),
	);
	await user.click(await screen.findByRole("checkbox", { name: "save.dat" }));
	await waitFor(() => expect(files()).toEqual(["/save.dat"]));

	await user.click(
		screen.getByRole("button", { name: "Show what's in slots" }),
	);
	await user.click(await screen.findByRole("checkbox", { name: "1.dat" }));
	await waitFor(() => expect(files()).toEqual(["/save.dat", "/slots/1.dat"]));

	await user.type(
		screen.getByRole("textbox", { name: "Also files named" }),
		"*.sav{Enter}",
	);
	await waitFor(() =>
		expect(files()).toEqual(["/save.dat", "/slots/1.dat", "*.sav"]),
	);
	await user.click(
		screen.getByRole("switch", { name: "Back up only some files" }),
	);
	await waitFor(() => expect(files()).toBeUndefined());
});
