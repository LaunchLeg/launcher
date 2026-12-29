import { expect, it } from "vitest";
import { changelogSection } from "./changelog.mjs";

const changelog = `# Changelog

Intro.

## Unreleased

## 1.10.0

An intro that goes
on.

- New

### Fixes

- One that goes
  on

## 1.1.0

- Old
`;

it("takes one version's section, with its smaller headings", () => {
	expect(changelogSection(changelog, "1.10.0")).toBe(
		"An intro that goes on.\n\n- New\n\n### Fixes\n\n- One that goes on",
	);
	expect(changelogSection(changelog.replace(/\n/g, "\r\n"), "1.1.0")).toBe(
		"- Old",
	);
});

it("stops when a version has no section, or an empty one", () => {
	for (const version of ["1.1", "2.0.0", "Unreleased"])
		expect(() => changelogSection(changelog, version)).toThrow(version);
});
