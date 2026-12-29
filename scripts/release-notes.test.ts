import { expect, it } from "vitest";
import { releaseNotes } from "./release-notes.mjs";

const release = {
	version: "1.1.0",
	repository: "LaunchLeg/launcher",
	changes: "An intro.\n\n- New",
};

it("puts the changes first and the commits since the last release at the end", () => {
	const notes = releaseNotes({ ...release, previous: "v1.0.0" });
	expect(notes.startsWith("An intro.\n\n- New\n\n## Download\n\n")).toBe(true);
	expect(
		notes.endsWith(
			"(https://github.com/LaunchLeg/launcher/compare/v1.0.0...v1.1.0)",
		),
	).toBe(true);
});

it("compares nothing when there is no earlier release", () => {
	for (const previous of [undefined, ""])
		expect(releaseNotes({ ...release, previous })).not.toContain("/compare/");
});
