// @vitest-environment happy-dom
import { within } from "@testing-library/react";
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

test("the first start offers it, and goes on without", async () => {
	const status = {
		url: "https://cloud.acme.example",
		id: "1",
		username: "ann",
		displayName: null,
		features: [],
		scopes: [],
		storage: null,
	};
	let connected = false;
	const { screen, user, backend } = await renderApp("/", {
		preferences: { welcomed: undefined },
		registry: games,
		commands: {
			cloud_status: () => (connected ? status : null),
			cloud_finish: () => {
				connected = true;
				return status;
			},
		},
	});
	const welcome = within(await screen.findByRole("dialog"));
	expect(welcome.queryByRole("textbox", { name: /Code/ })).toBeNull();
	await user.click(welcome.getByRole("button", { name: "Sign in" }));
	expect(backend.callsOf("cloud_connect")).toHaveLength(1);
	await user.type(
		await welcome.findByRole("textbox", { name: "Code from the browser" }),
		`${"c".repeat(43)}{Enter}`,
	);
	expect(await welcome.findByText("Signed in as @ann")).toBeTruthy();
	expect(welcome.queryByRole("button", { name: "Sign in" })).toBeNull();
	expect(welcome.getByRole("button", { name: "Get started" })).toBeTruthy();
});
