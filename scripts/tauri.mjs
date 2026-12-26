/**
 * `yarn tauri ...`: the Tauri CLI with the build's branding (BRAND_* variables,
 * see scripts/brand.mjs and .env.example).
 *
 * For dev, build and bundle it writes the brand's name, identifier, link
 * scheme, icons, install folder and updater to src-tauri/.brand.conf.json and
 * hands it to the CLI with --config, which merges it over tauri.conf.json, and
 * the Linux packages' store entry to .brand.metainfo.xml (metainfo.mjs). The
 * Rust code reads the rest (BRAND_DATA_DIR, BRAND_USER_AGENT) from the
 * environment it is compiled in. Other commands run unchanged. Installers also
 * get the licences of what they contain (licenses.mjs).
 *
 * `dev` runs the brand's dev variant (devBrand in scripts/brand.mjs): its
 * own identifier, folders and link scheme, so it runs beside an installed
 * build.
 *
 * `--brand <name>` picks the brand in brands/<name>/ or .env.<name>, like
 * BRAND_ENV does:
 * `yarn tauri dev --brand acme`.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import {
	BrandError,
	capabilityIds,
	devBrand,
	loadBrandEnv,
	resolveBrand,
	rustBrandEnv,
	stripsOtherBrands,
	tauriBrandConfig,
} from "./brand.mjs";
import { LICENSES_FILE, writeLicenses } from "./licenses.mjs";
import { METAINFO_FILE, metainfo } from "./metainfo.mjs";
import { SigningError, windowsSigning } from "./signing.mjs";

const root = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);

// --brand <name> (or --brand=<name>), ours rather than the CLI's: becomes
// BRAND_ENV, which the Vite run Tauri starts inherits
const brandAt = args.findIndex(
	(arg) => arg === "--brand" || arg.startsWith("--brand="),
);
const endOfOptions = args.indexOf("--");
if (brandAt !== -1 && (endOfOptions === -1 || brandAt < endOfOptions)) {
	const [flag] = args.splice(brandAt, 1);
	const name = flag.includes("=")
		? flag.slice(flag.indexOf("=") + 1)
		: args.splice(brandAt, 1)[0];
	if (!name) {
		console.error("Branding: --brand needs a name, like --brand acme");
		process.exit(1);
	}
	process.env.BRAND_ENV = name;
}

// Where --config goes: right after the command (`dev`, or `android dev`)
const BRANDED = new Set(["dev", "build", "bundle"]);
const MOBILE = new Set(["android", "ios"]);
const commandAt = MOBILE.has(args[0]) ? 1 : 0;
const branded = BRANDED.has(args[commandAt]);

const env = { ...process.env };
if (branded) {
	// The same mode, so the same .env files, as the Vite run Tauri starts
	const dev = args[commandAt] === "dev";
	const mode = dev ? "development" : "production";
	let brand;
	let capabilities;
	let strip;
	let signing;
	try {
		const brandEnv = loadBrandEnv(mode, root);
		brand = resolveBrand(brandEnv, root);
		// Its own app, beside an installed build (the dev server's page
		// does the same, see vite.config.ts)
		if (dev) brand = devBrand(brand);
		capabilities = capabilityIds(root);
		strip = stripsOtherBrands(brandEnv);
		if (!dev) signing = windowsSigning(process.env);
	} catch (error) {
		if (error instanceof SigningError) {
			console.error(`Signing: ${error.message}`);
			process.exit(1);
		}
		if (!(error instanceof BrandError)) throw error;
		console.error(`Branding: ${error.message}`);
		process.exit(1);
	}

	const base = JSON.parse(
		fs.readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8"),
	);
	const configFile = path.join(root, "src-tauri", ".brand.conf.json");
	const config = tauriBrandConfig(brand, base, capabilities);
	// Merged over tauri.conf.json, so the installer's own settings stay
	if (signing) Object.assign(config.bundle, { windows: signing });
	// Only installers: `dev` would read every package at each start
	if (!dev) {
		writeLicenses(root);
		Object.assign(config.bundle, {
			resources: { [LICENSES_FILE]: LICENSES_FILE },
		});
	}
	fs.writeFileSync(configFile, `${JSON.stringify(config, null, "\t")}\n`);
	fs.writeFileSync(
		path.join(root, "src-tauri", METAINFO_FILE),
		metainfo(brand),
	);
	args.splice(commandAt + 1, 0, "--config", configFile);
	Object.assign(env, rustBrandEnv(brand));
	console.log(
		`Branding: ${brand.name} (${brand.identifier})${strip ? ", without other brands' files" : ""}`,
	);
}

const cli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
const child = spawn(process.execPath, [cli, ...args], {
	cwd: root,
	env,
	stdio: "inherit",
});

// Ctrl+C reaches the CLI from the terminal too: wait for it to clean up
process.on("SIGINT", () => {});
process.on("SIGTERM", () => child.kill("SIGTERM"));
child.on("exit", (code) => process.exit(code ?? 1));
