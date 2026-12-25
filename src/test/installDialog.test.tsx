// @vitest-environment happy-dom
import { within } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { games } from "#/test/games.js";

const file = (name: string) => ({
	type: "download",
	source: "https",
	url: `https://files.example.com/${name}`,
	path: name,
});

const registry = {
	...games,
	apps: [
		{
			...games.apps[0],
			mods: [
				{
					id: "update",
					name: "Title Update",
					type: "update",
					default: true,
					versions: [
						{ id: "1", name: "v1", default: true, tasks: [file("1.bin")] },
						{ id: "2", name: "v2", tasks: [file("2.bin")] },
					],
				},
				...Array.from({ length: 10 }, (_, i) => ({
					id: `pack${i}`,
					name: `Alpha - Pack ${i}`,
					type: "dlc",
					tasks: [file(`pack${i}.bin`)],
				})),
			],
		},
	],
};

const openInstall = async () => {
	const app = await renderApp("/apps/alpha/instances/main", { registry });
	await app.user.click(
		await app.screen.findByRole("button", { name: "Install" }),
	);
	const dialog = within(
		await app.screen.findByRole("dialog", { name: "Installation details" }),
	);
	return { ...app, dialog };
};

test("lists an update once, with its versions under it", async () => {
	const { dialog, user } = await openInstall();
	expect(dialog.getAllByText("Title Update")).toHaveLength(1);
	expect(dialog.getByRole("combobox", { name: "Version" })).toBeTruthy();
	await user.click(dialog.getByRole("switch", { name: /Title Update/ }));
	expect(dialog.queryByRole("combobox", { name: "Version" })).toBeNull();
});

test("searches a long list of DLC and picks all it shows", async () => {
	const { dialog, user } = await openInstall();
	expect(dialog.getByText("0 of 10 selected")).toBeTruthy();
	const search = dialog.getByRole("textbox", { name: "Search by name" });
	await user.type(search, "pack 3");
	expect(dialog.getAllByRole("switch", { name: /Pack/ })).toHaveLength(1);
	await user.click(dialog.getByRole("button", { name: "Select all" }));
	expect(dialog.getByText("1 of 10 selected")).toBeTruthy();
	await user.clear(search);
	await user.click(dialog.getByRole("button", { name: "Select all" }));
	expect(dialog.getByText("10 of 10 selected")).toBeTruthy();
	await user.click(dialog.getByRole("button", { name: "Clear" }));
	expect(dialog.getByText("0 of 10 selected")).toBeTruthy();
});
