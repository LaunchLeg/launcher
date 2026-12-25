import { describe, expect, it } from "vitest";
import { windowsSigning } from "./signing.mjs";

const THUMBPRINT = "A1".repeat(20);

describe("windowsSigning", () => {
	it("is off when nothing is set, as unset CI secrets are empty", () => {
		expect(windowsSigning({})).toBeUndefined();
		expect(
			windowsSigning({
				WINDOWS_SIGN_COMMAND: "",
				WINDOWS_CERTIFICATE_THUMBPRINT: "",
			}),
		).toBeUndefined();
	});

	it("takes a command or a certificate", () => {
		expect(windowsSigning({ WINDOWS_SIGN_COMMAND: "sign %1" })).toEqual({
			signCommand: "sign %1",
		});
		expect(
			windowsSigning({
				WINDOWS_CERTIFICATE_THUMBPRINT: `${THUMBPRINT.slice(0, 2)} ${THUMBPRINT.slice(2)}`,
			}),
		).toEqual({
			certificateThumbprint: THUMBPRINT,
			digestAlgorithm: "sha256",
			timestampUrl: "http://timestamp.digicert.com",
		});
	});

	it("refuses what would leave the build unsigned", () => {
		for (const env of [
			{ WINDOWS_SIGN_COMMAND: "sign" },
			{ WINDOWS_CERTIFICATE_THUMBPRINT: "abc" },
			{
				WINDOWS_SIGN_COMMAND: "sign %1",
				WINDOWS_CERTIFICATE_THUMBPRINT: THUMBPRINT,
			},
		])
			expect(() => windowsSigning(env)).toThrow();
	});
});
