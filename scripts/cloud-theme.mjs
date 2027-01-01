/**
 * `yarn cloud-theme --brand <name>`: the brand's theme and logo as a folder for
 * its LaunchLeg Cloud (the cloud's docs/branding.md), whose panel then looks
 * like the launcher. The theme alone isn't enough there: its fonts come from
 * npm packages, which only a build finds.
 *
 * Without --brand it is the launcher of this folder's .env, and `--out <folder>`
 * puts it somewhere else than cloud-brand/.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { build } from "vite";
import {
	BrandError,
	loadBrandEnv,
	publicFile,
	resolveBrand,
	resolveTheme,
} from "./brand.mjs";

const root = path.resolve(import.meta.dirname, "..");

/**
 * Builds the CSS file with everything it imports into `out`/theme.css, and its
 * fonts and images beside it. None of the launcher's own build takes part:
 * vite.config.ts would upload source maps and write over dist/.
 *
 * @param {string} theme
 * @param {string} out
 */
const buildTheme = (theme, out) =>
	build({
		root,
		configFile: false,
		envDir: false,
		publicDir: false,
		logLevel: "warn",
		// Addresses in the CSS are beside it
		base: "./",
		build: {
			outDir: out,
			emptyOutDir: false,
			// The panel's content security policy takes no fonts inside CSS
			assetsInlineLimit: 0,
			rollupOptions: {
				input: theme,
				output: {
					assetFileNames: ({ names }) =>
						names.some((name) => name.endsWith(".css"))
							? "theme.css"
							: "files/[name]-[hash][extname]",
				},
			},
		},
	});

/**
 * @param {Record<string, string>} env
 * @param {string} out Replaced when it is there
 */
const writeCloudTheme = async (env, out) => {
	const brand = resolveBrand(env, root);
	// Only a folder this made: the name may be one of the user's own
	const made = fs.existsSync(out) ? fs.readdirSync(out) : [];
	const ours = (/** @type {string} */ name) =>
		name === "theme.css" || name === "files" || /^logo\.\w+$/.test(name);
	if (!made.every(ours))
		throw new BrandError(`${out} has other files in it: pick another folder`);
	for (const name of made) fs.rmSync(path.join(out, name), { recursive: true });
	fs.mkdirSync(out, { recursive: true });
	await buildTheme(resolveTheme(env, root), out);
	fs.copyFileSync(
		publicFile(root, brand.logo),
		path.join(out, `logo${path.extname(brand.logo).toLowerCase()}`),
	);
	return brand;
};

if (process.argv[1] === import.meta.filename) {
	try {
		const { values } = parseArgs({
			options: {
				brand: { type: "string" },
				out: { type: "string", default: "cloud-brand" },
			},
		});
		if (values.brand) process.env.BRAND_ENV = values.brand;
		const out = path.resolve(values.out);
		const brand = await writeCloudTheme(loadBrandEnv("production", root), out);
		console.log(`${brand.name}'s look is in ${out}.

Copy it beside the cloud's compose.yaml as brand/, and set in its .env:

  CLOUD_NAME=${brand.shortName} Cloud
  LAUNCHER_SCHEME=${brand.scheme}
`);
	} catch (err) {
		console.error(err instanceof Error ? err.message : err);
		process.exitCode = 1;
	}
}

export { writeCloudTheme };
