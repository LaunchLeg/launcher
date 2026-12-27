import { expect, it } from "vitest";
import { downloadConfigSchema } from "./downloads.ts";

const https = {
	type: "download",
	source: "https",
	url: "https://a.example/x.zip",
	mirrors: ["https://b.example/x.zip"],
};
const fits = (extra: object) =>
	downloadConfigSchema.safeParse({ ...https, ...extra }).success;

it("takes mirrors only with a checksum, over https and without parts", () => {
	const checksum = `sha256:${"0".repeat(64)}`;
	expect(fits({ checksum })).toBe(true);
	expect(fits({})).toBe(false);
	expect(fits({ checksum, mirrors: ["http://b.example/x.zip"] })).toBe(false);
	expect(
		fits({ checksum, extract: true, parts: ["https://a.example/y.zip"] }),
	).toBe(false);
});
