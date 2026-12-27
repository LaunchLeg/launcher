// @vitest-environment happy-dom
import { waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { games, installed } from "#/test/games.js";

/* Games and versions a registry gave another id. */

const [alpha, ...others] = games.apps;
const withAlpha = (extra: object) => ({
	...games,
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
