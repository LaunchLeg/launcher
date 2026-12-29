import { expect, test, vi } from "vitest";

vi.mock("#lib/settings/preferences.js", () => ({}));

const { readReleases, releases } = await import("#lib/system/whatsNew.js");

test("lists what isn't out yet as the nightly build's", () => {
	const changelog = "## Unreleased\n\n- Soon\n\n## 1.0.0\n\n- Old\n";
	const version = "1.0.1-nightly.20260131";
	expect(readReleases(changelog, version)).toEqual([
		{ version, text: "- Soon" },
		{ version: "1.0.0", text: "- Old" },
	]);
	expect(readReleases(changelog, "1.0.0")).toHaveLength(1);
});

test("lists the versions that are out, with wrapped lines joined", () => {
	expect(
		readReleases(
			"# Changelog\n\n## Unreleased\n\n- Soon\n\n## 1.1.0\n\nAn\nintro.\n\n- One that\n  goes on\n- Two\n\n## 1.0.0\n",
		),
	).toEqual([
		{ version: "1.1.0", text: "An intro.\n\n- One that goes on\n- Two" },
	]);
	expect(releases.at(-1)?.version).toBe("1.0.0");
});
