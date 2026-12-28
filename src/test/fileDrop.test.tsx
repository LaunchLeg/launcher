// @vitest-environment happy-dom
import { act, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import type { Backend } from "#/test/backend.js";
import { games, installed } from "#/test/games.js";

const REGISTRY = "C:\\Downloads\\more.json";
const PROFILE = "C:\\Downloads\\mine.json";
const profile = {
	format: "mod-profile",
	version: 1,
	app: "alpha",
	name: "Mine",
	mods: {},
};
const files = {
	...installed("alpha"),
	[REGISTRY]: { ...games, id: "more", name: "More games" },
	[PROFILE]: profile,
};

const drag = (backend: Backend, event: "enter" | "drop", ...paths: string[]) =>
	act(async () => {
		await backend.emit(`tauri://drag-${event}`, {
			paths,
			position: { x: 0, y: 0 },
		});
	});

/**
 * Holds a file over the window until the page says it takes it: the page
 * starts to listen a moment after it is shown, and misses what came before.
 */
const hold = (
	{ screen, backend }: Awaited<ReturnType<typeof renderApp>>,
	path: string,
) =>
	vi.waitFor(
		async () => {
			await drag(backend, "enter", path);
			screen.getByText(`Drop to open ${path.split("\\").at(-1)}`);
		},
		{ timeout: 10_000 },
	);

test("a dropped registry opens to look at, and is added only then", async () => {
	const app = await renderApp("/browse", { registry: games, files });
	const { screen, backend } = app;
	await screen.findAllByText("Alpha");
	await hold(app, REGISTRY);
	await drag(backend, "enter", "C:\\Downloads\\film.mp4");
	expect(screen.queryByText(/^Drop to open/)).toBeNull();

	await drag(backend, "drop", REGISTRY);
	const dialog = await screen.findByRole("dialog");
	expect(await within(dialog).findByText("More games")).toBeTruthy();
	expect(backend.files.list("C:\\Config\\registries")).toHaveLength(1);
	// Another one waits until this one is answered
	await drag(backend, "enter", REGISTRY);
	expect(screen.queryByText(/^Drop to open/)).toBeNull();
});

test("a mod profile dropped elsewhere says where it goes", async () => {
	const app = await renderApp("/browse", { registry: games, files });
	const { screen, backend } = app;
	await screen.findAllByText("Alpha");
	await hold(app, PROFILE);
	await drag(backend, "drop", PROFILE);
	await waitFor(() =>
		expect(backend.callsOf("plugin:dialog|message")[0]?.message).toMatch(
			/This is a mod profile/,
		),
	);
});

test("the mods page takes archives and profiles", async () => {
	const app = await renderApp("/apps/alpha/instances/main/settings/mods", {
		registry: games,
		files,
	});
	const { screen, user, backend } = app;
	await screen.findByRole("button", { name: "Add mod" });
	await hold(app, "C:\\Downloads\\Cool Skin.zip");
	await drag(backend, "drop", "C:\\Downloads\\Cool Skin.zip");
	const add = await screen.findByRole("dialog");
	expect(within(add).getByDisplayValue("Cool Skin")).toBeTruthy();
	expect(add.textContent).toContain("Cool Skin.zip");
	await user.click(within(add).getByRole("button", { name: "Close" }));

	await drag(backend, "drop", PROFILE);
	const profiles = await screen.findByRole("dialog");
	// Read into the field; imported only by its button
	expect(profiles.querySelector("textarea")?.value).toContain('"Mine"');
	expect(
		within(profiles).getByRole("button", { name: "Import" }),
	).toHaveProperty("disabled", false);
});
