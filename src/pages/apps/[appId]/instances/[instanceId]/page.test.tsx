// @vitest-environment happy-dom
import { act, waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import type { BackendOptions } from "#/test/backend.js";
import modsRegistry from "../../../../../../docs/examples/mods-test-registry.json";

const GAMES = "C:\\Games";
const image = "/launchleg/logo.svg";
const assets = { logo: image, card: image, background: image };
const file = (name: string, more: object = {}) => ({
	type: "download",
	source: "https",
	url: `https://files.example.com/${name}`,
	path: name,
	...more,
});

const registry = {
	id: "page-test",
	name: "Page test",
	description: "Games for the tests of the game page.",
	apps: [
		{
			id: "test.game",
			name: "Test game",
			assets,
			launch: { executable: "Game.exe", args: "-console" },
			links: { website: "https://example.com" },
			instances: [
				{
					version: "one",
					name: "One",
					tasks: [file("Game.exe", { checksum: "a".repeat(64) })],
				},
				{
					version: "two",
					name: "Two",
					description: "The second one.",
					tasks: [file("Game.exe")],
				},
				{
					version: "three",
					name: "Three",
					tasks: [
						file("Three.exe", { checksum: "a".repeat(64), path: "Game.exe" }),
					],
				},
			],
		},
		{
			id: "test.both",
			name: "Test both",
			assets,
			launch: { executable: { windows: "Game.exe", linux: "game" } },
			mods: [
				{
					id: "extra",
					name: "Extra",
					type: "update",
					default: true,
					tasks: [
						{
							type: "choice",
							id: "source",
							name: "Extra source",
							options: ["first", "second"].map((id) => ({
								id,
								name: `The ${id} source`,
								tasks: [file(`${id}/extra.txt`, { path: "extra.txt" })],
							})),
						},
					],
				},
			],
			instances: [{ version: "main", tasks: [file("game")] }],
		},
		{
			id: "test.rom",
			name: "Test rom",
			assets,
			platform: "switch",
			launch: { file: "game.nro" },
			instances: [{ version: "main", tasks: [file("game.nro")] }],
		},
	],
	tools: ["first", "second"].map((id) => ({
		id: `test.${id}`,
		name: `The ${id} tool`,
		platforms: ["switch"],
		assets: { logo: image },
		launch: { executable: "tool.exe" },
		run: { args: ["-g", "{file}"] },
		tasks: [file(`${id}/tool.exe`, { path: "tool.exe" })],
	})),
};

/** A game's library file and one of its files, as if it was installed. */
const saved = (
	appId: string,
	instanceId: string,
	program: string | undefined,
	settings: object = {},
) => {
	const installPath = `${GAMES}\\${appId}\\${instanceId}`;
	return {
		[`C:\\Config\\library\\${appId}\\${instanceId}.json`]: {
			appId,
			instanceId,
			appName: appId,
			instanceName: instanceId,
			os: "windows",
			installPath,
			status: "installed",
			...settings,
		},
		...(program && { [`${installPath}\\${program}`]: "program" }),
	};
};

const show = async (page: string, options: BackendOptions = {}) => {
	const [appId, instanceId] = page.split("/");
	const app = await renderApp(`/apps/${appId}/instances/${instanceId}`, {
		registry,
		...options,
		commands: {
			check_disk_space: () => ({
				availableBytes: 50 * 1024 ** 3,
				totalBytes: 100 * 1024 ** 3,
			}),
			probe_download_size: () => ({
				download: 3 * 1024 ** 2,
				disk: 5 * 1024 ** 2,
				estimated: false,
			}),
			start_game: () => "native",
			...options.commands,
		},
	});
	const { screen, user, backend } = app;
	return {
		...app,
		entry: <T extends object>() =>
			backend.files.json<T>(
				`C:\\Config\\library\\${appId}\\${instanceId}.json`,
			),
		button: (name: string | RegExp) => screen.findByRole("button", { name }),
		press: async (name: string | RegExp) =>
			user.click(await screen.findByRole("button", { name })),
		// The texts of the native error dialogs so far
		errors: () =>
			backend.callsOf("plugin:dialog|message").map(({ message }) => message),
		urls: () => backend.callsOf("download_file").map(({ url }) => url),
	};
};

/** A `download_file` that goes on until the test ends it. */
const slowDownload = () => {
	const runs: {
		send: (event: string, data?: object) => void;
		done: () => void;
		fail: (err: unknown) => void;
	}[] = [];
	return {
		runs,
		command: (args: Record<string, unknown>) =>
			new Promise<null>((resolve, reject) => {
				const channel = args.channel as { onmessage: (m: unknown) => void };
				runs.push({
					send: (event, data) =>
						act(() => channel.onmessage({ event, data: data ?? {} })),
					done: () => resolve(null),
					fail: reject,
				});
			}),
		// As the backend does once it stopped writing
		cancel: () => runs.at(-1)?.fail({ key: "errors.download.cancelled" }),
	};
};

test("installs a game: asks where, downloads it, then offers to launch", async () => {
	const app = await show("test.game/two", {
		commands: {
			download_file: ({ dir, path }) => {
				app.backend.files.write(`${dir}\\${path}`, "program");
				return null;
			},
		},
	});
	const { screen, user, backend } = app;
	expect(await screen.findByText("The second one.")).toBeTruthy();
	await app.press("Install");

	const dialog = await screen.findByRole("dialog", {
		name: "Installation details",
	});
	expect(await within(dialog).findByText("3.00 MB")).toBeTruthy();
	expect(within(dialog).getByText("5.00 MB")).toBeTruthy();
	backend.on("plugin:dialog|open", () => "D:\\Mine\\test");
	await user.click(
		within(dialog).getByRole("button", { name: "Install folder" }),
	);
	expect(await within(dialog).findByText("D:\\Mine\\test")).toBeTruthy();
	await user.click(within(dialog).getByRole("button", { name: "Download" }));

	expect(await app.button("Launch")).toBeTruthy();
	expect(dialog.hasAttribute("open")).toBe(false);
	expect(backend.callsOf("download_file")).toMatchObject([
		{
			url: "https://files.example.com/Game.exe",
			dir: "D:\\Mine\\test",
			path: "Game.exe",
		},
	]);
	expect(app.entry()).toMatchObject({
		installPath: "D:\\Mine\\test",
		os: "windows",
		status: "installed",
	});
	expect(app.errors()).toEqual([]);
});

test("installs with the picks of the dialog", async () => {
	const app = await show("modstest.game/previous", { registry: modsRegistry });
	const { screen, user } = app;
	await app.press("Install");
	const dialog = within(
		await screen.findByRole("dialog", { name: "Installation details" }),
	);
	const radio = (name: RegExp) =>
		dialog.getByRole<HTMLInputElement>("radio", { name });
	expect(radio(/GitHub raw files/).checked).toBe(true);
	expect(radio(/Client A/).checked).toBe(true);
	// A browser ticks one radio per name, in the hidden dialogs too
	const pickers = [
		...document.querySelectorAll<HTMLInputElement>("input[type=radio]"),
	].filter((input) => input.labels?.[0]?.textContent?.includes("Client A"));
	expect(pickers.length).toBeGreaterThan(1);
	expect(new Set(pickers.map(({ name }) => name)).size).toBe(pickers.length);
	await user.click(dialog.getByRole("radio", { name: /^GitHub$/ }));
	await user.click(radio(/Client B/));
	expect(radio(/Client B/).checked).toBe(true);
	// The bonus needs the update at 1.2, which it checks along
	await user.click(dialog.getByRole("switch", { name: /Bonus pack/ }));
	expect(dialog.getAllByText(/1\.2/).length).toBeGreaterThan(0);
	const download = dialog.getByRole<HTMLButtonElement>("button", {
		name: "Download",
	});
	await waitFor(() => expect(download.disabled).toBe(false));
	await user.click(download);

	await waitFor(() => expect(app.urls()).toHaveLength(5));
	expect(app.urls().map((url) => String(url).split("/").pop())).toEqual(
		expect.arrayContaining([
			"Windows.gitignore",
			"Linux.gitignore",
			"LICENSE",
			"Python.gitignore",
			"Rust.gitignore",
		]),
	);
	await waitFor(() =>
		expect(app.entry()).toMatchObject({
			choices: { source: "github" },
			mods: { "client-a": false, "client-b": true, bonus: true },
			modVersions: { update: "1.2" },
		}),
	);
});

test("the sidebar notices a game's file that a mod brings later", async () => {
	const app = await show("modstest.game/main", {
		registry: modsRegistry,
		commands: {
			download_file: async ({ dir, path }) => {
				// Long after the game's own files, which make it "installed"
				if (path === "ClientA.exe")
					await new Promise((resolve) => setTimeout(resolve, 300));
				app.backend.files.write(`${dir}\\${path}`, "program");
				return null;
			},
		},
	});
	await app.press("Install");
	const dialog = within(
		await app.screen.findByRole("dialog", { name: "Installation details" }),
	);
	const download = dialog.getByRole("button", { name: "Download" });
	await waitFor(() => expect(download).toHaveProperty("disabled", false));
	await app.user.click(download);
	expect(await app.button("Launch")).toBeTruthy();
	await waitFor(() =>
		expect(app.screen.queryByText("Not installed")).toBeNull(),
	);
});

test("a version that replaces another says so first", async () => {
	const app = await show("modstest.game/previous", {
		registry: modsRegistry,
		files: saved("modstest.game", "main", "ClientA.exe", {
			mods: { "client-a": true },
		}),
	});
	await app.press("Install");
	expect(await app.button("Switch version")).toBeTruthy();
	expect(
		app.screen.getByText(/Version Main is uninstalled first/),
	).toBeTruthy();
});

test("launches an installed game with its arguments", async () => {
	const app = await show("test.game/two", {
		files: saved("test.game", "two", "Game.exe", {
			launchArgs: "-mine",
			argsMode: "append",
		}),
	});
	await app.press("Launch");
	await waitFor(() =>
		expect(app.backend.callsOf("start_game")).toHaveLength(1),
	);
	expect(app.backend.callsOf("start_game")[0]?.request).toMatchObject({
		dir: `${GAMES}\\test.game\\two`,
		executable: "Game.exe",
		args: ["-console", "-mine"],
		variant: "windows",
	});
	expect(await app.button("Starting")).toHaveProperty("disabled", true);
	expect(app.errors()).toEqual([]);
});

test("a link's launch asks when it brings arguments", async () => {
	const { default: BRAND } = await import("#lib/core/brand.js");
	const link = `${BRAND.scheme}://apps/test.game/instances/two/launch?args=-connect%201.2.3.4`;
	const app = await show("test.game/two", {
		files: saved("test.game", "two", "Game.exe"),
		commands: { take_start_link: () => [link] },
	});
	const dialog = await app.screen.findByRole("dialog");
	expect(app.backend.callsOf("start_game")).toHaveLength(0);
	await app.user.click(within(dialog).getByRole("button", { name: "Launch" }));
	await waitFor(() =>
		expect(app.backend.callsOf("start_game")).toHaveLength(1),
	);
	expect(app.backend.callsOf("start_game")[0]?.request).toMatchObject({
		args: ["-console", "-connect", "1.2.3.4"],
	});
});

test("a running game can be stopped", async () => {
	let stopped = false;
	const app = await show("test.game/two", {
		files: saved("test.game", "two", "Game.exe"),
		commands: {
			watch_games: ({ channel }) =>
				(channel as { onmessage: (keys: string[]) => void }).onmessage(
					stopped ? [] : ["test.game/two"],
				),
			stop_game: () => {
				stopped = true;
				return 1;
			},
		},
	});
	const stop = await app.button("Hold to stop");
	// As assistive technology does, which can't hold it
	act(() => stop.click());
	expect(await app.button("Launch")).toBeTruthy();
	expect(app.backend.callsOf("stop_game")).toMatchObject([
		{ dir: `${GAMES}\\test.game\\two`, executable: "Game.exe" },
	]);
});

test("shows a download's progress, pauses it and goes on", async () => {
	const download = slowDownload();
	const app = await show("test.game/two", {
		commands: {
			download_file: download.command,
			cancel_download: download.cancel,
		},
	});
	await app.press("Install");
	const dialog = await app.screen.findByRole("dialog");
	await within(dialog).findByText("3.00 MB");
	await app.user.click(
		within(dialog).getByRole("button", { name: "Download" }),
	);
	await waitFor(() => expect(download.runs).toHaveLength(1));
	download.runs[0]?.send("downloadStarted", { totalBytes: 4 * 1024 ** 2 });
	download.runs[0]?.send("chunkCompleted", { bytes: 1024 ** 2 });

	const bar = await app.screen.findByRole("progressbar", {
		name: "Downloading",
	});
	await waitFor(() => expect(bar.getAttribute("aria-valuenow")).toBe("25"));
	expect(app.screen.getByText("1.00 MB of 4.00 MB")).toBeTruthy();
	expect(app.screen.queryByRole("button", { name: "Launch" })).toBeNull();

	await app.press("Pause");
	expect(
		await app.screen.findByRole("progressbar", { name: "Paused" }),
	).toBeTruthy();
	await app.press("Resume");
	await waitFor(() => expect(download.runs).toHaveLength(2));
	app.backend.files.write(
		`${app.entry<{ installPath: string }>()?.installPath}\\Game.exe`,
		"x",
	);
	download.runs[1]?.done();
	expect(await app.button("Launch")).toBeTruthy();
});

test("shows how far an archive is unpacked", async () => {
	const download = slowDownload();
	const app = await show("test.game/two", {
		commands: { download_file: download.command },
	});
	await app.press("Install");
	const dialog = await app.screen.findByRole("dialog");
	await within(dialog).findByText("3.00 MB");
	await app.user.click(
		within(dialog).getByRole("button", { name: "Download" }),
	);
	await waitFor(() => expect(download.runs).toHaveLength(1));
	const [run] = download.runs;
	run?.send("downloadStarted", { totalBytes: 1024 ** 2 });
	run?.send("chunkCompleted", { bytes: 1024 ** 2 });
	run?.send("downloadUnpacking");

	// Nothing says how far yet: the bar has no value
	const bar = await app.screen.findByRole("progressbar", {
		name: "Unpacking",
	});
	expect(bar.getAttribute("aria-valuenow")).toBeNull();

	run?.send("workProgress", {
		phase: "unpacking",
		file: "data.pak",
		done: 1024 ** 2,
		total: 4 * 1024 ** 2,
	});
	await waitFor(() => expect(bar.getAttribute("aria-valuenow")).toBe("25"));
	expect(app.screen.getByText("1.00 MB of 4.00 MB")).toBeTruthy();
	expect(app.screen.getByText("data.pak")).toBeTruthy();

	run?.send("workProgress", {
		phase: "checking",
		file: "data.pak",
		done: 0,
		total: 10,
	});
	expect(
		await app.screen.findByRole("progressbar", { name: "Verifying files" }),
	).toBeTruthy();
});

test("cancelling a download asks first", async () => {
	const download = slowDownload();
	const app = await show("test.game/two", {
		commands: {
			download_file: download.command,
			cancel_download: download.cancel,
		},
	});
	await app.press("Install");
	const dialog = await app.screen.findByRole("dialog");
	await within(dialog).findByText("3.00 MB");
	await app.user.click(
		within(dialog).getByRole("button", { name: "Download" }),
	);
	await waitFor(() => expect(download.runs).toHaveLength(1));
	const [cancel] = await app.screen.findAllByRole("button", {
		name: "Cancel download",
	});
	await app.user.click(cancel as HTMLElement);
	const question = await app.screen.findByRole("dialog", {
		name: "Cancel downloading Two?",
	});
	await app.user.click(
		within(question).getByRole("button", { name: "Cancel download" }),
	);
	expect(await app.button("Resume download")).toBeTruthy();
	expect(app.screen.queryByRole("progressbar")).toBeNull();
	await waitFor(() =>
		expect(app.backend.callsOf("cancel_download").length).toBeGreaterThan(0),
	);
});

test("a failed download says why and can be retried", async () => {
	let works = false;
	const app = await show("test.game/two", {
		commands: {
			download_file: ({ dir, path }) => {
				if (!works) throw { key: "errors.download.http_failed" };
				app.backend.files.write(`${dir}\\${path}`, "program");
				return null;
			},
		},
	});
	await app.press("Install");
	const dialog = await app.screen.findByRole("dialog");
	await within(dialog).findByText("3.00 MB");
	await app.user.click(
		within(dialog).getByRole("button", { name: "Download" }),
	);
	expect((await app.screen.findByRole("alert")).textContent).toContain(
		"The server did not send the file.",
	);
	works = true;
	await app.press("Retry");
	expect(await app.button("Launch")).toBeTruthy();
	expect(app.screen.queryByRole("alert")).toBeNull();
});

test("offers an update and installs it", async () => {
	const app = await show("test.game/one", {
		files: saved("test.game", "one", "Game.exe", {
			checksums: { "https://files.example.com/Game.exe": "b".repeat(64) },
		}),
		commands: { download_file: ({ checksum }) => checksum },
	});
	expect(await app.screen.findAllByText("Update available")).toBeTruthy();
	await app.press("Update");
	await waitFor(() => expect(app.urls()).toHaveLength(1));
	await waitFor(() =>
		expect(app.screen.queryByText("Update available")).toBeNull(),
	);
	expect(await app.button("Launch")).toBeTruthy();
	expect(app.backend.callsOf("start_game")).toHaveLength(0);
});

test("offers the missing tool before a launch", async () => {
	const app = await show("test.rom/main", {
		files: saved("test.rom", "main", "game.nro"),
		commands: {
			download_file: ({ dir, path }) => {
				app.backend.files.write(`${dir}\\${path}`, "program");
				return null;
			},
		},
	});
	await app.press("Launch");
	const offer = await app.screen.findByRole("dialog", {
		name: "Install The first tool?",
	});
	expect(app.backend.callsOf("start_game")).toHaveLength(0);
	await app.user.click(
		within(offer).getByRole("button", { name: "Install The first tool" }),
	);
	await waitFor(() =>
		expect(app.backend.callsOf("start_game")).toHaveLength(1),
	);
	expect(app.urls()).toEqual(["https://files.example.com/first/tool.exe"]);
	expect(app.backend.callsOf("start_game")[0]?.request).toMatchObject({
		executable: "tool.exe",
		args: ["-g", `${GAMES}\\test.rom\\main\\game.nro`],
	});
});

test("picks the tool a game opens in", async () => {
	const app = await show("test.rom/main", {
		files: saved("test.rom", "main", "game.nro"),
	});
	await app.press(/^Opens in The first tool/);
	await app.user.click(
		await app.screen.findByRole("menuitem", { name: /The second tool/ }),
	);
	expect(await app.button(/^Opens in The second tool/)).toBeTruthy();
	await waitFor(() =>
		expect(app.entry()).toMatchObject({ tool: "test.second" }),
	);
});

test("asks for the mod the game needs, and installs it", async () => {
	const app = await show("modstest.game/main", {
		registry: modsRegistry,
		files: saved("modstest.game", "main", "base\\readme.txt"),
		commands: {
			download_file: ({ dir, path }) => {
				app.backend.files.write(`${dir}\\${path}`, "program");
				return null;
			},
		},
	});
	await app.press("Choose Game client");
	const dialog = within(
		await app.screen.findByRole("dialog", {
			name: "Choose a mod to start the game",
		}),
	);
	await app.user.click(dialog.getByRole("radio", { name: /Client B/ }));
	await app.user.click(dialog.getByRole("button", { name: "Install" }));
	expect(await app.button("Launch")).toBeTruthy();
	expect(app.urls().map((url) => String(url).split("/").pop())).toEqual([
		"LICENSE",
	]);
	expect(app.entry()).toMatchObject({ mods: { "client-b": true } });
});

test("a launch that fails says why, and can be tried again", async () => {
	const app = await show("test.game/two", {
		files: saved("test.game", "two", "Game.exe"),
		commands: {
			start_game: () => {
				throw "no such program";
			},
		},
	});
	await app.press("Launch");
	await waitFor(() => expect(app.errors()).toHaveLength(1));
	expect(app.errors()[0]).toBe("Failed to launch the game.");
	await waitFor(async () =>
		expect(await app.button("Launch")).toHaveProperty("disabled", false),
	);
});

test("another version of the game shows its own state", async () => {
	const app = await show("test.game/two", {
		files: saved("test.game", "two", "Game.exe"),
	});
	expect(await app.button("Launch")).toBeTruthy();
	const { navigate } = await import("wouter/use-browser-location");
	act(() => navigate("/apps/test.game/instances/one"));
	expect(await app.button("Install")).toBeTruthy();
	expect(app.screen.queryByRole("button", { name: "Launch" })).toBeNull();
	act(() => navigate("/apps/test.game/instances/two"));
	expect(await app.button("Launch")).toBeTruthy();
});

test("an update stays with the version it is for", async () => {
	const app = await show("test.game/one", {
		files: {
			...saved("test.game", "one", "Game.exe", {
				checksums: { "https://files.example.com/Game.exe": "b".repeat(64) },
			}),
			...saved("test.game", "three", "Game.exe"),
		},
		commands: {
			scoped_checksums: ({ downloads }) => {
				const asked = downloads as { url: string; checksum: string }[];
				// The other version's check gets no answer
				return asked.some(({ url }) => url.endsWith("Three.exe"))
					? new Promise(() => {})
					: asked.map(({ checksum }) => checksum);
			},
		},
	});
	expect(await app.button("Update")).toBeTruthy();
	const { navigate } = await import("wouter/use-browser-location");
	act(() => navigate("/apps/test.game/instances/three"));
	expect(
		await app.screen.findByText("Three", { selector: "h1 + p" }),
	).toBeTruthy();
	expect(await app.button("Launch")).toBeTruthy();
	expect(app.screen.queryByRole("button", { name: "Update" })).toBeNull();
});

test("another platform starts from the mods' own sources again", async () => {
	const app = await show("test.both/main", { os: "linux" });
	await app.press("Install");
	const dialog = within(
		await app.screen.findByRole("dialog", { name: "Installation details" }),
	);
	const asked = () =>
		app.backend.callsOf("probe_download_size").map(({ url }) => url);
	const pick = async (select: RegExp, option: RegExp) => {
		await app.user.click(await dialog.findByRole("combobox", { name: select }));
		await app.user.click(await dialog.findByRole("option", { name: option }));
	};
	await pick(/Extra source/, /second/);
	await waitFor(() =>
		expect(asked()).toContain("https://files.example.com/second/extra.txt"),
	);
	const source = dialog.getByRole("combobox", { name: "Extra source" });
	expect(source.textContent).toBe("The second source");
	await pick(/Platform/, /Proton/);
	await waitFor(() => expect(source.textContent).toBe("The first source"));
	expect(await dialog.findByText("6.00 MB")).toBeTruthy();
	// Each size is asked for once
	expect(asked()).toEqual([
		"https://files.example.com/game",
		"https://files.example.com/first/extra.txt",
		"https://files.example.com/second/extra.txt",
	]);
});

test("a missing required mod installs at the version picked for it", async () => {
	const builds = (id: string) =>
		["NVIDIA", "AMD"].map((name) => ({
			id: name.toLowerCase(),
			name,
			tasks: [file(`${id}-${name}.exe`, { path: `${id}.exe` })],
		}));
	const app = await show("test.group/main", {
		registry: {
			...registry,
			apps: [
				{
					id: "test.group",
					name: "Test group",
					assets,
					launch: {},
					modGroups: [
						{ id: "client", name: "Client", exclusive: true, required: true },
					],
					mods: ["a", "b"].map((id) => ({
						id,
						name: `Client ${id}`,
						group: "client",
						launch: { executable: `${id}.exe` },
						versions: builds(id),
					})),
					instances: [{ version: "main", tasks: [file("data.bin")] }],
				},
			],
		},
		files: saved("test.group", "main", "data.bin"),
	});
	await app.press("Choose Client");
	const dialog = within(
		await app.screen.findByRole("dialog", {
			name: "Choose a mod to start the game",
		}),
	);
	await app.user.click(dialog.getByRole("radio", { name: "Client b" }));
	// Only the picked mod's versions
	await app.user.click(dialog.getByRole("combobox", { name: "Version" }));
	await app.user.click(dialog.getByRole("option", { name: "AMD" }));
	await app.user.click(dialog.getByRole("button", { name: "Install" }));
	await waitFor(() =>
		expect(app.urls()).toEqual(["https://files.example.com/b-AMD.exe"]),
	);
	expect(app.entry()).toMatchObject({
		mods: { a: false, b: true },
		modVersions: { b: "amd" },
	});
	expect(app.errors()).toEqual([]);
});

test("picks startup presets by the Launch button", async () => {
	const [game] = registry.apps;
	const app = await show("test.game/one", {
		registry: {
			...registry,
			apps: [
				{
					...game,
					presetGroups: [{ id: "display", name: "Display", exclusive: true }],
					presets: [
						{ id: "full", name: "Full", args: "-full", group: "display" },
						{ id: "win", name: "Windowed", args: "-win", group: "display" },
						{ id: "log", name: "Logging", args: "-log", default: true },
					],
				},
			],
		},
		files: saved("test.game", "one", "Game.exe"),
	});
	const { user, screen } = app;
	const pick = async (button: RegExp, item: string | RegExp) => {
		await app.press(button);
		const menu = within(await screen.findByRole("menu"));
		expect(menu.getByText("Display")).toBeTruthy();
		await user.click(menu.getByRole("menuitem", { name: item }));
	};
	// The default is in use until another pick
	await pick(/^Starts with Logging:/, "Full");
	await pick(/^Starts with Full, Logging:/, "Windowed");
	await app.button(/^Starts with Windowed, Logging:/);
	expect(app.entry()).toMatchObject({ launchPresets: ["log", "win"] });
	await pick(/^Starts with Windowed, Logging:/, /^Logging/);
	await pick(/^Starts with Windowed:/, "None");
	await app.button("Pick startup presets");
	expect(app.entry()).toMatchObject({ launchPresets: [] });
	expect(app.errors()).toEqual([]);
});

test("picks the presets of the tool a game opens in", async () => {
	const [first, second] = registry.tools;
	const options = {
		registry: {
			...registry,
			tools: [
				{
					...first,
					presetGroups: [{ id: "build", name: "Build", exclusive: true }],
					presets: [
						{ id: "log", name: "Logging", args: "-log" },
						{
							id: "netplay",
							name: "Netplay",
							group: "build",
							executable: "netplay.exe",
						},
					],
				},
				second,
			],
		},
		files: {
			...saved("test.rom", "main", "game.nro"),
			...saved("test.first", "app", "tool.exe"),
			[`${GAMES}\\test.first\\app\\netplay.exe`]: "program",
		},
	};
	const app = await show("test.rom/main", options);
	const { user, screen, backend } = app;
	const toolEntry = () =>
		backend.files.json("C:\\Config\\library\\test.first\\app.json");
	// The tool runs with another game: its program stays the one to find
	backend.on("running_games", ({ targets }) =>
		(targets as { key: string }[]).map(({ key }) => key),
	);
	await app.press("Pick startup presets");
	await user.click(await screen.findByRole("menuitem", { name: "Netplay" }));
	await waitFor(() =>
		expect(app.errors()).toEqual([expect.stringMatching(/already running/)]),
	);
	expect(toolEntry()).not.toHaveProperty("launchPresets");

	backend.on("running_games", () => []);
	await app.press("Pick startup presets");
	const menu = within(await screen.findByRole("menu"));
	expect(
		menu.getByText("The first tool - for every game it opens"),
	).toBeTruthy();
	await user.click(menu.getByRole("menuitem", { name: "Netplay" }));
	await app.button(/^Starts with Netplay:/);
	expect(toolEntry()).toMatchObject({ launchPresets: ["netplay"] });
	expect(app.entry()).not.toHaveProperty("launchPresets");
	await app.press("Launch");
	await waitFor(() =>
		expect(backend.callsOf("start_game")).toMatchObject([
			{ request: { executable: "netplay.exe" } },
		]),
	);
	expect(app.errors()).toHaveLength(1);
});
