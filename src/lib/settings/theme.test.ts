import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/path", () => ({
	appConfigDir: async () => "/config",
	join: async (...parts: string[]) => parts.join("/"),
}));
vi.mock("@tauri-apps/plugin-fs", () => ({}));
vi.mock("#lib/settings/preferences.js", () => ({}));

const { isThemeProperty } = await import("#lib/settings/theme.js");

describe("isThemeProperty", () => {
	it("allows variables and the color scheme", () => {
		expect(isThemeProperty("--color-canvas", "#101418")).toBe(true);
		expect(isThemeProperty("--font-body", '"Segoe UI", sans-serif')).toBe(true);
		expect(isThemeProperty("color-scheme", "light")).toBe(true);
	});

	it("refuses other properties", () => {
		expect(isThemeProperty("display", "none")).toBe(false);
		expect(isThemeProperty("background-image", "none")).toBe(false);
	});

	it("allows images inside the file", () => {
		expect(
			isThemeProperty(
				"--art-fallback",
				'url("data:image/png;base64,iVBORw0KGgo=") center / cover',
			),
		).toBe(true);
		expect(
			isThemeProperty("--art-fallback", "url(data:image/png;base64,iVBO)"),
		).toBe(true);
	});

	it.each([
		"url(https://example.com/a.png)",
		'URL( "https://example.com/a.png" )',
		"url(//example.com/a.png)",
		"u\\72l(https://example.com/a.png)",
		'image-set("https://example.com/a.png" 1x)',
		'-webkit-image-set("https://example.com/a.png" 1x)',
		'url("data:image/png;base64,iVBO"), url(https://example.com/a.png)',
	])("refuses an address outside the file: %s", (value) => {
		expect(isThemeProperty("--art-fallback", value)).toBe(false);
	});
});
