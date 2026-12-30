// @vitest-environment happy-dom
import { waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import { games, installed } from "#/test/games.js";

/* A launcher whose look is the brand's own (BRAND_CUSTOM_THEME=false and
   BRAND_CUSTOM_ARTWORK=false) */
vi.mock("#lib/core/brand.js", () => ({
	default: { ...__BRAND__, customTheme: false, customArtwork: false },
}));

const SETTINGS = "C:\\Config\\library\\alpha\\settings.json";

test("a theme picked before is not applied, nor offered", async () => {
	const { screen, backend } = await renderApp("/settings/launcher", {
		registry: games,
		files: { "C:\\Config\\theme.css": ":root { --color-canvas: red; }" },
	});
	const { loadTheme } = await import("#lib/settings/theme.js");
	const before = document.adoptedStyleSheets.length;
	await loadTheme();
	expect(document.adoptedStyleSheets).toHaveLength(before);
	expect((await screen.findAllByText("Language")).length).toBeGreaterThan(0);
	expect(screen.queryByText("Custom theme")).toBeNull();
	expect(backend.files.exists("C:\\Config\\theme.css")).toBe(true);
});

test("a game keeps the registry's pictures, and those picked before are kept", async () => {
	const { screen, user, backend } = await renderApp(
		"/apps/alpha/instances/main/settings/app",
		{
			registry: games,
			files: {
				...installed("alpha"),
				[SETTINGS]: { customCover: "cover-1.png", customBackground: "b-1.png" },
			},
		},
	);
	await screen.findByText("Your own name and note");
	expect(document.body.innerHTML).not.toContain("cover-1.png");
	await user.click(await screen.findByRole("button", { name: "Change" }));
	const dialog = within(
		await screen.findByRole("dialog", { name: "Look and note" }),
	);
	expect(dialog.queryByText("Cover")).toBeNull();
	expect(dialog.queryByText("Background")).toBeNull();
	await user.type(dialog.getByRole("textbox", { name: "Name" }), "Mine");
	await user.click(dialog.getByRole("button", { name: "Save" }));
	await waitFor(() =>
		expect(backend.files.json(SETTINGS)).toMatchObject({
			customName: "Mine",
			customCover: "cover-1.png",
			customBackground: "b-1.png",
		}),
	);
});
