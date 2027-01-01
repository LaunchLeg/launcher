import path from "node:path";
import { defineConfig } from "vitest/config";

// Tests of the page, its logic in Node and whole pages in happy-dom: no brand resolution, no
// Sentry plugin and no page build (see vite.config.ts for those). Modules
// that call Tauri mock it in their test file.
const src = path.resolve(import.meta.dirname, "src");

export default defineConfig({
	define: {
		// A fixed brand, so tests don't depend on .env files
		__BRAND__: JSON.stringify({
			name: "LaunchLeg",
			shortName: "LaunchLeg",
			rebranded: false,
			scheme: "launchleg",
			folder: "LaunchLeg",
			logo: "/launchleg/logo.svg",
			registry: "/launchleg/registry.json",
			customRegistries: true,
			customMods: true,
			customTheme: true,
			customArtwork: true,
			cloud: true,
			cloudUrl: "",
			hideRegistryUrl: false,
			sharePage: "https://launcher.example/open",
			layout: "library",
			registryRefreshMinutes: 60,
			updater: false,
			nightly: false,
			errorReports: false,
		}),
	},
	resolve: {
		// The same as vite.config.ts and tsconfig.json
		alias: {
			"#theme": path.join(src, "themes/launchleg.css"),
			"#components": path.join(src, "components"),
			"#lib": path.join(src, "lib"),
			"#pages": path.join(src, "pages"),
			"#schema": path.join(src, "schema"),
			"#": src,
		},
	},
	test: {
		environment: "node",
		// A page test's first one loads the whole page, slow on a busy machine
		testTimeout: 30_000,
		include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.ts"],
	},
});
