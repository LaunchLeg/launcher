// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import { folderOf, games, installed } from "#/test/games.js";

/* An installed version its game no longer lists: see lib/library/unlisted */

const [alpha] = games.apps;
const version = (name: string) => ({
	...alpha.instances[0],
	version: name,
	name: `Alpha ${name}`,
});
const registry = (...versions: string[]) => ({
	...games,
	apps: [{ ...alpha, instances: versions.map(version) }],
});
const PATH = "/apps/alpha/instances/main";
const entryFile = (id: string) => `C:\\Config\\library\\alpha\\${id}.json`;

afterEach(() => {
	vi.restoreAllMocks();
});

test("it still starts, and can't be verified", async () => {
	const app = await renderApp(PATH, {
		registry: registry("2.0"),
		files: installed("alpha", { startFile: "Game.exe" }),
	});
	await app.screen.findByText(/This version is no longer listed/);
	await app.user.click(app.screen.getByRole("button", { name: "Launch" }));
	await waitFor(() =>
		expect(app.backend.callsOf("start_game")).toHaveLength(1),
	);
	expect(app.backend.callsOf("download_file")).toHaveLength(0);

	const settings = await renderApp(`${PATH}/settings/instance`, {
		registry: registry("2.0"),
		files: installed("alpha"),
	});
	const verify = await settings.screen.findByRole("button", {
		name: /Verify/,
	});
	expect((verify as HTMLButtonElement).disabled).toBe(true);
});

test("the listed version goes into its folder, once asked", async () => {
	const app = await renderApp(PATH, {
		registry: registry("2.0"),
		files: {
			...installed("alpha"),
			"C:\\Games\\alpha\\2.0\\other.txt": "theirs",
		},
	});
	await app.user.click(
		await app.screen.findByRole("button", { name: "Update to 2.0" }),
	);
	const dialog = await app.screen.findByRole("dialog");
	expect(within(dialog).getByText(folderOf("alpha"))).toBeTruthy();
	expect(app.backend.callsOf("download_file")).toHaveLength(0);
	await app.user.click(
		within(dialog).getByRole("button", { name: "Update to 2.0" }),
	);
	await waitFor(() =>
		expect(app.backend.files.json(entryFile("2.0"))).toMatchObject({
			status: "installed",
			installPath: folderOf("alpha"),
		}),
	);
	expect(app.backend.files.exists(entryFile("main"))).toBe(false);
	expect(app.backend.files.read("C:\\Games\\alpha\\2.0\\other.txt")).toBe(
		"theirs",
	);
	await waitFor(() =>
		expect(window.location.pathname).toBe("/apps/alpha/instances/2.0"),
	);
});

test("with several listed, the player picks", async () => {
	const app = await renderApp(PATH, {
		registry: registry("3.0", "2.0"),
		files: installed("alpha"),
	});
	await app.user.click(
		await app.screen.findByRole("button", { name: "Update" }),
	);
	const dialog = await app.screen.findByRole("dialog");
	const confirm = within(dialog).getByRole("button", { name: "Update" });
	expect((confirm as HTMLButtonElement).disabled).toBe(true);
	await app.user.click(within(dialog).getByRole("radio", { name: /2\.0/ }));
	expect(
		within(dialog).getByRole("button", { name: "Update to 2.0" }),
	).toBeTruthy();
});

test("a dead link says so and leaves the installed version", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const app = await renderApp(PATH, {
		registry: registry("2.0"),
		files: installed("alpha"),
		commands: {
			download_file: () => {
				throw { key: "errors.download.not_found", params: {} };
			},
		},
	});
	const messages = () =>
		JSON.stringify(app.backend.callsOf("plugin:dialog|message"));
	await app.user.click(
		await app.screen.findByRole("button", { name: "Update to 2.0" }),
	);
	const dialog = await app.screen.findByRole("dialog");
	await app.user.click(
		within(dialog).getByRole("button", { name: "Update to 2.0" }),
	);
	await waitFor(() => expect(messages()).toContain("stays as it was"));
	expect(app.backend.files.json(entryFile("main"))).toMatchObject({
		status: "installed",
		installPath: folderOf("alpha"),
	});
	expect(app.backend.files.exists(entryFile("2.0"))).toBe(false);
	await waitFor(() => expect(window.location.pathname).toBe(PATH));
	await app.screen.findByRole("button", { name: "Launch" });
});

test("the library marks a game with a newer version", async () => {
	const older = await renderApp("/library", {
		registry: registry("2.0", "main"),
		files: installed("alpha"),
	});
	await older.screen.findByText("Newer version available");

	const current = await renderApp("/library", {
		registry: registry("main", "1.0"),
		files: installed("alpha"),
	});
	await current.screen.findAllByText("Alpha");
	expect(current.screen.queryByText("Newer version available")).toBeNull();
});
