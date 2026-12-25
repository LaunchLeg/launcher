#!/usr/bin/env node
/**
 * Resolves a brand the way a release build does, without building it:
 *
 *   node .claude/skills/create-brand/scripts/check-brand.mjs <brand>
 *
 * Prints the values and the files of public/ a release would carry. Exits
 * with 1 when the build would refuse the brand.
 */
import fs from "node:fs";
import path from "node:path";
import {
	BrandError,
	brandPublicFiles,
	loadBrandEnv,
	resolveBrand,
} from "../../../../scripts/brand.mjs";

const root = path.resolve(import.meta.dirname, "../../../..");
const [name, ...rest] = process.argv.slice(2);
if (!name || name.startsWith("-") || rest.length) {
	console.error("Usage: check-brand.mjs <brand>, like acme for .env.acme");
	process.exit(1);
}
process.env.BRAND_ENV = name;

try {
	const env = loadBrandEnv("production", root);
	const brand = resolveBrand(env, root);

	// vite.config.ts checks the theme the same way
	const theme = env.VITE_THEME || "launchleg";
	if (
		!/^[\w-]+$/.test(theme) ||
		!fs.existsSync(path.join(root, "src", "themes", `${theme}.css`))
	)
		throw new BrandError(`VITE_THEME: src/themes/${theme}.css does not exist`);

	const files = brandPublicFiles(brand, root);
	console.log(JSON.stringify({ theme, ...brand }, null, "\t"));
	console.log(`\nFiles of public/ in a release:\n  ${files.join("\n  ")}`);
	if (!brand.updater)
		console.log("\nNote: no updater, so this build can never update itself");
} catch (error) {
	if (!(error instanceof BrandError)) throw error;
	console.error(`Branding: ${error.message}`);
	process.exit(1);
}
