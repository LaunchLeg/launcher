// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import type { BackendOptions } from "#/test/backend.js";
import { games, torrentGames } from "#/test/games.js";

const TORRENT = "How torrents work";
const PAGE = "How assisted downloads work";
const STEAM = "How Steam sign-in works";
const SIGN_IN = "Sign in to Steam";

const pageGames = {
	...games,
	apps: [
		{
			...games.apps[0],
			instances: [
				{
					version: "main",
					name: "Main",
					tasks: [
						{
							type: "download",
							source: "page",
							url: "https://host.example.com/f/1",
							path: "Game.exe",
						},
					],
				},
			],
		},
	],
};

const steamGames = {
	...games,
	apps: [
		{
			...games.apps[0],
			instances: [
				{
					version: "main",
					name: "Main",
					tasks: [
						{
							type: "download",
							source: "steam",
							appId: 10,
							depotId: 11,
							manifestId: "12",
						},
					],
				},
			],
		},
	],
};

/** Starts installing the game of `registry`. */
const install = async (registry: unknown, options: BackendOptions = {}) => {
	const app = await renderApp("/apps/alpha/instances/main", {
		registry,
		...options,
		commands: {
			check_disk_space: () => ({
				availableBytes: 50 * 1024 ** 3,
				totalBytes: 100 * 1024 ** 3,
			}),
			probe_download_size: () => ({ download: 1, disk: 1, estimated: false }),
			page_files: ({ urls }) => (urls as string[]).map(() => null),
			// Never ends: these tests are about what comes before
			download_torrent: () => new Promise(() => {}),
			pick_download: () => new Promise(() => {}),
		},
	});
	await app.user.click(
		await app.screen.findByRole("button", { name: "Install" }),
	);
	const details = within(
		await app.screen.findByRole("dialog", { name: "Installation details" }),
	);
	const start = await details.findByRole("button", { name: /Download/ });
	await waitFor(() => expect(start).toHaveProperty("disabled", false));
	await app.user.click(start);
	return app;
};

test("explains the first torrent, and saves its settings before it starts", async () => {
	const { screen, user, backend } = await install(torrentGames);
	const guide = within(await screen.findByRole("dialog", { name: TORRENT }));
	expect(backend.callsOf("download_torrent")).toEqual([]);

	await user.click(
		guide.getByRole("switch", { name: "Share while downloading" }),
	);
	expect(
		guide.getByRole("switch", { name: "Seed after downloading" }),
	).toHaveProperty("disabled", true);
	await user.click(guide.getByRole("button", { name: "Got it, download" }));

	await waitFor(() =>
		expect(backend.callsOf("download_torrent")).toHaveLength(1),
	);
	expect(backend.preferences.get("torrentUpload")).toBe(false);
	expect(backend.preferences.get("seenGuides")).toEqual(["torrent"]);
	const started = backend.calls.findIndex(
		({ command }) => command === "download_torrent",
	);
	const synced = backend.calls
		.slice(0, started)
		.filter(({ command }) => command === "set_transfer_settings")
		.at(-1);
	expect(synced?.args).toMatchObject({
		settings: { torrent: { upload: false } },
	});
});

test("downloads nothing when the torrent guide is declined", async () => {
	const { screen, user, backend } = await install(torrentGames);
	const guide = within(await screen.findByRole("dialog", { name: TORRENT }));
	await user.click(guide.getByRole("button", { name: "Cancel download" }));
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: TORRENT })).toBeNull(),
	);
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(backend.callsOf("download_torrent")).toEqual([]);
	expect(backend.preferences.has("seenGuides")).toBe(false);
	expect(backend.preferences.has("torrentUpload")).toBe(false);
});

test("doesn't explain torrents twice", async () => {
	const { screen, backend } = await install(torrentGames, {
		preferences: { seenGuides: ["torrent"] },
	});
	await waitFor(() =>
		expect(backend.callsOf("download_torrent")).toHaveLength(1),
	);
	expect(screen.queryByRole("dialog", { name: TORRENT })).toBeNull();
});

test("explains a page download before its page opens", async () => {
	const { screen, user, backend } = await install(pageGames);
	const guide = within(await screen.findByRole("dialog", { name: PAGE }));
	expect(backend.callsOf("pick_download")).toEqual([]);
	await user.click(guide.getByRole("button", { name: "Got it, download" }));
	await waitFor(() => expect(backend.callsOf("pick_download")).toHaveLength(1));
	expect(backend.preferences.get("seenGuides")).toEqual(["page"]);
});

test("explains Steam before the first sign-in", async () => {
	const { screen, user, backend } = await renderApp(
		"/apps/alpha/instances/main",
		{ registry: steamGames },
	);
	// The installation details ask Steam for the size, which needs an account
	await user.click(await screen.findByRole("button", { name: "Install" }));
	const guide = within(await screen.findByRole("dialog", { name: STEAM }));
	expect(screen.queryByRole("dialog", { name: SIGN_IN })).toBeNull();
	await user.click(guide.getByRole("button", { name: "Got it, sign in" }));
	await screen.findByRole("dialog", { name: SIGN_IN });
	expect(screen.queryByRole("dialog", { name: STEAM })).toBeNull();
	expect(backend.preferences.get("seenGuides")).toEqual(["steam"]);
});

test("opens no sign-in when the Steam guide is declined, and asks again", async () => {
	const { screen, user, backend } = await renderApp("/settings/launcher", {
		registry: steamGames,
	});
	await user.click(await screen.findByRole("tab", { name: "Downloads" }));
	const signIn = await screen.findByRole("button", { name: "Sign in" });
	await user.click(signIn);
	const guide = within(await screen.findByRole("dialog", { name: STEAM }));
	await user.click(guide.getByRole("button", { name: "Cancel" }));
	await waitFor(() =>
		expect(screen.queryByRole("dialog", { name: STEAM })).toBeNull(),
	);
	expect(screen.queryByRole("dialog", { name: SIGN_IN })).toBeNull();
	expect(backend.preferences.has("seenGuides")).toBe(false);
	await user.click(signIn);
	await screen.findByRole("dialog", { name: STEAM });
});

test("doesn't explain the Steam sign-in twice", async () => {
	const { screen, user } = await renderApp("/settings/launcher", {
		registry: steamGames,
		preferences: { seenGuides: ["steam"] },
	});
	await user.click(await screen.findByRole("tab", { name: "Downloads" }));
	await user.click(await screen.findByRole("button", { name: "Sign in" }));
	await screen.findByRole("dialog", { name: SIGN_IN });
	expect(screen.queryByRole("dialog", { name: STEAM })).toBeNull();
});

test("opens a guide again from the settings", async () => {
	const { screen, user, backend } = await renderApp("/settings/launcher", {
		registry: torrentGames,
	});
	await user.click(await screen.findByTitle(TORRENT));
	const guide = within(await screen.findByRole("dialog", { name: TORRENT }));
	expect(guide.queryByRole("switch")).toBeNull();
	// Its own button, before the dialog's X
	await user.click(guide.getAllByRole("button", { name: "Close" })[0]);
	expect(screen.queryByRole("dialog", { name: TORRENT })).toBeNull();
	await user.click(screen.getByTitle(TORRENT));
	await user.click(guide.getByTitle("Close"));
	expect(screen.queryByRole("dialog", { name: TORRENT })).toBeNull();
	expect(backend.preferences.has("seenGuides")).toBe(false);
});
