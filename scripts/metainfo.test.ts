import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveBrand, tauriBrandConfig } from "./brand.mjs";
import { METAINFO_FILE, metainfo } from "./metainfo.mjs";

const root = path.resolve(import.meta.dirname, "..");
const acme = {
	BRAND_NAME: "Acme & Sons",
	BRAND_IDENTIFIER: "com.example.acme",
	BRAND_SCHEME: "acme",
	BRAND_DESCRIPTION: "Games <for> all.",
};

describe("metainfo", () => {
	it("describes LaunchLeg by default", () => {
		const xml = metainfo(resolveBrand({}, root));
		expect(xml).toContain("<id>app.launchleg.launcher</id>");
		expect(xml).toContain(">LaunchLeg.desktop</launchable>");
		expect(xml).toContain('<url type="homepage">');
	});

	it("describes another brand, escaped and without LaunchLeg's page", () => {
		const xml = metainfo(resolveBrand(acme, root));
		expect(xml).toContain("<name>Acme &amp; Sons</name>");
		expect(xml).toContain("<summary>Games &lt;for&gt; all</summary>");
		expect(xml).toContain('<developer id="com.example">');
		expect(xml).not.toContain("homepage");
	});

	it("goes into the deb and rpm packages under the brand's id", () => {
		const config = tauriBrandConfig(
			resolveBrand(acme, root),
			{ app: { windows: [] } },
			[],
		);
		const files = {
			"/usr/share/metainfo/com.example.acme.metainfo.xml": METAINFO_FILE,
		};
		expect(config.bundle).toMatchObject({
			linux: { deb: { files }, rpm: { files } },
		});
	});
});
