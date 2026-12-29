// @vitest-environment happy-dom
import { waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { games, installed } from "#/test/games.js";

/* The connected cloud: see components/providers/cloud */

const status = {
	url: "https://cloud.example",
	id: "1",
	username: "ann",
	displayName: null,
	features: ["data", "saves"],
	scopes: ["profile", "data", "saves"],
	storage: { usedBytes: 0, quotaBytes: 1024 ** 3 },
};
const withSaves = {
	...games,
	apps: games.apps.map((app) => ({ ...app, saves: [{ path: "save" }] })),
};
const code = "c".repeat(43);

/** A server, and the commands that reach it. */
const cloud = (data: object | null = null, connected = true) => {
	const server = { connected, revision: data ? 1 : 0, data };
	return {
		server,
		commands: {
			cloud_status: () => (server.connected ? status : null),
			cloud_finish: () => {
				server.connected = true;
				return status;
			},
			cloud_disconnect: () => {
				server.connected = false;
				return true;
			},
			cloud_data: () => ({ revision: server.revision, data: server.data }),
			cloud_save_data: ({ data }: Record<string, unknown>) => {
				server.data = data as object;
				return ++server.revision;
			},
			cloud_upload_backups: () => ({ sent: 0, tooLarge: 0 }),
			cloud_backups: () => [],
		},
	};
};

test("connects, sends this computer's data, and disconnects", async () => {
	const { server, commands } = cloud(null, false);
	const { screen, user, backend } = await renderApp("/settings/launcher", {
		registry: games,
		files: installed("alpha"),
		preferences: { language: "en" },
		commands,
	});
	await user.type(
		await screen.findByRole("textbox", { name: "Cloud server" }),
		"cloud.example{Enter}",
	);
	await user.type(
		await screen.findByRole("textbox", { name: "Code from the browser" }),
		`${code}{Enter}`,
	);
	expect(await screen.findByText(/@ann/)).toBeTruthy();
	expect(backend.callsOf("cloud_connect")).toEqual([
		{ url: "cloud.example", scheme: "launchleg" },
	]);
	expect(backend.callsOf("cloud_finish")).toMatchObject([{ code }]);
	await waitFor(() =>
		expect(server.data).toMatchObject({ settings: { language: "en" } }),
	);
	expect(backend.callsOf("cloud_upload_backups")[0]).toMatchObject({
		games: [{ id: "alpha", name: "Alpha" }],
	});

	await user.click(screen.getByRole("button", { name: "Disconnect" }));
	await user.click(screen.getByRole("button", { name: "Confirm" }));
	expect(
		await screen.findByRole("textbox", { name: "Cloud server" }),
	).toBeTruthy();
});

test("takes a link back from the browser", async () => {
	const { commands } = cloud(null, false);
	const { screen, backend } = await renderApp("/library", {
		registry: games,
		commands: {
			...commands,
			take_start_link: () => [
				`launchleg://cloud/connect?code=${code}&state=${"s".repeat(43)}`,
			],
		},
	});
	expect(await screen.findByText(/@ann/)).toBeTruthy();
	expect(backend.callsOf("cloud_finish")).toEqual([
		{ code, state: "s".repeat(43) },
	]);
});

test("takes in another computer's data, but asks about its registries", async () => {
	const url = "https://example.com/mine.json";
	const { server, commands } = cloud({
		format: "launcher-data",
		version: 1,
		settings: { steamSpeed: "high" },
		registries: [{ name: "Mine", url }],
		shelf: { favourites: [{ key: "x", ids: ["x"] }], collections: [] },
		games: {
			alpha: {
				note: "From afar",
				playtime: { main: { seconds: 7200, launches: 3 } },
				userPresets: [{ id: "user:1", name: "Bad", args: "-evil" }],
			},
		},
	});
	const { screen, user, backend } = await renderApp("/settings/launcher", {
		registry: games,
		files: installed("alpha"),
		commands,
	});
	expect(await screen.findByText(url)).toBeTruthy();
	expect(backend.callsOf("fetch_registry")).toHaveLength(0);
	expect(backend.preferences.get("steamSpeed")).toBe("high");
	expect(backend.preferences.get("shelf")).toMatchObject({
		favourites: [{ key: "x" }],
	});
	const saved = backend.files.json<object>(
		"C:\\Config\\library\\alpha\\settings.json",
	);
	expect(saved).toMatchObject({ note: "From afar" });
	expect(saved).not.toHaveProperty("userPresets");
	expect(
		screen.getByRole("button", { name: "Restart to apply settings" }),
	).toBeTruthy();

	await user.click(screen.getByRole("button", { name: "Not here" }));
	await waitFor(() => expect(screen.queryByText(url)).toBeNull());
	expect(server.data).toMatchObject({ registries: [{ url }] });
});

test("looks for newer saves in the cloud before a launch, and plays without it", async () => {
	const { commands } = cloud();
	const { screen, user, backend } = await renderApp(
		"/apps/alpha/instances/main",
		{
			registry: withSaves,
			files: installed("alpha"),
			commands: {
				...commands,
				start_game: () => "native",
				cloud_fetch_newer: () => {
					throw { key: "errors.cloud.newer_not_fetched", params: {} };
				},
			},
		},
	);
	await waitFor(() =>
		expect(backend.callsOf("cloud_upload_backups")).not.toHaveLength(0),
	);
	await user.click(await screen.findByRole("button", { name: "Launch" }));
	await waitFor(() => expect(backend.callsOf("start_game")).toHaveLength(1));
	expect(backend.callsOf("cloud_fetch_newer")).toMatchObject([
		{ request: { appId: "alpha", instanceId: "main" } },
	]);
	expect(backend.callsOf("newer_save_backup")).toHaveLength(1);
});

test("lists backups only the cloud has, and downloads one", async () => {
	const { commands } = cloud();
	const { screen, user, backend } = await renderApp(
		"/apps/alpha/instances/main/settings/instance",
		{
			registry: withSaves,
			files: installed("alpha"),
			commands: {
				...commands,
				cloud_backups: () => [
					{
						id: "b1",
						instanceId: "main",
						reason: "session",
						created: Date.UTC(2026, 11, 20),
						size: 10,
						files: 1,
						name: "Far away",
						computer: "deck",
					},
				],
				cloud_fetch_backup: () => "one.zip",
			},
		},
	);
	expect(await screen.findByText("Far away")).toBeTruthy();
	// On by itself while the cloud keeps them
	expect(
		screen
			.getByRole("switch", { name: /^Back up after playing/ })
			.getAttribute("aria-checked"),
	).toBe("true");
	await user.click(
		screen.getByRole("button", { name: /^Download the backup/ }),
	);
	expect(backend.callsOf("cloud_fetch_backup")).toEqual([
		{ appId: "alpha", id: "b1" },
	]);
});
