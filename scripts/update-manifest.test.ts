import { expect, it } from "vitest";
import { updateManifest, updateTarget } from "./update-manifest.mjs";

// As Tauri writes keys and signatures: a minisign file in base64
const minisign = (id: string) => {
	const body = Buffer.concat([Buffer.from("Ed"), Buffer.from(id, "hex")]);
	return Buffer.from(
		`untrusted comment: x\n${body.toString("base64")}\n`,
	).toString("base64");
};
const KEY = minisign("0102030405060708");

const release = {
	version: "1.2.3",
	repository: "acme/launcher",
	pubkey: KEY,
	date: "2026-01-01T00:00:00.000Z",
};

it("names each installer the way the updater looks for it", () => {
	const targets = {
		"LaunchLeg_1.2.3_x64-setup.exe": "windows-x86_64-nsis",
		"LaunchLeg_1.2.3_amd64.deb": "linux-x86_64-deb",
		"LaunchLeg_1.2.3_arm64.deb": "linux-aarch64-deb",
		"LaunchLeg-1.2.3-1.x86_64.rpm": "linux-x86_64-rpm",
		"LaunchLeg-1.2.3-1.aarch64.rpm": "linux-aarch64-rpm",
		"LaunchLeg_1.2.3_amd64.AppImage": "linux-x86_64-appimage",
		"LaunchLeg_1.2.3_aarch64.AppImage": "linux-aarch64-appimage",
		"launchleg-bin-1.2.3-1-x86_64.pkg.tar.zst": undefined,
		PKGBUILD: undefined,
	};
	for (const [file, target] of Object.entries(targets))
		expect(updateTarget(file)).toBe(target);
	expect(() => updateTarget("LaunchLeg.deb")).toThrow("no processor");
});

it("links to the release's files", () => {
	expect(
		updateManifest({
			...release,
			notes: "- New",
			signatures: { "LaunchLeg_1.2.3_amd64.deb": KEY },
		}),
	).toEqual({
		version: "1.2.3",
		notes: "- New",
		pub_date: release.date,
		platforms: {
			"linux-x86_64-deb": {
				url: "https://github.com/acme/launcher/releases/download/v1.2.3/LaunchLeg_1.2.3_amd64.deb",
				signature: KEY,
			},
		},
	});
});

it("links to a release under another tag", () => {
	const { platforms } = updateManifest({
		...release,
		version: "1.2.4-nightly.20260101",
		tag: "nightly",
		signatures: { "a_amd64.deb": KEY },
	});
	expect(platforms["linux-x86_64-deb"].url).toBe(
		"https://github.com/acme/launcher/releases/download/nightly/a_amd64.deb",
	);
});

it("stops when launchers would not accept the signature", () => {
	expect(() =>
		updateManifest({
			...release,
			signatures: { "a_amd64.deb": minisign("ffffffffffffffff") },
		}),
	).toThrow("another key");
});

it("stops when there is nothing to update to", () => {
	expect(() => updateManifest({ ...release, signatures: {} })).toThrow(
		"no signed installers",
	);
});
