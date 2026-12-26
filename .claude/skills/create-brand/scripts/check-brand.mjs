#!/usr/bin/env node
/**
 * Resolves a brand the way a release build does, without building it:
 *
 *   node .claude/skills/create-brand/scripts/check-brand.mjs <brand>
 *
 * Prints the values and the files a release would carry. Exits
 * with 1 when the build would refuse the brand.
 */
import path from "node:path";
import {
	BrandError,
	brandPublicFiles,
	loadBrandEnv,
	resolveBrand,
	resolveTheme,
} from "../../../../scripts/brand.mjs";

const root = path.resolve(import.meta.dirname, "../../../..");
const [name, ...rest] = process.argv.slice(2);
if (!name || name.startsWith("-") || rest.length) {
	console.error("Usage: check-brand.mjs <brand>, like acme for brands/acme/");
	process.exit(1);
}
process.env.BRAND_ENV = name;

try {
	const env = loadBrandEnv("production", root);
	const brand = resolveBrand(env, root);

	const theme = path
		.relative(root, resolveTheme(env, root))
		.replace(/\\/g, "/");

	const files = brandPublicFiles(brand, root);
	console.log(JSON.stringify({ theme, ...brand }, null, "\t"));
	console.log(`\nFiles served in a release:\n  ${files.join("\n  ")}`);
	if (!brand.updater)
		console.log("\nNote: no updater, so this build can never update itself");
} catch (error) {
	if (!(error instanceof BrandError)) throw error;
	console.error(`Branding: ${error.message}`);
	process.exit(1);
}
