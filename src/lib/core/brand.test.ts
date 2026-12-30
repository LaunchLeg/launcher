import { expect, it, vi } from "vitest";

const hosted = "https://example.com/registry.json";
const load = async (hideRegistryUrl: boolean) => {
	vi.resetModules();
	vi.stubGlobal("__BRAND__", {
		...__BRAND__,
		registry: hosted,
		hideRegistryUrl,
	});
	return import("#lib/core/brand.js");
};

it("keeps a hidden built-in registry's address to itself", async () => {
	const { publicRegistryUrl } = await load(true);
	expect(publicRegistryUrl(hosted)).toBeUndefined();
	expect(publicRegistryUrl("https://other.example/r.json")).toBe(
		"https://other.example/r.json",
	);
});
