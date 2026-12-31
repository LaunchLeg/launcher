// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import type { BackendOptions } from "#/test/backend.js";
import { games, installed, torrentGames } from "#/test/games.js";

const showTab =
	(tab: string) =>
	(options: BackendOptions = {}) =>
		renderApp(`/settings/launcher?tab=${tab}`, { registry: games, ...options });
const show = showTab("general");

const community = {
	...games,
	id: "community",
	name: "Community",
	description: "More games",
	url: "https://example.com/games.json",
	apps: [{ ...games.apps[0], id: "delta", name: "Delta" }],
};
const savedCommunity = {
	"C:\\Config\\registries\\community\\registry.json": community,
};

test("saves switches at once, without a question to apply", async () => {
	const { screen, user, backend } = await show();
	const tray = await screen.findByRole("switch", {
		name: "Keep running in the background",
	});
	expect(tray.getAttribute("aria-checked")).toBe("false");
	await user.click(tray);
	await waitFor(() =>
		expect(backend.preferences.get("runInBackground")).toBe(true),
	);
	await waitFor(() =>
		expect(backend.callsOf("sync_tray").length).toBeGreaterThan(0),
	);
	await user.click(
		screen.getByRole("switch", { name: "Download notifications" }),
	);
	await waitFor(() =>
		expect(backend.preferences.get("notifications")).toBe(false),
	);
	expect(tray.getAttribute("aria-checked")).toBe("true");
	expect(screen.queryByRole("button", { name: "Apply changes" })).toBeNull();
});

test("saves a picked option at once", async () => {
	const { screen, user, backend } = await show();
	await user.click(
		await screen.findByRole("combobox", { name: "When a game starts" }),
	);
	await user.click(await screen.findByRole("option", { name: "Minimize" }));
	await waitFor(() =>
		expect(backend.preferences.get("gameStart")).toBe("minimize"),
	);
	await user.click(screen.getByRole("combobox", { name: "Language" }));
	await user.click(await screen.findByRole("option", { name: "Polski" }));
	expect(await screen.findByRole("combobox", { name: "Język" })).toBeTruthy();
	expect(backend.preferences.get("language")).toBe("pl");
});

test("puts a switch back when it could not be saved", async () => {
	const { screen, user, backend } = await show();
	const tray = await screen.findByRole("switch", {
		name: "Keep running in the background",
	});
	// The page may still be saving the folder of a first start
	await waitFor(() => expect(backend.preferences.has("storage")).toBe(true));
	backend.on("plugin:store|set", () => {
		throw "disk full";
	});
	await user.click(tray);
	await waitFor(() =>
		expect(backend.callsOf("plugin:dialog|message")).toHaveLength(1),
	);
	await waitFor(() => expect(tray.getAttribute("aria-checked")).toBe("false"));
});

test("saves a speed limit once it is applied, and refuses a wrong one", async () => {
	const { screen, user, backend } = await showTab("downloads")();
	const limit = await screen.findByRole("spinbutton", {
		name: "Download speed limit",
	});
	await user.type(limit, "2.5");
	expect(screen.getByText("1 change not applied yet")).toBeTruthy();
	expect(backend.preferences.has("httpDownloadLimit")).toBe(false);
	await user.click(screen.getByRole("button", { name: "Apply changes" }));
	await waitFor(() =>
		expect(backend.preferences.get("httpDownloadLimit")).toBe(2.5),
	);
	await waitFor(() =>
		expect(backend.callsOf("set_transfer_settings").at(-1)).toMatchObject({
			settings: { limits: { http: 2.5 * 1024 * 1024 } },
		}),
	);
	await waitFor(() =>
		expect(screen.queryByRole("button", { name: "Apply changes" })).toBeNull(),
	);

	await user.clear(limit);
	await user.type(limit, "0");
	expect(limit.getAttribute("aria-invalid")).toBe("true");
	await user.click(screen.getByRole("button", { name: "Apply changes" }));
	await waitFor(() =>
		expect(backend.callsOf("plugin:dialog|message")).toHaveLength(1),
	);
	expect(backend.preferences.get("httpDownloadLimit")).toBe(2.5);
	await user.click(screen.getByRole("button", { name: "Discard" }));
	expect((limit as HTMLInputElement).value).toBe("2.5");
});

test("shows the torrent settings of a registry with torrents", async () => {
	const { screen, user, backend } = await showTab("downloads")({
		registry: torrentGames,
	});
	const port = await screen.findByRole("spinbutton", {
		name: "Listening port",
	});
	expect(screen.queryByText("Web downloads")).toBeNull();
	// The switch is saved at once; the port waits
	await user.type(port, "50000");
	await user.click(
		screen.getByRole("switch", { name: "Seed after downloading" }),
	);
	await waitFor(() => expect(backend.preferences.get("seed")).toBe(true));
	expect(
		await screen.findByRole("combobox", { name: "Seed until" }),
	).toBeTruthy();
	expect(backend.preferences.has("torrentPort")).toBe(false);
	await user.click(screen.getByRole("button", { name: "Apply changes" }));
	await waitFor(() =>
		expect(backend.preferences.get("torrentPort")).toBe(50000),
	);
	// Without sharing there is nothing to seed
	await user.click(
		screen.getByRole("switch", { name: "Share while downloading" }),
	);
	await waitFor(() =>
		expect(screen.queryByRole("combobox", { name: "Seed until" })).toBeNull(),
	);
});

test("asks before leaving with a folder not applied", async () => {
	const { screen, user, backend } = await showTab("downloads")({
		commands: { "plugin:dialog|open": () => "D:\\Games" },
	});
	const pick = await screen.findByTitle("C:\\Users\\player\\Games\\LaunchLeg");
	await user.click(pick);
	expect(await screen.findByTitle("D:\\Games")).toBeTruthy();

	await user.click(screen.getByRole("link", { name: "Library" }));
	const question = await screen.findByRole("dialog", {
		name: "Leave without applying?",
	});
	await user.click(within(question).getByRole("button", { name: "Stay" }));
	expect(window.location.pathname).toBe("/settings/launcher");
	expect(screen.getByTitle("D:\\Games")).toBeTruthy();

	await user.click(screen.getByRole("link", { name: "Library" }));
	await user.click(
		await screen.findByRole("button", { name: "Discard and leave" }),
	);
	await waitFor(() =>
		expect(window.location.pathname).not.toBe("/settings/launcher"),
	);
	expect(backend.preferences.get("storage")).not.toBe("D:\\Games");
});

test("applies a new install folder", async () => {
	const { screen, user, backend } = await showTab("downloads")({
		commands: { "plugin:dialog|open": () => "D:\\Games" },
	});
	await user.click(
		await screen.findByTitle("C:\\Users\\player\\Games\\LaunchLeg"),
	);
	await user.click(
		await screen.findByRole("button", { name: "Apply changes" }),
	);
	await waitFor(() =>
		expect(backend.preferences.get("storage")).toBe("D:\\Games"),
	);
});

test("adds a registry after showing what it holds", async () => {
	const { screen, user, backend } = await showTab("registries")({
		commands: { fetch_registry: () => ({ body: JSON.stringify(community) }) },
	});
	await user.click(await screen.findByRole("button", { name: "Add registry" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Add registry" }),
	);
	await user.type(dialog.getByRole("textbox"), `${community.url}{Enter}`);
	expect(await dialog.findByText("More games")).toBeTruthy();
	await user.click(dialog.getByRole("button", { name: "Add registry" }));
	expect(await screen.findByTitle(community.url)).toBeTruthy();
	expect(
		backend.files.json("C:\\Config\\registries\\community\\registry.json"),
	).toMatchObject({ name: "Community", url: community.url });
});

test("adds a registry by the path of its file", async () => {
	const path = "C:\\Work\\registry.json";
	const { url: _, ...local } = community;
	const { screen, user, backend } = await showTab("registries")({
		files: { [path]: local },
	});
	await user.click(await screen.findByRole("button", { name: "Add registry" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Add registry" }),
	);
	const field = dialog.getByRole("textbox");
	await user.type(field, "C:\\Work\\other.json{Enter}");
	expect(
		await dialog.findByText("There's no file at C:\\Work\\other.json."),
	).toBeTruthy();
	await user.clear(field);
	await user.type(field, `"${path}"{Enter}`);
	expect(await dialog.findByText("More games")).toBeTruthy();
	await user.click(dialog.getByRole("button", { name: "Add registry" }));
	expect(await screen.findByTitle(path)).toBeTruthy();
	expect(
		backend.files.json("C:\\Config\\registries\\community\\registry.json"),
	).toMatchObject({ name: "Community", path });
});

test("adds a registry the launcher ships, by its address", async () => {
	const { screen, user, backend } = await showTab("registries")();
	const ownFetch = globalThis.fetch;
	globalThis.fetch = (async (input: RequestInfo | URL) =>
		String(input) === "/other/registry.json"
			? new Response(JSON.stringify(community))
			: String(input) === "/none/registry.json"
				? new Response("<html></html>")
				: ownFetch(input)) as typeof fetch;
	await user.click(await screen.findByRole("button", { name: "Add registry" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Add registry" }),
	);
	const field = dialog.getByRole("textbox");
	await user.type(field, "/none/registry.json{Enter}");
	expect(
		await dialog.findByText("There's no file at /none/registry.json."),
	).toBeTruthy();
	await user.clear(field);
	await user.type(field, "/other/registry.json{Enter}");
	expect(await dialog.findByText("More games")).toBeTruthy();
	await user.click(dialog.getByRole("button", { name: "Add registry" }));
	expect(await screen.findByTitle("/other/registry.json")).toBeTruthy();
	expect(
		backend.files.json("C:\\Config\\registries\\community\\registry.json"),
	).toMatchObject({ url: "/other/registry.json" });
	expect(backend.callsOf("fetch_registry")).toEqual([]);
});

test("counts a registry's tools, without games when it has none", async () => {
	const tools = ["eden", "other"].map((id) => ({
		id,
		name: id,
		platforms: ["switch"],
		assets: { logo: "/logo.svg" },
		launch: { executable: "tool.exe" },
		run: { args: ["{file}"] },
		tasks: games.apps[0].instances[0].tasks,
	}));
	const { screen, user } = await showTab("registries")({
		commands: {
			fetch_registry: () => ({
				body: JSON.stringify({ ...community, apps: [], tools }),
			}),
		},
	});
	await user.click(await screen.findByRole("button", { name: "Add registry" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Add registry" }),
	);
	await user.type(dialog.getByRole("textbox"), `${community.url}{Enter}`);
	expect(await dialog.findByText("2 tools")).toBeTruthy();
	expect(dialog.queryByText(/0 games/)).toBeNull();
});

test("refreshes a registry while another is still answering", async () => {
	const slow = { ...community, id: "slow", url: "https://slow.example/r.json" };
	const { screen } = await show({
		files: {
			"C:\\Config\\registries\\a-slow\\registry.json": slow,
			...savedCommunity,
		},
		commands: {
			fetch_registry: (args) =>
				(args as { url: string }).url === slow.url
					? new Promise(() => {})
					: { body: JSON.stringify({ ...community, name: "Renamed" }) },
		},
	});
	expect(await screen.findByText("Renamed")).toBeTruthy();
});

const checksummed = {
	...community,
	apps: [
		{
			...community.apps[0],
			instances: [
				{
					version: "main",
					name: "Main",
					tasks: [
						{
							type: "download",
							source: "https",
							url: "https://files.example.com/delta/Game.exe",
							path: "Game.exe",
							checksum: "https://files.example.com/delta/sums",
						},
					],
				},
			],
		},
	],
};
const communityFile = "C:\\Config\\registries\\community\\registry.json";

test("shows a refreshed registry before its checksums are fetched", async () => {
	let answer = (_: string) => {};
	const { screen, backend } = await show({
		files: savedCommunity,
		commands: {
			fetch_registry: () => ({
				body: JSON.stringify({ ...checksummed, name: "Renamed" }),
			}),
			fetch_checksums: () =>
				new Promise<string>((resolve) => {
					answer = resolve;
				}),
		},
	});
	expect(await screen.findByText("Renamed")).toBeTruthy();
	await waitFor(() =>
		expect(backend.callsOf("fetch_checksums")).toHaveLength(1),
	);
	expect(backend.files.read(communityFile)).not.toContain("resolvedChecksum");
	answer("a".repeat(64));
	await waitFor(() =>
		expect(backend.files.read(communityFile)).toContain("resolvedChecksum"),
	);
});

test("tells when a registry was refreshed", async () => {
	const { screen, backend } = await showTab("registries")({
		files: savedCommunity,
		commands: { fetch_registry: () => ({ body: JSON.stringify(community) }) },
	});
	expect(await screen.findByText("Refreshed just now")).toBeTruthy();
	await waitFor(() =>
		expect(
			backend.files.json("C:\\Config\\registries\\community\\refreshed.json"),
		).toMatchObject({ at: expect.any(String) }),
	);
});

test("asks only for a registry that changed", async () => {
	const refreshed = "C:\\Config\\registries\\community\\refreshed.json";
	let served = { etag: '"1"', name: "Community" };
	const { screen, backend, user } = await showTab("registries")({
		files: savedCommunity,
		commands: {
			fetch_registry: ({ etag }) =>
				etag === served.etag
					? { body: null, etag }
					: {
							body: JSON.stringify({ ...community, name: served.name }),
							etag: served.etag,
						},
		},
	});
	await waitFor(() =>
		expect(backend.files.json(refreshed)).toMatchObject({ etag: '"1"' }),
	);
	const refresh = () =>
		user.click(screen.getByRole("button", { name: "Refresh now" }));
	await refresh();
	await waitFor(() =>
		expect(backend.callsOf("fetch_registry").at(-1)).toMatchObject({
			etag: '"1"',
		}),
	);
	expect(await screen.findByText("Refreshed just now")).toBeTruthy();
	served = { etag: '"2"', name: "Renamed" };
	await waitFor(() =>
		expect(screen.getByRole("button", { name: "Refresh now" })).toHaveProperty(
			"disabled",
			false,
		),
	);
	await refresh();
	expect(await screen.findByText("Renamed")).toBeTruthy();
	await waitFor(() =>
		expect(backend.files.json(refreshed)).toMatchObject({ etag: '"2"' }),
	);
});

test.each([
	["this version", "0.0.0", '"1"'],
	["another version", "0.0.0-old", undefined],
])("a copy saved by %s of the launcher", async (_, launcher, asked) => {
	const { backend } = await showTab("registries")({
		files: {
			...savedCommunity,
			"C:\\Config\\registries\\community\\refreshed.json": {
				at: "2026-12-20T12:00:00.000Z",
				etag: '"1"',
				launcher,
			},
		},
		commands: { fetch_registry: ({ etag }) => ({ body: null, etag }) },
	});
	await waitFor(() =>
		expect(backend.callsOf("fetch_registry")).toHaveLength(1),
	);
	expect(backend.callsOf("fetch_registry")[0].etag).toBe(asked);
});

test("tells how old the copy of a registry it can't reach is", async () => {
	let online = false;
	const { screen, user } = await showTab("registries")({
		files: {
			...savedCommunity,
			"C:\\Config\\registries\\community\\refreshed.json": {
				at: "2026-12-20T12:00:00.000Z",
			},
		},
		commands: {
			fetch_registry: () => {
				if (online) return { body: JSON.stringify(community) };
				throw { key: "errors.fetch_registry.failed", values: {} };
			},
		},
	});
	expect(await screen.findByText(/server can't be reached/)).toBeTruthy();
	expect(screen.getByText(/Using the copy from Dec 20, 2026/)).toBeTruthy();
	online = true;
	await user.click(screen.getByRole("button", { name: "Refresh now" }));
	expect(await screen.findByText("Refreshed just now")).toBeTruthy();
	expect(screen.queryByText(/server can't be reached/)).toBeNull();
});

test("doesn't bring back a registry removed during its lookup", async () => {
	let answer = (_: string) => {};
	const { screen, user, backend } = await showTab("registries")({
		commands: {
			fetch_registry: () => ({ body: JSON.stringify(checksummed) }),
			fetch_checksums: () =>
				new Promise<string>((resolve) => {
					answer = resolve;
				}),
		},
	});
	await user.click(await screen.findByRole("button", { name: "Add registry" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Add registry" }),
	);
	await user.type(dialog.getByRole("textbox"), `${community.url}{Enter}`);
	await dialog.findByText("More games");
	await user.click(dialog.getByRole("button", { name: "Add registry" }));
	// Added although its checksums haven't come
	await user.click(
		await screen.findByRole("button", { name: "Remove registry" }),
	);
	await waitFor(() =>
		expect(backend.callsOf("fetch_checksums")).toHaveLength(1),
	);
	await user.click(screen.getByRole("button", { name: "Confirm" }));
	await waitFor(() => expect(screen.queryByText("Community")).toBeNull());
	answer("a".repeat(64));
	await new Promise((resolve) => setTimeout(resolve, 50));
	expect(backend.files.exists(communityFile)).toBe(false);
});

test("removes a registry only once it is confirmed", async () => {
	const { screen, user, backend } = await showTab("registries")({
		files: { ...savedCommunity, ...installed("delta") },
		commands: { fetch_registry: () => ({ body: JSON.stringify(community) }) },
	});
	// The built-in one has no button
	const remove = await screen.findByRole("button", { name: "Remove registry" });
	await user.click(remove);
	expect(
		screen.getByText(/stay on disk, but get no more updates: Delta/),
	).toBeTruthy();
	await user.click(screen.getByRole("button", { name: "Cancel" }));
	expect(screen.getByText("Community")).toBeTruthy();

	await user.click(screen.getByRole("button", { name: "Remove registry" }));
	await user.click(screen.getByRole("button", { name: "Confirm" }));
	await waitFor(() => expect(screen.queryByText("Community")).toBeNull());
	expect(backend.files.exists("C:\\Config\\registries\\community")).toBe(false);
	expect(screen.getByText("Test games")).toBeTruthy();
});

test("signs out of Steam, where the account shows without Steam games", async () => {
	const { screen, user, backend } = await showTab("downloads")({
		preferences: { account: "player1" },
		commands: {
			list_accounts: () => [{ accountName: "player1", personaName: "Player" }],
		},
	});
	expect(await screen.findByText("Player")).toBeTruthy();
	expect(screen.getByText("Signed in as player1")).toBeTruthy();
	await user.click(
		screen.getByRole("combobox", { name: "Steam download speed" }),
	);
	await user.click(await screen.findByRole("option", { name: /^High/ }));
	await waitFor(() =>
		expect(backend.preferences.get("steamSpeed")).toBe("high"),
	);
	await user.click(screen.getByRole("button", { name: "Sign out" }));
	await waitFor(() =>
		expect(screen.queryByText("Signed in as player1")).toBeNull(),
	);
	expect(backend.preferences.get("account")).toBeFalsy();
});

test("sets Proton, umu and the Steam Linux Runtime up on Linux", async () => {
	let scout: object | undefined;
	const { screen, user, backend } = await showTab("advanced")({
		os: "linux",
		commands: {
			compat_status: () => ({
				tools: [{ name: "GE-Proton10", path: "/proton/ge", source: "steam" }],
				umuVersion: "1.4.0",
				python: "3.12",
				runtimes: [{ kind: "scout", provider: scout ? "launcher" : undefined }],
				scout,
			}),
			scout_install: () => {
				scout = { path: "/scout/run.sh", version: "3.0" };
			},
		},
	});
	await user.click(
		await screen.findByRole("combobox", { name: "Default Proton" }),
	);
	await user.click(await screen.findByRole("option", { name: /GE-Proton10/ }));
	await waitFor(() =>
		expect(backend.preferences.get("protonTool")).toBe("/proton/ge"),
	);
	await user.click(screen.getByRole("button", { name: "Install 1.4.0" }));
	await waitFor(() => expect(backend.callsOf("umu_install")).toHaveLength(1));
	await user.click(
		await screen.findByRole("button", { name: /^Download \(about/ }),
	);
	expect(await screen.findByRole("button", { name: "Remove" })).toBeTruthy();
	expect(backend.callsOf("scout_install")).toHaveLength(1);
});

test("moves the save backups to a picked folder", async () => {
	const { screen, user, backend } = await showTab("advanced")({
		files: installed("alpha"),
		commands: { "plugin:dialog|open": () => "D:\\Cloud" },
	});
	await user.click(await screen.findByLabelText("Backups folder"));
	await waitFor(() =>
		expect(backend.callsOf("set_save_backups_dir")).toEqual([
			{ folder: "D:\\Cloud", installed: ["C:\\Games\\alpha\\main"] },
		]),
	);
	expect(await screen.findByText("D:\\Cloud")).toBeTruthy();
});

test("saves the player's data to a file and adds it elsewhere", async () => {
	const path = "D:\\data.json";
	const settings = "C:\\Config\\library\\alpha\\settings.json";
	const playtime = { main: { seconds: 600, launches: 3 } };
	const first = await showTab("advanced")({
		preferences: { gameStart: "minimize", account: "someone" },
		files: {
			...savedCommunity,
			...installed("alpha"),
			[settings]: { playtime, launchArgs: "-mine" },
		},
		commands: { "plugin:dialog|save": () => path },
	});
	await first.user.click(
		await first.screen.findByRole("button", { name: "Save to a file" }),
	);
	await first.screen.findByText("Your data was saved.");
	const file = first.backend.files.read(path) ?? "";
	expect(file).not.toMatch(/someone|-mine/);

	const next = await showTab("advanced")({
		files: { [path]: file },
		commands: {
			"plugin:dialog|open": () => path,
			fetch_registry: () => ({ body: JSON.stringify(community) }),
		},
	});
	await next.user.click(
		await next.screen.findByRole("button", { name: "Import" }),
	);
	const dialog = await next.screen.findByRole("dialog", {
		name: "Import this data?",
	});
	expect(within(dialog).getByText(community.url)).toBeTruthy();
	await next.user.click(within(dialog).getByRole("button", { name: "Import" }));
	await next.screen.findByText("Your data was imported.");
	expect(next.backend.files.json(settings)).toEqual({ playtime });
	expect(next.backend.preferences.get("gameStart")).toBe("minimize");
	expect(
		next.backend.files.json("C:\\Config\\registries\\community\\registry.json"),
	).toMatchObject({ id: "community" });
});

test("takes the mods in use along as a profile, once", async () => {
	const path = "D:\\data.json";
	const settings = "C:\\Config\\library\\alpha\\settings.json";
	const mods = ["maps", "music"].map((id) => ({
		when: "install",
		id,
		name: id,
		tasks: games.apps[0].instances[0].tasks,
	}));
	const modded = { ...games, apps: [{ ...games.apps[0], mods }] };
	const first = await showTab("advanced")({
		registry: modded,
		files: installed("alpha", { mods: { maps: true } }),
		commands: { "plugin:dialog|save": () => path },
	});
	await first.user.click(
		await first.screen.findByRole("button", { name: "Save to a file" }),
	);
	await first.screen.findByText("Your data was saved.");
	const file = first.backend.files.read(path) ?? "";
	// Saving it adds nothing here
	expect(first.backend.files.read(settings)).toBeUndefined();

	const next = await showTab("advanced")({
		registry: modded,
		files: { [path]: file },
		commands: { "plugin:dialog|open": () => path },
	});
	for (const _ of [1, 2]) {
		await next.user.click(
			await next.screen.findByRole("button", { name: "Import" }),
		);
		const dialog = await next.screen.findByRole("dialog", {
			name: "Import this data?",
		});
		await next.user.click(
			within(dialog).getByRole("button", { name: "Import" }),
		);
		await next.screen.findByText("Your data was imported.");
	}
	expect(next.backend.files.json(settings)).toEqual({
		modProfiles: [
			{
				id: expect.stringMatching(/^profile:/),
				name: expect.stringMatching(/^Mods of Main, /),
				data: { mods: { maps: { on: true }, music: { on: false } } },
			},
		],
	});
});

test("saves the logs and what a report of a problem needs", async () => {
	const { screen, user, backend } = await showTab("advanced")({
		files: installed("alpha"),
		commands: {
			list_logs: () => [
				{ name: "alpha-main.log", size: 2048, modified: 2 },
				{ name: "launcher.log", size: 10, modified: 1 },
			],
			build_report: () => new TextEncoder().encode("zip").buffer,
			"plugin:dialog|save": () => "C:\\Saved\\report.zip",
		},
	});
	await user.click(
		await screen.findByRole("button", { name: "Save report data" }),
	);
	const dialog = await screen.findByRole("dialog", {
		name: "Save data for a report?",
	});
	// The files show before anything is saved
	expect(await within(dialog).findByText("logs/alpha-main.log")).toBeTruthy();
	expect(within(dialog).getByText(/^Alpha \(Main\)/)).toBeTruthy();
	expect(backend.callsOf("build_report")).toHaveLength(0);
	await user.click(within(dialog).getByRole("button", { name: "Save" }));
	expect(await screen.findByText("The report data was saved.")).toBeTruthy();
	expect(backend.files.read("C:\\Saved\\report.zip")).toBe("zip");
	const [{ details, logs }] = backend.callsOf("build_report");
	expect(logs).toEqual(["alpha-main.log", "launcher.log"]);
	expect(details).toMatchObject({ games: [{ game: "Alpha", listed: true }] });
});

test("shows the newest log, with the others to pick", async () => {
	const { screen, user } = await showTab("advanced")({
		commands: {
			list_logs: () => [
				{ name: "launcher.log", size: 10, modified: 2 },
				{ name: "beta-main.log", size: 10, modified: 1 },
			],
			read_log: ({ name }) => `from ${name}`,
		},
	});
	await user.click(await screen.findByRole("button", { name: "Show" }));
	const dialog = await screen.findByRole("dialog", { name: "Logs" });
	expect(await within(dialog).findByText("from launcher.log")).toBeTruthy();
	await user.click(within(dialog).getByRole("combobox"));
	await user.click(
		await within(dialog).findByRole("option", { name: "beta-main.log" }),
	);
	expect(await within(dialog).findByText("from beta-main.log")).toBeTruthy();
});

test("keeps the settings on tabs, and finds one on a closed tab", async () => {
	const { screen, user } = await show();
	const open = () => screen.getByRole("tab", { selected: true }).textContent;
	await screen.findByRole("combobox", { name: "Language" });
	expect(open()).toBe("General");
	expect(screen.queryByRole("button", { name: "Add registry" })).toBeNull();

	await user.click(screen.getByRole("tab", { name: "Registries" }));
	expect(
		await screen.findByRole("button", { name: "Add registry" }),
	).toBeTruthy();
	expect(window.location.search).toBe("?tab=registries");
	expect(screen.queryByRole("combobox", { name: "Language" })).toBeNull();

	// The search stays, though this tab has one group
	await user.type(
		screen.getByRole("searchbox", { name: "Search settings" }),
		"awake{Enter}",
	);
	const awake = screen.getByRole("switch", {
		name: /^Keep the computer awake/,
	});
	expect(document.activeElement).toBe(awake);
	expect(open()).toBe("Downloads");
});

test("keeps a change not applied yet while another tab is open", async () => {
	const { screen, user } = await showTab("downloads")();
	const limit = await screen.findByRole("spinbutton", {
		name: "Download speed limit",
	});
	await user.type(limit, "3");
	await user.click(screen.getByRole("tab", { name: "General" }));
	expect(screen.getByText("1 change not applied yet")).toBeTruthy();
	await user.click(screen.getByRole("tab", { name: "Downloads" }));
	expect((limit as HTMLInputElement).value).toBe("3");
});
