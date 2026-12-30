// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import { games } from "#/test/games.js";
import {
	AVAILABLE_LANGUAGES,
	errorMessage,
	loadTexts,
	translate,
} from "#lib/core/i18n.js";

/* A launcher that takes no other registries (BRAND_CUSTOM_REGISTRIES=false) */
vi.mock("#lib/core/brand.js", () => ({
	default: { ...__BRAND__, name: "Acme", customRegistries: false },
}));

const flat = (texts: object, prefix = ""): string[] =>
	Object.entries(texts).flatMap(([name, value]) =>
		typeof value === "string"
			? [prefix + name]
			: flat(value, `${prefix}${name}.`),
	);

test("says to report a mistake to the brand's team", () => {
	expect(errorMessage(translate, "errors.patch.file_missing")).toContain(
		"Report this to the Acme team.",
	);
});

test("doesn't ask to trust registries", () => {
	expect(translate("scripts.review.warning")).not.toContain("registr");
	expect(translate("programs.review.warning")).not.toContain("registr");
});

test.each(AVAILABLE_LANGUAGES)(
	"%s has its own texts only for ones the app shows",
	async (language) => {
		const texts = (await loadTexts(language)) as { own_registry: object };
		const known = new Set(flat(texts));
		const own = flat(texts.own_registry);
		expect(own.length).toBeGreaterThan(0);
		expect(own.filter((key) => !known.has(key))).toEqual([]);
	},
);

test("the settings show the built-in registry, without its address", async () => {
	const { screen, user } = await renderApp("/settings/launcher", {
		registry: games,
	});
	await user.click(await screen.findByRole("tab", { name: "Game list" }));
	expect(
		await screen.findByRole("button", { name: "Refresh now" }),
	).toBeTruthy();
	expect(screen.getAllByText("Refresh the game list").length).toBeGreaterThan(
		0,
	);
	expect(screen.getByText("Test games")).toBeTruthy();
	expect(screen.getByText("built-in")).toBeTruthy();
	expect(screen.queryByText(/registry\.json/)).toBeNull();
	expect(screen.queryByRole("button", { name: "Add registry" })).toBeNull();
});
