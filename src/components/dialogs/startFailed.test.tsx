// @vitest-environment happy-dom
import type { Channel } from "@tauri-apps/api/core";
import { waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import type { BackendOptions } from "#/test/backend.js";
import type { LibraryEntry } from "#schema/library.js";
import registry from "../../../docs/examples/mods-test-registry.json";

const DIR = "C:\\Games\\modstest.game\\main";
const ENTRY = "C:\\Config\\library\\modstest.game\\main.json";

/** Launches an installed game that closes with an error right away. */
const failToStart = async (
	entry: Partial<Record<keyof LibraryEntry, unknown>> = {},
	commands: BackendOptions["commands"] = {},
) => {
	const app = await renderApp("/apps/modstest.game/instances/main", {
		registry,
		files: {
			[ENTRY]: {
				appId: "modstest.game",
				instanceId: "main",
				appName: "Mods test game",
				instanceName: "Main",
				os: "windows",
				installPath: DIR,
				status: "installed",
				mods: { "client-a": true, update: true },
				...entry,
			},
			[`${DIR}\\ClientA.exe`]: "",
			[`${DIR}\\ClientB.exe`]: "",
		},
		commands: {
			start_game: ({ channel }) => {
				const { onmessage } = channel as Channel<unknown>;
				setTimeout(() => {
					onmessage({ event: "exited" });
					onmessage({
						event: "failed",
						data: {
							key: "errors.launcher.game_failed_early",
							params: { code: "3", log: "x" },
						},
					});
				});
				return "native";
			},
			read_log: ({ name }) => `the log ${name}`,
			...commands,
		},
	});
	const launch = async () => {
		const [button] = await app.screen.findAllByRole("button", {
			name: "Launch",
		});
		await waitFor(() =>
			expect((button as HTMLButtonElement).disabled).toBe(false),
		);
		await app.user.click(button as HTMLButtonElement);
	};
	await launch();
	const dialog = await app.screen.findByRole("dialog", {
		name: /^A problem with /,
	});
	return { ...app, dialog, inside: within(dialog) };
};

test("says why, and shows the log to copy", async () => {
	const { inside, screen, user, backend } = await failToStart();
	expect(inside.getByText(/error code 3/)).toBeTruthy();
	// Nothing changed that it could name
	expect(inside.queryByText(/Mods changed since/)).toBeNull();
	await user.click(inside.getByRole("button", { name: "Show log" }));
	const log = await screen.findByRole("dialog", { name: /^Log of / });
	expect(await within(log).findByText(/the log modstest/)).toBeTruthy();
	expect(backend.callsOf("read_log")).toEqual([
		{ name: "modstest.game-main.log" },
	]);
	await user.click(within(log).getByRole("button", { name: "Copy" }));
	expect(await navigator.clipboard.readText()).toBe(
		"the log modstest.game-main.log",
	);
});

test("names the mods that changed since the game worked", async () => {
	const { inside } = await failToStart({
		workedMods: { old: { name: "Old mod" } },
	});
	expect(inside.getByText(/Mods changed since/)).toBeTruthy();
	expect(inside.getByText("Turned off: Old mod")).toBeTruthy();
	expect(inside.getByText(/^Turned on: /)).toBeTruthy();
});

test("verifies the files", async () => {
	const { inside, user, backend, dialog } = await failToStart();
	const before = backend.callsOf("download_file").length;
	await user.click(inside.getByRole("button", { name: "Verify files" }));
	await waitFor(() => expect(dialog.hasAttribute("open")).toBe(false));
	await waitFor(() =>
		expect(backend.callsOf("download_file").length).toBeGreaterThan(before),
	);
});

test("turns the mods off and launches again", async () => {
	const { inside, user, backend } = await failToStart({
		mods: { "client-a": true, update: true, tweaks: true },
	});
	await user.click(inside.getByRole("button", { name: "Launch without mods" }));
	await waitFor(() => expect(backend.callsOf("start_game")).toHaveLength(2));
	const saved = backend.files.json<LibraryEntry>(ENTRY);
	expect(saved?.mods?.tweaks).toBe(false);
	// The mod the game starts from, and its update, stay
	expect(saved?.mods?.["client-a"]).toBe(true);
	expect(saved?.mods?.update).toBe(true);
});
