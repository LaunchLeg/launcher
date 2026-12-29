// @vitest-environment happy-dom
import { waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { games, installed } from "#/test/games.js";

/* A mod with files before every launch, which the registry added later */

const url = "https://files.example.com/anticheat.dll";
const registry = {
	...games,
	apps: [
		{
			...games.apps[0],
			mods: [
				{
					id: "ac",
					name: "Anti-cheat",
					default: true,
					when: "launch",
					tasks: [{ type: "download", source: "https", url, path: "bin/" }],
				},
			],
		},
	],
};

const show = async () => {
	const app = await renderApp("/apps/alpha/instances/main", {
		registry,
		files: installed("alpha"),
		commands: {
			file_versions: () => ['"1"'],
			start_game: () => "native",
			download_file: () => null,
		},
	});
	return {
		...app,
		launch: async () =>
			app.user.click(await app.screen.findByRole("button", { name: "Launch" })),
		press: async (name: string) =>
			app.user.click(await app.screen.findByRole("button", { name })),
		calls: (command: string) => app.backend.callsOf(command).length,
	};
};

test("asks before its files come, and brings them once allowed", async () => {
	const app = await show();
	await app.launch();
	await app.screen.findByText("Allow these mods?");
	expect(app.screen.getByText("From files.example.com")).toBeTruthy();
	expect(app.calls("download_file")).toBe(0);
	await app.press("Allow and launch");
	await waitFor(() => expect(app.calls("start_game")).toBe(1));
	expect(app.calls("download_file")).toBe(1);
});

test("starts without it when the player says so", async () => {
	const app = await show();
	await app.launch();
	await app.press("Launch without them");
	await waitFor(() => expect(app.calls("start_game")).toBe(1));
	expect(app.calls("download_file")).toBe(0);
});
