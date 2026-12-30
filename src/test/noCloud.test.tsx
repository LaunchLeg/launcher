// @vitest-environment happy-dom
import { emit } from "@tauri-apps/api/event";
import { waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import { games } from "#/test/games.js";

/* A launcher without the cloud (BRAND_CLOUD=false) */
vi.mock("#lib/core/brand.js", async (original) => ({
	...(await original<object>()),
	default: { ...__BRAND__, cloud: false },
}));

test("no cloud is offered, nor one connected before asked", async () => {
	const { screen, backend } = await renderApp("/settings/launcher", {
		registry: games,
		commands: {
			cloud_status: () => {
				throw "errors.cloud.failed";
			},
		},
	});
	expect((await screen.findAllByText("Language")).length).toBeGreaterThan(0);
	expect(screen.queryByText("Cloud server")).toBeNull();
	expect(backend.callsOf("cloud_status")).toEqual([]);
});

test("a link can't connect one", async () => {
	const { screen, backend } = await renderApp("/settings/launcher", {
		registry: games,
	});
	await screen.findAllByText("Language");
	await emit("deep-link://new-url", [
		`launchleg://cloud/connect?code=${"c".repeat(43)}&state=${"s".repeat(43)}`,
	]);
	await waitFor(() =>
		expect(JSON.stringify(backend.callsOf("plugin:dialog|message"))).toContain(
			"asks to connect a cloud server",
		),
	);
	expect(backend.callsOf("cloud_finish")).toEqual([]);
});
