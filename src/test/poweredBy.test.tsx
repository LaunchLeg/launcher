// @vitest-environment happy-dom
import { openUrl } from "@tauri-apps/plugin-opener";
import { expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import { games } from "#/test/games.js";

const brand = vi.hoisted(() => ({ rebranded: true }));
vi.mock("#lib/core/brand.js", async (original) => ({
	...(await original<typeof import("#lib/core/brand.js")>()),
	default: Object.assign(brand, {
		...__BRAND__,
		name: "Acme",
		rebranded: true,
	}),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

const show = () =>
	renderApp("/settings/launcher?tab=general", { registry: games });

test("credits LaunchLeg in another brand's settings", async () => {
	brand.rebranded = true;
	const { screen, user } = await show();
	expect(await screen.findByText("Powered by LaunchLeg")).toBeTruthy();
	await user.click(screen.getByRole("button", { name: "GitHub" }));
	expect(openUrl).toHaveBeenCalledWith("https://github.com/LaunchLeg/launcher");
});

test("doesn't credit LaunchLeg in its own settings", async () => {
	brand.rebranded = false;
	const { screen } = await show();
	expect(await screen.findByText("Tauri")).toBeTruthy();
	expect(screen.queryByText("Powered by LaunchLeg")).toBeNull();
});
