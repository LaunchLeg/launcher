// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { folderOf, games, installed } from "#/test/games.js";

const GB = 1024 ** 3;
const sizes: Record<string, number> = {
	[folderOf("alpha")]: 2 * GB,
	[folderOf("beta")]: 5 * GB,
};

test("shows what takes space, and deletes only what was picked and confirmed", async () => {
	let unlisted = "";
	const { screen, user, backend } = await renderApp(
		"/settings/launcher?tab=downloads",
		{
			registry: games,
			files: {
				...installed("alpha"),
				...installed("beta", { status: "incomplete", createdFolder: true }),
			},
			commands: {
				folder_sizes: ({ dirs }) =>
					(dirs as string[]).map((dir) => sizes[dir] ?? null),
				disk_usage: () => ({
					installedMods: GB,
					keptMods: GB,
					saveBackups: 0,
					cache: 0,
					logs: 0,
				}),
				// As if there was a folder where Gamma would go
				find_leftovers: ({ candidates }) => {
					unlisted =
						(candidates as string[]).find((dir) => dir.includes("gamma")) ?? "";
					return [{ path: unlisted, bytes: 3 * GB }];
				},
				uninstall_instance: () => true,
			},
		},
	);
	await user.click(await screen.findByRole("button", { name: "See details" }));
	await screen.findByRole("heading", { level: 1, name: "Disk space" });

	const boxes = await screen.findAllByRole("checkbox");
	expect(boxes).toHaveLength(2);
	expect(boxes.some((box) => (box as HTMLInputElement).checked)).toBe(false);
	const looked = backend.callsOf("find_leftovers").at(-1);
	expect(looked?.keep).toEqual([folderOf("alpha"), folderOf("beta")]);

	const rows = screen
		.getAllByRole("listitem")
		.map((row) => row.textContent)
		.filter((text) => text?.includes("C:\\Games"));
	expect(rows[0]).toContain("Beta");
	expect(rows[1]).toContain("Alpha");

	const start = screen.getByRole("button", { name: "Delete selected..." });
	expect((start as HTMLButtonElement).disabled).toBe(true);
	await user.click(screen.getByRole("checkbox", { name: /Gamma/ }));
	await user.click(start);
	const dialog = await screen.findByRole("dialog");
	expect(within(dialog).getByText(unlisted)).toBeTruthy();
	expect(backend.callsOf("uninstall_instance")).toHaveLength(0);
	await user.click(within(dialog).getByRole("button", { name: /^Delete 3/ }));
	await waitFor(() =>
		expect(backend.callsOf("uninstall_instance")).toEqual([
			expect.objectContaining({
				installDir: unlisted,
				keep: [folderOf("alpha"), folderOf("beta")],
				appId: "gamma",
			}),
		]),
	);
	expect(backend.files.exists("C:\\Config\\library\\beta\\main.json")).toBe(
		true,
	);
});
