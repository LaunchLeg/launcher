// @vitest-environment happy-dom
import { waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { games, installed } from "#/test/games.js";

test("names a save backup and locks it", async () => {
	const backup = {
		file: "one.zip",
		instanceId: "main",
		reason: "manual",
		created: Date.UTC(2026, 11, 20),
		size: 10,
		files: 1,
		unchanged: false,
		name: "",
		locked: false,
	};
	const { screen, user, backend } = await renderApp(
		"/apps/alpha/instances/main/settings/instance",
		{
			registry: games,
			files: installed("alpha"),
			commands: {
				list_save_backups: () => [{ ...backup }],
				label_save_backup: ({ name, locked }) => {
					Object.assign(backup, { name, locked });
				},
			},
		},
	);
	await user.click(await screen.findByRole("button", { name: /^Name of the/ }));
	await user.type(
		screen.getByRole("textbox", { name: /^Name of the/ }),
		" Before the boss {Enter}",
	);
	await screen.findByText("Before the boss");
	await user.click(screen.getByRole("button", { name: /^Lock the backup/ }));
	await waitFor(() =>
		expect(
			screen
				.getByRole("button", { name: /^Lock the backup/ })
				.getAttribute("aria-pressed"),
		).toBe("true"),
	);
	expect(backend.callsOf("label_save_backup").at(-1)).toEqual({
		appId: "alpha",
		file: "one.zip",
		name: "Before the boss",
		locked: true,
	});
});
