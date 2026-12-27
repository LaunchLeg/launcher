import { expect, test, vi } from "vitest";

vi.mock("#lib/settings/preferences.js", () => ({}));

const { readReleases, releases } = await import("#lib/system/whatsNew.js");

test("lists the versions that are out, with wrapped lines joined", () => {
	expect(
		readReleases(
			"# Changelog\n\n## Unreleased\n\n- Soon\n\n## 1.1.0\n\n- One that\n  goes on\n- Two\n\n## 1.0.0\n",
		),
	).toEqual([{ version: "1.1.0", text: "- One that goes on\n- Two" }]);
	expect(releases.at(-1)?.version).toBe("1.0.0");
});
