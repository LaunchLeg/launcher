// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import registry from "../../docs/examples/mods-test-registry.json";

const game = (settings: object = {}) => ({
	appId: "modstest.game",
	instanceId: "main",
	appName: "Mods test game",
	instanceName: "Main",
	os: "windows",
	installPath: "C:\\Games\\modstest.game\\main",
	status: "installed",
	...settings,
});

test("saves a switch in the settings at once", async () => {
	const { screen, user, backend } = await renderApp("/settings/launcher", {
		registry,
	});
	await user.click(
		await screen.findByRole("switch", { name: "Controller navigation" }),
	);
	await waitFor(() =>
		expect([...backend.preferences.values()]).toContain(false),
	);
});

test("shows an installed game's page", async () => {
	const { screen } = await renderApp("/apps/modstest.game/instances/main", {
		registry,
		files: { "C:\\Config\\library\\modstest.game\\main.json": game() },
	});
	expect(await screen.findByRole("button", { name: "Launch" })).toBeTruthy();
});

test.each([
	["Downloads", "downloads"],
	["Settings", "launcher"],
])(
	"opens %s from the sidebar in the open game's settings",
	async (name, section) => {
		const page = "/apps/modstest.game/instances/main";
		const { screen, user } = await renderApp(page, {
			registry,
			files: { "C:\\Config\\library\\modstest.game\\main.json": game() },
		});
		const menu = await screen.findByRole("navigation", { name: "Main menu" });
		await user.click(within(menu).getByRole("link", { name }));
		await waitFor(() =>
			expect(window.location.pathname).toBe(`${page}/settings/${section}`),
		);
		expect(
			await screen.findByRole("navigation", { name: "Settings sections" }),
		).toBeTruthy();
	},
);
