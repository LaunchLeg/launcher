import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { nightlyVersion, setNightlyVersion } from "./nightly.mjs";

it("is the next patch with the day", () => {
	expect(nightlyVersion("1.0.9", "20260131")).toBe("1.0.10-nightly.20260131");
	expect(() => nightlyVersion("1.0.1-nightly.20260131", "20260201")).toThrow(
		"not a release's version",
	);
	expect(() => nightlyVersion("1.0.0", "")).toThrow("needs a day");
});

it("sets the launcher's version and no dependency's", () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "nightly-"));
	const files = {
		"package.json": '{\n\t"version": "1.0.0"\n}\n',
		"src-tauri/tauri.conf.json": '{\n\t"version": "1.0.0"\n}\n',
		"src-tauri/Cargo.toml":
			'[package]\nname = "a"\nversion = "1.0.0"\n\n[dependencies.b]\nversion = "1.0.0"\n',
		"src-tauri/Cargo.lock":
			'[[package]]\nname = "launchleg"\nversion = "1.0.0"\n\n[[package]]\nname = "z"\nversion = "1.0.0"\n',
	};
	fs.mkdirSync(path.join(root, "src-tauri"));
	for (const [name, text] of Object.entries(files))
		fs.writeFileSync(path.join(root, name), text);

	setNightlyVersion(root, "20260131");
	for (const [name, text] of Object.entries(files))
		expect(fs.readFileSync(path.join(root, name), "utf8")).toBe(
			text.replace("1.0.0", "1.0.1-nightly.20260131"),
		);
	fs.rmSync(root, { recursive: true });
});
