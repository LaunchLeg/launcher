// @vitest-environment happy-dom
import { act, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import { games, installed } from "#/test/games.js";

/* What happens when newer files of a game are out: see providers/updates */

const NEW = "a".repeat(64);
const OLD = "b".repeat(64);
const [alpha] = games.apps;

const registry = {
	...games,
	apps: [
		{
			...alpha,
			news: [
				{ title: "Hello", date: "2026-12-01" },
				{
					title: "Faster loading",
					date: "2026-12-02",
					version: "1.1",
					text: "And fewer bugs",
				},
			],
			instances: [
				{
					version: "main",
					tasks: [{ ...alpha.instances[0].tasks[0], checksum: NEW }],
				},
			],
		},
	],
};
const url = "https://files.example.com/alpha/Game.exe";

afterEach(() => {
	vi.restoreAllMocks();
});

const show = async (
	path: string,
	{ updates, gameUpdates }: { updates?: string; gameUpdates?: string } = {},
) => {
	let see: (keys: string[]) => void = () => {};
	const app = await renderApp(path, {
		registry,
		preferences: { gameUpdates },
		files: installed("alpha", { checksums: { [url]: OLD }, updates }),
		commands: {
			download_file: () => NEW,
			watch_games: (args) => {
				see = (args.channel as { onmessage: typeof see }).onmessage;
			},
		},
	});
	return {
		...app,
		downloads: () => app.backend.callsOf("download_file").length,
		see: (keys: string[]) => act(async () => see(keys)),
	};
};
const openUpdates = async ({
	screen,
	user,
}: Awaited<ReturnType<typeof show>>) =>
	user.click(await screen.findByRole("tab", { name: /^Updates/ }));
// Long enough for what must not happen to have happened
const settle = () =>
	act(() => new Promise((resolve) => setTimeout(resolve, 300)));

test("an update is only shown, with what is new in it", async () => {
	const app = await show("/settings/downloads");
	await openUpdates(app);
	await app.user.click(
		await app.screen.findByRole("button", { name: "What's new" }),
	);
	expect(app.screen.getByText("Faster loading")).toBeTruthy();
	expect(app.screen.queryByText("Hello")).toBeNull();
	await settle();
	expect(app.downloads()).toBe(0);
});

test("an automatic one downloads on its own, after the game", async () => {
	const app = await show("/settings/downloads", { gameUpdates: "auto" });
	await waitFor(() => expect(app.downloads()).toBe(1));
	await openUpdates(app);
	await app.screen.findByText("Your games are up to date.");

	const second = await show("/settings/downloads", { updates: "auto" });
	await waitFor(() => expect(second.downloads()).toBe(1));
});

test("a game set to never shows no update", async () => {
	const app = await show("/settings/downloads", {
		gameUpdates: "auto",
		updates: "never",
	});
	await openUpdates(app);
	await app.screen.findByText("Your games are up to date.");
	await settle();
	expect(app.downloads()).toBe(0);
});

test("Launch starts the game as it is, and can update it first", async () => {
	const path = "/apps/alpha/instances/main";
	const app = await show(path);
	await app.screen.findByRole("button", { name: "Update" });
	await app.user.click(app.screen.getByRole("button", { name: "Launch" }));
	await waitFor(() =>
		expect(app.backend.callsOf("start_game")).toHaveLength(1),
	);
	expect(app.downloads()).toBe(0);

	const other = await show(path);
	await other.user.click(
		await other.screen.findByRole("button", { name: "More ways to launch" }),
	);
	await other.user.click(
		await other.screen.findByRole("menuitem", { name: "Update and launch" }),
	);
	await waitFor(() =>
		expect(other.backend.callsOf("start_game")).toHaveLength(1),
	);
	expect(other.downloads()).toBe(1);
});

test("Launch starts the game after its update failed to download", async () => {
	vi.spyOn(console, "error").mockImplementation(() => {});
	const [app] = registry.apps;
	const [instance] = app.instances;
	const patched = {
		...registry,
		apps: [
			{
				...app,
				instances: [
					{
						...instance,
						tasks: [
							...instance.tasks,
							{
								type: "patch",
								kind: "ini",
								file: "game.ini",
								set: [{ path: ["a"], value: 1 }],
							},
						],
					},
				],
			},
		],
	};
	const { screen, user, backend } = await renderApp(
		"/apps/alpha/instances/main",
		{
			registry: patched,
			files: installed("alpha", { checksums: { [url]: OLD } }),
			commands: {
				download_file: () => {
					throw { key: "errors.download.http_failed" };
				},
			},
		},
	);
	await user.click(await screen.findByRole("button", { name: "Update" }));
	await screen.findByRole("button", { name: "Retry" });
	await user.click(screen.getByRole("button", { name: "Launch" }));
	await waitFor(() => expect(backend.callsOf("start_game")).toHaveLength(1));
	expect(backend.callsOf("download_file")).toHaveLength(1);
});

test("the game's own settings say what happens", async () => {
	const app = await show("/apps/alpha/instances/main/settings");
	await app.user.click(
		await app.screen.findByRole("combobox", { name: "Updates" }),
	);
	await app.user.click(app.screen.getByRole("option", { name: "Never" }));
	await waitFor(() =>
		expect(
			app.backend.files.json("C:\\Config\\library\\alpha\\main.json"),
		).toMatchObject({ updates: "never" }),
	);
});
