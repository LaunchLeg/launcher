import { describe, expect, it } from "vitest";
import { settingsHome } from "#lib/settings/home.js";

describe("settingsHome", () => {
	it("tells an instance's settings from the launcher's", () => {
		expect(settingsHome("/settings")).toBe("");
		expect(settingsHome("/settings/launcher")).toBe("");
		expect(settingsHome("/apps/a/instances/1/settings/mods")).toBe(
			"/apps/a/instances/1",
		);
	});

	it("knows the other pages are not settings", () => {
		expect(settingsHome("/library")).toBeUndefined();
		expect(settingsHome("/apps/a/instances/1")).toBeUndefined();
		expect(settingsHome("/apps/settings/instances/1")).toBeUndefined();
	});
});
