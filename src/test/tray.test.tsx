// @vitest-environment happy-dom
import { act, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { games, installed } from "#/test/games.js";

interface Menu {
	groups: { id: string; label: string }[][];
}

test("lists the last games in the tray, and starts one from there", async () => {
	const { backend } = await renderApp("/library", {
		registry: games,
		files: {
			...installed("alpha", { lastLaunchedAt: "2026-01-02T00:00:00.000Z" }),
			...installed("beta"),
		},
		commands: { start_game: () => "native" },
	});
	const menu = () => backend.callsOf("sync_tray").at(-1)?.menu as Menu;
	await waitFor(() =>
		expect(menu().groups[0].map(({ label }) => label)).toEqual([
			"Launch Alpha",
		]),
	);
	expect(menu().groups[1]).toEqual([]);
	await act(async () => backend.emit("tray-item", menu().groups[0][0].id));
	await waitFor(() => expect(backend.callsOf("start_game")).toHaveLength(1));
});
