// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import { games } from "#/test/games.js";

/* A launcher with a cloud of its own (BRAND_CLOUD_URL) */
vi.mock("#lib/core/brand.js", async (original) => ({
	...(await original<object>()),
	default: { ...__BRAND__, cloudUrl: "https://cloud.acme.example" },
}));

test("signs in to it without asking for an address", async () => {
	const { screen, user, backend } = await renderApp("/settings/launcher", {
		registry: games,
		commands: { cloud_status: () => null },
	});
	await user.click(await screen.findByRole("button", { name: "Sign in" }));
	expect(backend.callsOf("cloud_connect")).toEqual([
		{ url: "https://cloud.acme.example", scheme: "launchleg" },
	]);
	expect(screen.queryByRole("textbox", { name: "Cloud server" })).toBeNull();
	expect(
		await screen.findByRole("textbox", { name: "Code from the browser" }),
	).toBeTruthy();
});
