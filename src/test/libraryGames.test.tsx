// @vitest-environment happy-dom
import { waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { awkward, awkwardInstalled, installed } from "#/test/games.js";

const [{ name }] = awkward.apps;
const fileOf = (version: string) =>
	`C:\\Gry (moje)\\Łódź\\${version}\\Game.exe`;

const open = async (path: string) => {
	const app = await renderApp(path, {
		registry: awkward,
		files: {
			...awkwardInstalled("3.0"),
			...awkwardInstalled("2.0"),
			...awkwardInstalled("0.9"),
			...installed("beta"),
		},
	});
	const looksFor = (file: string) =>
		app.backend
			.callsOf("plugin:fs|exists")
			.filter((args) => JSON.stringify(args).includes(JSON.stringify(file)))
			.length;
	return { ...app, looksFor };
};

test("a page asks the disk once for each installed version", async () => {
	const { screen, looksFor } = await open("/library");
	expect((await screen.findAllByText(name)).length).toBeGreaterThan(0);
	await waitFor(() => expect(looksFor(fileOf("3.0"))).toBeGreaterThan(0));
	// Whatever else the page draws has asked by then
	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(["3.0", "2.0"].map((version) => looksFor(fileOf(version)))).toEqual([
		1, 1,
	]);
});

test("a game deleted outside the launcher is noticed on the next page", async () => {
	const { screen, user, backend } = await open("/tools");
	const link = (await screen.findAllByRole("link", { name: /Library/ }))[0];
	expect(screen.queryByText("Not installed")).toBeNull();
	backend.files.remove("C:\\Games\\beta\\main\\Game.exe");
	await user.click(link);
	expect((await screen.findAllByText("Not installed")).length).toBeGreaterThan(
		0,
	);
});
