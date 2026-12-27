// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { games, installed } from "#/test/games.js";

/* What a registry can tell players, and games it gave another id. */

const [alpha, ...others] = games.apps;
const withAlpha = (extra: object, registry: object = {}) => ({
	...games,
	...registry,
	apps: [{ ...alpha, ...extra }, ...others],
});

test("a renamed game keeps its install, and its new address leads to it", async () => {
	const registry = withAlpha({
		id: "alpha2",
		renamedFrom: ["alpha"],
		instances: [
			{ ...alpha.instances[0], version: "2.0", renamedFrom: ["main"] },
		],
	});
	const { screen, backend } = await renderApp("/apps/alpha2/instances/2.0", {
		registry,
		files: installed("alpha", { registryId: "games" }),
	});
	expect(await screen.findByRole("button", { name: "Launch" })).toBeTruthy();
	expect(window.location.pathname).toBe("/apps/alpha/instances/main");
	expect(await screen.findAllByText("2.0")).not.toHaveLength(0);
	await waitFor(() =>
		expect(
			backend.files.json("C:\\Config\\library\\alpha\\main.json"),
		).toMatchObject({ instanceId: "main", snapshot: { shownAs: "2.0" } }),
	);
});

test("a game's page shows its notices and its registry's", async () => {
	const registry = withAlpha(
		{
			notice: { text: "Move to **2.0**", kind: "warning" },
			instances: [
				{ ...alpha.instances[0], notice: { text: "Old", until: "2020-01-01" } },
			],
		},
		{ notices: [{ text: "The server is down" }] },
	);
	const { screen } = await renderApp("/apps/alpha/instances/main", {
		registry,
	});
	expect(await screen.findByText("The server is down")).toBeTruthy();
	expect(screen.getByText("2.0")).toBeTruthy();
	expect(screen.queryByText("Old")).toBeNull();
});

test("a game's page says who made it and when", async () => {
	const { screen } = await renderApp("/apps/alpha/instances/main", {
		registry: withAlpha({
			developer: "Example Studio",
			releasedAt: "2024-05-17",
		}),
	});
	expect(await screen.findByText("Example Studio")).toBeTruthy();
	expect(screen.getByText(/2024/)).toBeTruthy();
});

test("a registry's announcement stays away once dismissed", async () => {
	const { screen } = await renderApp("/browse", {
		registry: { ...games, notices: [{ text: "The server is down" }] },
	});
	const text = await screen.findByText("The server is down");
	const box = text.closest<HTMLElement>("[role=note]");
	if (!box) throw new Error("no notice");
	await userEvent.click(within(box).getByRole("button", { name: "Dismiss" }));
	expect(screen.queryByText("The server is down")).toBeNull();
});
