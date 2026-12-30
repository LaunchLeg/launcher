import fs from "node:fs";
import path from "node:path";
import { sentryVitePlugin } from "@sentry/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import {
	brandPublicFiles,
	devBrand,
	loadBrandEnv,
	pageBrand,
	publicFile,
	resolveBrand,
	resolveTheme,
	stripsOtherBrands,
	themeRoot,
} from "./scripts/brand.mjs";

const host = process.env.TAURI_DEV_HOST;
const root = import.meta.dirname;
const publicDir = path.join(root, "public");

/** Whether a file is in public/, which Vite serves and copies by itself */
const inPublicDir = (file: string) => file.startsWith(publicDir + path.sep);

/**
 * This brand's files (see brandPublicFiles). The ones in its folder,
 * brands/<brand>/, are always served and built from here. The ones in public/
 * are Vite's, unless the build leaves out other brands' files
 * (STRIP_OTHER_BRANDS, set by the release workflow): it then copies just this
 * brand's instead of all of public/, so the release carries no other brand's
 * logo, registry or images, and a dev server refuses the rest too.
 */
const brandPublic = (
	brand: Parameters<typeof brandPublicFiles>[0],
	strip: boolean,
): Plugin => {
	// Read again on every use: the registry may change while dev runs
	const files = () => new Set(brandPublicFiles(brand, root));
	return {
		name: "brand-public",
		configureServer(server) {
			server.middlewares.use((req, res, next) => {
				const pathname = decodeURIComponent(
					(req.url ?? "/").split(/[?#]/)[0],
				).replace(/^\/+/, "");
				const file = publicFile(root, pathname);
				if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
					next();
					return;
				}
				if (!inPublicDir(file)) {
					// Vite serves any file of the project under /@fs/
					if (files().has(pathname))
						req.url = encodeURI(
							`/@fs/${file.replace(/\\/g, "/").replace(/^\/+/, "")}`,
						);
				} else if (strip && !files().has(pathname)) {
					res.statusCode = 404;
					res.end(`${pathname} belongs to another brand`);
					return;
				}
				next();
			});
		},
		generateBundle() {
			for (const fileName of files()) {
				const file = publicFile(root, fileName);
				if (strip || !inPublicDir(file))
					this.emitFile({
						type: "asset",
						fileName,
						source: fs.readFileSync(file),
					});
			}
		},
	};
};

/**
 * The window's content security policy for development, app.security.devCsp
 * of tauri.conf.json. Tauri sends a policy only with a built page: under
 * `yarn tauri dev` the window loads this server's, which has to send it.
 */
const devCsp = (): string => {
	const { app } = JSON.parse(
		fs.readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8"),
	);
	return Object.entries(app.security.devCsp)
		.map(([directive, sources]) => `${directive} ${sources}`)
		.join("; ");
};

// https://vite.dev/config/
export default defineConfig(({ command, mode }) => {
	// .env files, with the brand BRAND_ENV names (brands/acme/) on top
	const env = loadBrandEnv(mode, import.meta.dirname);

	// The theme the build uses, imported as #theme: src/themes/<VITE_THEME>.css
	// or the brand folder's theme.css
	const themeFile = resolveTheme(env, import.meta.dirname);

	// Names, link scheme, logo and built-in registry: BRAND_* (scripts/brand.mjs).
	// The dev server serves the window `yarn tauri dev` opens, which runs the
	// brand's dev variant: the page's folder and link scheme have to match it.
	const resolved = resolveBrand(env, import.meta.dirname);
	const brand = command === "serve" ? devBrand(resolved) : resolved;
	const page = pageBrand(brand);
	const strip = stripsOtherBrands(env);
	// Source maps are made only to go to Sentry, and are deleted once they
	// have: a build without the token makes none
	const uploadSourcemaps = command === "build" && !!env.SENTRY_AUTH;
	const escapeHtml = (text: string) =>
		text.replace(
			/[&<>"]/g,
			(char) =>
				({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char] ??
				char,
		);

	return {
		plugins: [
			{
				name: "brand-html",
				transformIndexHtml: (html: string) => {
					// The theme's look from the first moment, before its file loads
					const children = themeRoot(fs.readFileSync(themeFile, "utf8"));
					return {
						html: html
							.replaceAll("%BRAND_NAME%", escapeHtml(brand.name))
							.replaceAll("%BRAND_LOGO%", escapeHtml(brand.logo)),
						tags: children
							? [{ tag: "style", children, injectTo: "head" as const }]
							: [],
					};
				},
			},
			brandPublic(brand, strip),
			react(),
			tailwindcss(),
			sentryVitePlugin({
				disable: !uploadSourcemaps,
				telemetry: false,
				url: env.SENTRY_URL,
				org: env.SENTRY_ORG,
				project: env.SENTRY_PROJECT,
				authToken: env.SENTRY_AUTH,
				sourcemaps: { filesToDeleteAfterUpload: ["./dist/**/*.map"] },
			}),
		],
		define: {
			__BRAND__: JSON.stringify(page),
			// Leaves out the parts of the Sentry SDK the launcher does not use:
			// its debug logging, tracing and session replay. Set here rather
			// than by the plugin, which a build without the token turns off.
			__SENTRY_DEBUG__: "false",
			__SENTRY_TRACING__: "false",
			__RRWEB_EXCLUDE_IFRAME__: "true",
			__RRWEB_EXCLUDE_SHADOW_DOM__: "true",
			__SENTRY_EXCLUDE_REPLAY_WORKER__: "true",
		},
		resolve: {
			alias: {
				"#theme": themeFile,
				"#": path.resolve(import.meta.dirname, "./src"),
				"#components": path.resolve(import.meta.dirname, "./src/components"),
				"#lib": path.resolve(import.meta.dirname, "./src/lib"),
				"#pages": path.resolve(import.meta.dirname, "./src/pages"),
				"#schema": path.resolve(import.meta.dirname, "./src/schema"),
			},
		},
		clearScreen: false,
		server: {
			port: 1420,
			strictPort: true,
			host: host || false,
			headers: { "Content-Security-Policy": devCsp() },
			hmr: host
				? {
						protocol: "ws",
						host,
						port: 1421,
					}
				: undefined,
			watch: {
				ignored: ["**/src-tauri/**"],
			},
		},
		envPrefix: ["VITE_", "TAURI_ENV_"],
		// A stripped build copies only the brand's files itself (brandPublic)
		publicDir: strip && command === "build" ? false : "public",
		build: {
			sourcemap: uploadSourcemaps ? "hidden" : false,
		},
	};
});
