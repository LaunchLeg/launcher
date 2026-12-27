// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { folderOf, games, installed } from "#/test/games.js";

/* Ctrl K: see components/shell/palette */

const show = async () => {
	const app = await renderApp("/library", {
		registry: games,
		files: installed("alpha"),
	});
	await app.screen.findByRole("navigation", { name: "Main menu" });
	await app.user.keyboard("{Control>}k{/Control}");
	const search = await app.screen.findByRole("combobox", {
		name: "Search everything",
	});
	const options = () =>
		within(app.screen.getByRole("listbox", { name: "Search everything" }))
			.queryAllByRole("option")
			.map((option) => option.textContent);
	return { ...app, search, options };
};

test("launches the first game found with Enter", async () => {
	const { backend, user, search, options, screen } = await show();
	expect(options()[0]).toBe("Launch Alpha");
	await user.type(search, "alp");
	expect(options()).toEqual([
		"Launch Alpha",
		"Alpha",
		"Open folder: Alpha",
		"Settings: Alpha",
	]);
	await user.keyboard("{Enter}");
	await waitFor(() => expect(backend.callsOf("start_game")).toHaveLength(1));
	expect(screen.queryByRole("combobox")).toBeNull();
});

test("opens a folder, and a game that isn't installed", async () => {
	const { backend, user, search, options, screen } = await show();
	await user.type(search, "open folder");
	await user.click(screen.getByRole("option", { name: "Open folder: Alpha" }));
	await waitFor(() =>
		expect(backend.callsOf("open_path")).toMatchObject([
			{ path: folderOf("alpha") },
		]),
	);
	await user.keyboard("{Control>}k{/Control}");
	await user.type(
		await screen.findByRole("combobox", { name: "Search everything" }),
		"beta",
	);
	expect(options()).toEqual(["Beta"]);
	await user.keyboard("{Enter}");
	await waitFor(() =>
		expect(window.location.pathname).toMatch(/^\/apps\/beta/),
	);
});

test("goes to a setting on its page, and says when nothing is found", async () => {
	const { user, search, screen } = await show();
	await user.type(search, "qwertyuiop");
	expect(screen.getByText("Nothing found for “qwertyuiop”")).toBeTruthy();
	await user.clear(search);
	await user.type(search, "keep the computer");
	await user.keyboard("{Enter}");
	const setting = await screen.findByRole("switch", {
		name: /^Keep the computer awake/,
	});
	await waitFor(() => expect(document.activeElement).toBe(setting));
	expect(window.location.pathname).toBe("/settings/launcher");
});

test("lists the settings its pages have", async () => {
	for (const page of ["launcher", "downloads"] as const) {
		const app = await renderApp(`/settings/${page}`, {
			registry: games,
			files: installed("alpha"),
		});
		const { SETTINGS } = await import("#lib/settings/index.js");
		const { translate } = await import("#lib/core/i18n.js");
		await app.screen.findAllByRole("combobox");
		for (const { label } of SETTINGS.filter(
			(setting) => setting.page === page && !setting.needs,
		))
			await waitFor(() =>
				expect(
					[...document.querySelectorAll("[data-setting-label]")].map((node) =>
						node.textContent?.trim(),
					),
				).toContain(translate(label)),
			);
	}
});
