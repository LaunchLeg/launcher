// @vitest-environment happy-dom

import { within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";

// A launcher made for one game (BRAND_LAYOUT=game)
vi.mock("#lib/core/brand.js", () => ({
	default: { ...__BRAND__, layout: "game", customRegistries: false },
}));

const image = "/launchleg/logo.svg";
const instance = (version: string, name: string) => ({
	version,
	name,
	tasks: [
		{
			type: "download",
			source: "https",
			url: `https://files.example.com/${version}`,
			path: "Game.exe",
		},
	],
});
const game = (id: string, name: string, instances: object[]) => ({
	id,
	name,
	tags: ["online"],
	assets: { logo: image, card: image, background: image },
	launch: { executable: "Game.exe" },
	instances,
});
const show = async (apps: object[]) => {
	const { screen } = await renderApp("/apps/test.game/instances/one", {
		registry: { id: "only", name: "Only", description: "One game.", apps },
	});
	const heading = await screen.findByRole("heading", {
		level: 1,
		name: "Test game",
	});
	// The dialogs name the version whatever the launcher is for
	return within(heading.closest(".dock-info") as HTMLElement);
};

const one = instance("one", "Version one");
const two = instance("two", "Version two");

test("one game with one version shows only the game's name", async () => {
	const info = await show([game("test.game", "Test game", [one])]);
	expect(info.queryByText("Version one")).toBeNull();
	expect(info.queryByText("Online")).toBeNull();
});

test("one game with several versions names the version, without tags", async () => {
	const info = await show([game("test.game", "Test game", [one, two])]);
	expect(info.getByText("Version one")).toBeTruthy();
	expect(info.queryByText("Online")).toBeNull();
});

test("several games keep the version's name and the tags", async () => {
	const info = await show([
		game("test.game", "Test game", [one]),
		game("test.other", "Other game", [two]),
	]);
	expect(info.getByText("Version one")).toBeTruthy();
	expect(info.getByText("Online")).toBeTruthy();
});
