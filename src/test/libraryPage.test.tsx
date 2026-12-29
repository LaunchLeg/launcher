// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { games, installed } from "#/test/games.js";

const [alpha] = games.apps;
const twoVersions = {
	...games,
	apps: [
		{
			...alpha,
			name: "Żółta Łódź",
			instances: ["2.0", "1.0"].map((version) => ({
				...alpha.instances[0],
				version,
				name: undefined,
			})),
		},
	],
};

const version = (instanceId: string, settings: object) => ({
	[`C:\\Config\\library\\alpha\\${instanceId}.json`]: {
		appId: "alpha",
		instanceId,
		appName: "Alpha",
		os: "windows",
		installPath: `C:\\Games\\alpha\\${instanceId}`,
		status: "installed",
		...settings,
	},
	[`C:\\Games\\alpha\\${instanceId}\\Game.exe`]: "game",
});

test.each([
	["installed too", { status: "installed" }],
	["not finished", { status: "incomplete" }],
])(
	"continues the version played last, with a newer one %s",
	async (_, newer) => {
		const { screen, user, backend } = await renderApp("/library", {
			registry: twoVersions,
			files: {
				...version("2.0", newer),
				...version("1.0", { lastLaunchedAt: "2026-12-20T10:00:00.000Z" }),
			},
			commands: { start_game: () => "native" },
		});
		const hero = (await screen.findByText("Continue playing")).closest(
			"section",
		);
		if (!hero) throw new Error("no hero");
		expect(within(hero).getByText(/Version 1\.0/)).toBeTruthy();
		await user.click(within(hero).getByRole("button", { name: "Launch" }));
		await waitFor(() => expect(backend.callsOf("start_game")).toHaveLength(1));
		expect(JSON.stringify(backend.callsOf("start_game")[0])).toContain(
			"alpha\\\\1.0",
		);
		// The library stays open
		await screen.findByRole("button", { name: "Starting" });
		expect(window.location.pathname).toBe("/library");
	},
);

test("opens the game's page when it can't be launched", async () => {
	const { screen, user, backend } = await renderApp("/library", {
		registry: {
			...games,
			tools: [
				{
					id: "tool",
					name: "Tool",
					assets: { logo: "/logo.svg" },
					platforms: ["switch"],
					launch: { executable: "Tool.exe" },
					run: { args: ["{file}"] },
					tasks: alpha.instances[0].tasks,
				},
			],
			apps: [{ ...alpha, platform: "switch", launch: { file: "Game.exe" } }],
		},
		files: installed("alpha", { lastLaunchedAt: "2026-12-20T10:00:00.000Z" }),
	});
	const hero = (await screen.findByText("Continue playing")).closest("section");
	if (!hero) throw new Error("no hero");
	await user.click(within(hero).getByRole("button", { name: "Launch" }));
	// It needs a tool, which its page offers
	await screen.findByRole("button", { name: "Install Tool" });
	expect(window.location.pathname).toBe("/apps/alpha/instances/main");
	expect(backend.callsOf("start_game")).toEqual([]);
});

test("finds a game typed without its Polish letters", async () => {
	const { screen, user } = await renderApp("/library", {
		registry: twoVersions,
		files: version("1.0", {}),
	});
	const search = await screen.findByRole("searchbox");
	await user.type(search, "lodz");
	const mark = await waitFor(() => {
		const found = document.querySelector("main mark");
		if (!found) throw new Error("nothing marked");
		return found;
	});
	expect(mark.textContent).toBe("Łódź");
	await user.clear(search);
	await user.type(search, "nothing like it");
	await waitFor(() => expect(document.querySelector("main mark")).toBeNull());
});

test("writes only what changes when many games have to", async () => {
	const versions = ["1", "2", "3", "4", "5", "6"];
	let written = 0;
	const { backend } = await renderApp("/library", {
		registry: {
			...games,
			apps: [
				{
					...alpha,
					name: "Renamed",
					instances: versions.map((version) => ({
						...alpha.instances[0],
						version,
					})),
				},
			],
		},
		files: Object.assign({}, ...versions.map((id) => version(id, {}))),
		commands: {
			// As slow as a disk, so the changes wait for each other
			"plugin:fs|rename": async ({ oldPath, newPath }) => {
				await new Promise((resolve) => setTimeout(resolve, 5));
				const text = backend.files.read(String(oldPath)) ?? "";
				backend.files.remove(String(oldPath));
				backend.files.write(String(newPath), text);
				if (String(newPath).includes("\\library\\")) written++;
			},
		},
	});
	await waitFor(() => {
		for (const id of versions)
			expect(
				backend.files.json(`C:\\Config\\library\\alpha\\${id}.json`),
			).toMatchObject({ appName: "Renamed", registryId: "games" });
	});
	await new Promise((resolve) => setTimeout(resolve, 200));
	// Its registry, and what it is remembered by
	expect(written).toBe(versions.length * 2);
});

const shelfOf = (names: string[]) => ({
	favourites: [],
	collections: names.map((name) => ({ id: name, name, games: [] })),
});

test("a few collections are buttons, more are a list to pick from", async () => {
	const few = await renderApp("/library", {
		registry: games,
		files: installed("alpha"),
		preferences: { shelf: shelfOf(["One", "Two", "Three"]) },
	});
	expect(await few.screen.findByRole("button", { name: "Two" })).toBeTruthy();
	expect(
		few.screen.queryByRole("combobox", { name: "Collections" }),
	).toBeNull();

	const { screen, user } = await renderApp("/library", {
		registry: games,
		files: installed("alpha"),
		preferences: { shelf: shelfOf(["One", "Two", "Three", "Four"]) },
	});
	const list = await screen.findByRole("combobox", { name: "Collections" });
	expect(screen.queryByRole("button", { name: "Two" })).toBeNull();
	await user.click(list);
	await user.click(screen.getByRole("option", { name: "Two" }));
	expect(list.textContent).toBe("Two");

	await user.click(screen.getByRole("button", { name: 'Manage "Two"' }));
	await user.click(await screen.findByRole("menuitem", { name: "Rename" }));
	expect(await screen.findByRole("dialog", { name: "Rename" })).toBeTruthy();
	expect(screen.getByDisplayValue("Two")).toBeTruthy();
});

test("says a filter hides the games of another platform", async () => {
	const { screen, user } = await renderApp("/library", {
		registry: {
			...games,
			apps: games.apps.map((app) =>
				app.id === "beta" ? { ...app, platform: "switch" } : app,
			),
		},
		preferences: {
			libraryFilter: "favourites",
			libraryPlatform: "switch",
			shelf: {
				favourites: [{ key: "alpha", ids: ["alpha"] }],
				collections: [],
			},
		},
		files: {
			...installed("alpha"),
			...installed("beta"),
		},
	});
	expect(
		await screen.findByText("No games for this platform here"),
	).toBeTruthy();
	await user.click(screen.getByRole("button", { name: "Show all games" }));
	expect((await screen.findAllByText("Alpha")).length).toBeGreaterThan(0);
});
