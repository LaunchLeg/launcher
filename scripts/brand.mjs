/**
 * The launcher's branding, read from BRAND_* variables (process environment
 * first, then .env files) when it is built. Vite (vite.config.ts) and the
 * Tauri CLI wrapper (scripts/tauri.mjs) both read it from here, so the web
 * page, the window, the installer and the Rust code agree.
 *
 * Every variable is optional; unset (or empty) means LaunchLeg's own value.
 * See .env.example for what each one does.
 *
 * BRAND_ENV=<name> picks a brand: the folder brands/<name>/, with its values
 * in brand.env and its files beside it, or else the file .env.<name>. Its
 * values go over the other .env files.
 */
import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { loadEnv } from "vite";
import { METAINFO_FILE, metainfoPath } from "./metainfo.mjs";

// LaunchLeg, the brand used when no BRAND_* variable is set
const DEFAULT = {
	name: "LaunchLeg",
	shortName: "LaunchLeg",
	description: "Open-source game launcher",
	longDescription:
		"An open-source launcher for installing and playing games from any registry",
	scheme: "launchleg",
	logo: "launchleg/logo.svg",
	icons: "src-tauri/icons/launchleg",
	// Empty: the app list then offers to add a registry
	registry: "launchleg/registry.json",
	// Opens the links players share (open.html of the website)
	sharePage: "https://launchleg.simonb50.xyz/open",
	// The Discord application LaunchLeg's activity is shown through, shared
	// with the other brands; each has its own logo asset in it
	discordClientId: "1580242137167958066",
};
const DEFAULT_IDENTIFIER = "app.launchleg.launcher";
// The Cargo package name, which Tauri names the executable after by default
const DEFAULT_BINARY = "launchleg";
// The capability file with the default brand's install folder, left out of
// branded builds (each gets its own folder inline)
const DEFAULT_FOLDER_CAPABILITY = "default-folder";

// The files Tauri bundles from an icon folder (tauri.conf.json bundle.icon)
const ICON_FILES = ["32x32.png", "128x128.png", "128x128@2x.png", "icon.ico"];

// Schemes a launcher must not claim
const RESERVED_SCHEMES = new Set([
	"http",
	"https",
	"file",
	"ftp",
	"mailto",
	"data",
	"javascript",
	"about",
	"blob",
	"tauri",
	"asset",
	"ipc",
]);

class BrandError extends Error {}

// What a brand file may set: the brand and the theme that goes with it
const BRAND_FILE_PREFIXES = ["BRAND_", "VITE_THEME"];

// The folder of brand folders, which git ignores, and a brand's values in it
const BRANDS_DIR = "brands";
const BRAND_FILE = "brand.env";
// The default brand's own files are in public/launchleg/
const DEFAULT_FILES = "launchleg";

/**
 * The folder of a brand kept in brands/<name>/, if there is one.
 * @param {string} root The project folder
 * @param {string} name
 * @returns {string | undefined}
 */
const brandDir = (root, name) => {
	if (!/^[\w-]+$/.test(name) || name === DEFAULT_FILES) return undefined;
	const dir = path.join(root, BRANDS_DIR, name);
	return fs.existsSync(path.join(dir, BRAND_FILE)) ? dir : undefined;
};

/**
 * The file behind a path the app serves: /<name>/... is in brands/<name>/ for
 * a brand kept there, and everything else is in public/.
 * @param {string} root The project folder
 * @param {string} served Like /acme/logo.svg, with or without the first slash
 */
const publicFile = (root, served) => {
	const relative = path.posix
		.normalize(served.replace(/\\/g, "/"))
		.replace(/^\/+/, "");
	const [name, ...rest] = relative.split("/");
	const dir = rest.length ? brandDir(root, name) : undefined;
	return dir ? path.join(dir, ...rest) : path.join(root, "public", relative);
};

/**
 * The values of a brand folder. Paths in its brand.env start at the folder,
 * and files with the usual names (logo.svg, icons/, registry.json, theme.css)
 * are used without being named. They come out as the paths resolveBrand and
 * resolveTheme read: served ones (/<name>/logo.svg) and ones from the root.
 * @param {string} dir From brandDir
 * @returns {Record<string, string>}
 */
const readBrandDir = (dir) => {
	const name = path.basename(dir);
	const values = Object.fromEntries(
		Object.entries(
			parseEnv(fs.readFileSync(path.join(dir, BRAND_FILE), "utf8")),
		).filter(([key]) =>
			BRAND_FILE_PREFIXES.some((prefix) => key.startsWith(prefix)),
		),
	);
	const use = (key, usual, toPath) => {
		const set = values[key]?.trim();
		if (!set) {
			if (fs.existsSync(path.join(dir, usual))) values[key] = toPath(usual);
			return;
		}
		// An address, or a path the app serves or the system knows
		if (/^([a-z][a-z0-9+.-]*:|[\\/])/i.test(set)) return;
		const relative = path.posix.normalize(set.replace(/\\/g, "/"));
		if (relative.split("/")[0] === "..")
			throw new BrandError(`${key}: "${set}" is outside the brand's folder`);
		values[key] = toPath(relative);
	};
	const fromRoot = (file) => `${BRANDS_DIR}/${name}/${file}`;
	use("BRAND_LOGO", "logo.svg", (file) => `/${name}/${file}`);
	use("BRAND_REGISTRY", "registry.json", (file) => `/${name}/${file}`);
	use("BRAND_ICONS", "icons", fromRoot);
	// Set, it names a theme in src/themes/, as anywhere else
	if (!values.VITE_THEME?.trim() && fs.existsSync(path.join(dir, "theme.css")))
		values.VITE_THEME = fromRoot("theme.css");
	return values;
};

/**
 * The environment a build sees in this mode: the process environment over
 * the .env files, with the brand BRAND_ENV names over those.
 * @param {string} mode Vite's mode, like development
 * @param {string} root The project folder
 * @returns {Record<string, string>}
 */
const loadBrandEnv = (mode, root) => {
	const env = loadEnv(mode, root, "");
	const name = env.BRAND_ENV?.trim();
	if (!name) return env;
	if (!/^[\w-]+$/.test(name) || name === "local")
		throw new BrandError(
			"BRAND_ENV: use a brand's name, like acme for brands/acme/ or .env.acme",
		);
	const dir = brandDir(root, name);
	if (dir) {
		const values = readBrandDir(dir);
		// The process environment still wins, as it does over every .env file
		for (const key of Object.keys(values))
			if (process.env[key] !== undefined) delete values[key];
		return { ...env, ...values };
	}
	if (!fs.existsSync(path.join(root, `.env.${name}`)))
		throw new BrandError(
			`BRAND_ENV: neither ${BRANDS_DIR}/${name}/${BRAND_FILE} nor .env.${name} exists`,
		);
	// The process environment still wins, as it does over every .env file
	return { ...env, ...loadEnv(name, root, BRAND_FILE_PREFIXES) };
};

/**
 * The CSS file of the build's theme, VITE_THEME: a name in src/themes/, or a
 * brand folder's theme.css (see readBrandDir).
 * @param {Record<string, string | undefined>} env
 * @param {string} root The project folder
 */
const resolveTheme = (env, root) => {
	const theme = env.VITE_THEME?.trim() || "launchleg";
	if (/^brands\/[\w-]+\/theme\.css$/.test(theme)) return path.join(root, theme);
	const themesDir = path.join(root, "src", "themes");
	const file = path.join(themesDir, `${theme}.css`);
	if (/^[\w-]+$/.test(theme) && fs.existsSync(file)) return file;
	const available = fs
		.readdirSync(themesDir)
		.filter((name) => name.endsWith(".css"))
		.map((name) => name.slice(0, -".css".length));
	throw new BrandError(
		`VITE_THEME: there is no theme "${theme}". Available themes: ${available.join(", ")}`,
	);
};

/**
 * The variables a theme sets on the page itself, as a :root rule for
 * index.html: the loading screen shows before the theme's file has loaded.
 * Empty when it sets none.
 * @param {string} css The theme's CSS
 */
const themeRoot = (css) => {
	const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
	const set = [...text.matchAll(/:root\s*\{([^{}]*)\}/g)]
		// Not one inside a media query or another condition
		.filter(({ index }) => {
			const before = text.slice(0, index);
			return before.split("{").length === before.split("}").length;
		})
		.flatMap(([, body]) => body.trim().split(/\s*\n\s*/))
		.filter(Boolean);
	return set.length ? `:root { ${set.join(" ")} }` : "";
};

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} root The project folder
 */
const resolveBrand = (env, root) => {
	const value = (key, fallback) => {
		const raw = env[key]?.trim();
		return raw ? raw : fallback;
	};
	const fail = (key, problem) => {
		throw new BrandError(`${key}: ${problem}`);
	};
	const file = (key, relative, base = root) => {
		const full = path.resolve(base, relative);
		if (!fs.existsSync(full)) fail(key, `"${relative}" does not exist`);
		return full;
	};

	// Also the name of the app's folders (appDirectories)
	const name = value("BRAND_NAME", DEFAULT.name);
	if (!/^[^\\/:*?"<>|]+$/.test(name) || /^\.+$|[. ]$/.test(name))
		fail(
			"BRAND_NAME",
			"it names the app's folders: leave out \\ / : * ? \" < > | and don't end it with a dot or a space",
		);
	const shortName = value("BRAND_SHORT_NAME", name);
	const publisher = value("BRAND_PUBLISHER", shortName);
	// LaunchLeg's own descriptions are only true of LaunchLeg
	const isDefault = name === DEFAULT.name;
	const description = value(
		"BRAND_DESCRIPTION",
		isDefault ? DEFAULT.description : "Game launcher",
	);
	const longDescription = value(
		"BRAND_LONG_DESCRIPTION",
		isDefault ? DEFAULT.longDescription : description,
	);

	const identifier = value("BRAND_IDENTIFIER", DEFAULT_IDENTIFIER);
	if (!/^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/.test(identifier))
		fail(
			"BRAND_IDENTIFIER",
			"use a reverse domain name of letters, digits and hyphens, like com.example.launcher",
		);

	const scheme = value("BRAND_SCHEME", DEFAULT.scheme).toLowerCase();
	if (!/^[a-z][a-z0-9+.-]*$/.test(scheme) || RESERVED_SCHEMES.has(scheme))
		fail(
			"BRAND_SCHEME",
			"use a lowercase word of your own, like acme (links become acme://)",
		);

	// Under LaunchLeg's identifier a rebranded launcher would share its
	// settings and library
	if (
		identifier === DEFAULT_IDENTIFIER &&
		(name !== DEFAULT.name ||
			shortName !== DEFAULT.shortName ||
			scheme !== DEFAULT.scheme)
	)
		fail(
			"BRAND_IDENTIFIER",
			"a rebranded launcher needs an identifier of its own, like com.example.launcher",
		);
	// The app's folders are named after the name: another app under
	// LaunchLeg's would share them
	if (identifier !== DEFAULT_IDENTIFIER && name === DEFAULT.name)
		fail(
			"BRAND_NAME",
			`an app with its own identifier needs its own name: ${DEFAULT.name}'s folders are named after it`,
		);

	// The executable's file name, without .exe
	const binary = value(
		"BRAND_BINARY",
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || DEFAULT_BINARY,
	);
	if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(binary))
		fail(
			"BRAND_BINARY",
			"use letters, digits, dots, hyphens and underscores, like acme-launcher",
		);

	// The default install folder: <home>/Games/<folder>
	const folder = value("BRAND_FOLDER", shortName);
	if (!/^[^\\/:*?"<>|]+$/.test(folder) || /^\.+$/.test(folder))
		fail("BRAND_FOLDER", 'use a single folder name without \\ / : * ? " < > |');

	// Where Steam sign-ins are kept: <home>/<dataDir>
	const dataDir = value("BRAND_DATA_DIR", `.${scheme}`);
	if (!/^[^\\/:*?"<>|]+$/.test(dataDir) || /^\.+$/.test(dataDir))
		fail("BRAND_DATA_DIR", "use a single folder name, like .acme");

	const userAgent = value(
		"BRAND_USER_AGENT",
		name.replace(/[^A-Za-z0-9]/g, "") || "Launcher",
	);

	// A file the app serves (publicFile), shown in the app and as the page icon
	const logoFile = value("BRAND_LOGO", DEFAULT.logo);
	if (!fs.existsSync(publicFile(root, logoFile)))
		fail("BRAND_LOGO", `"${logoFile}" does not exist`);
	const logo = `/${logoFile.replace(/\\/g, "/").replace(/^\/+/, "")}`;

	// A folder made by `yarn tauri icon`, for the window and the installer
	const iconsDir = file("BRAND_ICONS", value("BRAND_ICONS", DEFAULT.icons));
	const icons = ICON_FILES.map((icon) =>
		path
			.relative(
				path.join(root, "src-tauri"),
				file("BRAND_ICONS", icon, iconsDir),
			)
			.replace(/\\/g, "/"),
	);

	// The built-in registry, read when the launcher runs: a registry JSON
	// shipped with the app (publicFile, served at /<file>) or a hosted
	// registry's https address
	const registrySource = value("BRAND_REGISTRY", DEFAULT.registry);
	let registry;
	if (/^[a-z][a-z0-9+.-]*:/i.test(registrySource)) {
		let url;
		try {
			url = new URL(registrySource);
		} catch {}
		if (url?.protocol !== "https:")
			fail(
				"BRAND_REGISTRY",
				"use an https:// address or a file in public/ or the brand's folder",
			);
		registry = registrySource;
	} else {
		const relative = registrySource
			.replace(/\\/g, "/")
			.replace(/^\/+/, "")
			.replace(/^public\//, "");
		if (!relative.endsWith(".json"))
			fail("BRAND_REGISTRY", "use a registry .json file");
		const full = publicFile(root, relative);
		const shown = path.relative(root, full).replace(/\\/g, "/");
		if (!fs.existsSync(full)) fail("BRAND_REGISTRY", `${shown} does not exist`);
		let id;
		try {
			({ id } = JSON.parse(fs.readFileSync(full, "utf8")));
		} catch {
			fail("BRAND_REGISTRY", `${shown} is not valid JSON`);
		}
		if (typeof id !== "string" || !id)
			fail("BRAND_REGISTRY", `${shown} has no registry id`);
		registry = `/${relative}`;
	}

	// Whether users may add registries of their own. Without, the launcher
	// shows only the built-in one
	const customRegistriesValue = value("BRAND_CUSTOM_REGISTRIES", "true");
	const customRegistries = { true: true, false: false }[
		customRegistriesValue.toLowerCase()
	];
	if (customRegistries === undefined)
		fail("BRAND_CUSTOM_REGISTRIES", "use true or false");

	// Whether users may add mods of their own to an instance. Without, only
	// the registries' mods are offered
	const customModsValue = value("BRAND_CUSTOM_MODS", "true");
	const customMods = { true: true, false: false }[
		customModsValue.toLowerCase()
	];
	if (customMods === undefined) fail("BRAND_CUSTOM_MODS", "use true or false");

	// Whether users may lay a theme of their own over the brand's
	const customThemeValue = value("BRAND_CUSTOM_THEME", "true");
	const customTheme = { true: true, false: false }[
		customThemeValue.toLowerCase()
	];
	if (customTheme === undefined)
		fail("BRAND_CUSTOM_THEME", "use true or false");

	// Whether users may give the registries' games pictures of their own
	const customArtworkValue = value("BRAND_CUSTOM_ARTWORK", "true");
	const customArtwork = { true: true, false: false }[
		customArtworkValue.toLowerCase()
	];
	if (customArtwork === undefined)
		fail("BRAND_CUSTOM_ARTWORK", "use true or false");

	// Whether users may connect a cloud server that keeps their saves and
	// settings
	const cloudValue = value("BRAND_CLOUD", "true");
	const cloud = { true: true, false: false }[cloudValue.toLowerCase()];
	if (cloud === undefined) fail("BRAND_CLOUD", "use true or false");

	// The only cloud server users may connect, instead of any they enter
	const cloudUrlValue = value("BRAND_CLOUD_URL", "");
	const cloudAddress = URL.parse(cloudUrlValue);
	// As the backend has it (server_url in src-tauri/src/cloud/client.rs)
	const cloudHere =
		cloudAddress?.protocol === "http:" && cloudAddress.hostname === "localhost";
	if (
		cloudUrlValue &&
		((cloudAddress?.protocol !== "https:" && !cloudHere) ||
			cloudAddress.href !== `${cloudAddress.origin}/`)
	)
		fail(
			"BRAND_CLOUD_URL",
			"use an https:// address without a path, like https://cloud.example.com (http:// only for localhost)",
		);
	if (cloudUrlValue && !cloud)
		fail("BRAND_CLOUD_URL", "leave it empty with BRAND_CLOUD=false");
	const cloudUrl = cloudAddress?.origin ?? "";

	// Whether the built-in registry's address stays out of what users see or
	// hand on: logs and report data
	const hideRegistryUrlValue = value("BRAND_HIDE_REGISTRY_URL", "false");
	const hideRegistryUrl = { true: true, false: false }[
		hideRegistryUrlValue.toLowerCase()
	];
	if (hideRegistryUrl === undefined)
		fail("BRAND_HIDE_REGISTRY_URL", "use true or false");

	// The web page that opens links to games. LaunchLeg's opens LaunchLeg's
	// links only
	const sharePage = value(
		"BRAND_SHARE_PAGE",
		scheme === DEFAULT.scheme ? DEFAULT.sharePage : "",
	);
	if (sharePage && !/^https:\/\/[^\s#]+$/.test(sharePage))
		fail("BRAND_SHARE_PAGE", "use an https:// address without a #");

	// Whether the window opens maximized
	const startMaximizedValue = value("BRAND_START_MAXIMIZED", "true");
	const startMaximized = { true: true, false: false }[
		startMaximizedValue.toLowerCase()
	];
	if (startMaximized === undefined)
		fail("BRAND_START_MAXIMIZED", "use true or false");

	// How the launcher is laid out: a library of many games, one game's
	// versions, or one game alone. The last two can't reach games of
	// registries the user adds, so they need custom registries off
	const layout = value("BRAND_LAYOUT", "library").toLowerCase();
	if (!["library", "versions", "game"].includes(layout))
		fail("BRAND_LAYOUT", "use library, versions or game");
	if (layout !== "library" && customRegistries)
		fail(
			"BRAND_LAYOUT",
			`the ${layout} layout needs BRAND_CUSTOM_REGISTRIES=false`,
		);

	// How often registries refresh while the launcher runs, in minutes. At
	// least a minute, and at most a week: a timer much longer than that never
	// fires as set
	const registryRefreshValue = value("BRAND_REGISTRY_REFRESH_MINUTES", "10");
	const registryRefreshMinutes = Number(registryRefreshValue);
	if (
		!/^\d+(\.\d+)?$/.test(registryRefreshValue) ||
		registryRefreshMinutes < 1 ||
		registryRefreshMinutes > 7 * 24 * 60
	)
		fail(
			"BRAND_REGISTRY_REFRESH_MINUTES",
			"use a number of minutes from 1 to 10080 (a week), like 10",
		);

	// Discord activity: the Discord application it is shown through, and the
	// brand's logo shown in the corner of the game's icon (an art asset
	// uploaded to that application, or an https address). Brands can share
	// one application: each one's logo is its own asset, named after its
	// scheme unless set. "none": no activity
	const discordValue = value(
		"BRAND_DISCORD_CLIENT_ID",
		DEFAULT.discordClientId,
	);
	const discordClientId = discordValue === "none" ? "" : discordValue;
	if (discordClientId && !/^\d{17,20}$/.test(discordClientId))
		fail(
			"BRAND_DISCORD_CLIENT_ID",
			"use the application ID from the Discord Developer Portal, all digits, or none",
		);
	const discordLogo = value(
		"BRAND_DISCORD_LOGO",
		scheme.replace(/[^a-z0-9_-]/g, "_").slice(0, 32),
	);
	if (!/^([a-z0-9_-]{1,32}|https:\/\/\S{1,500})$/.test(discordLogo))
		fail(
			"BRAND_DISCORD_LOGO",
			"use the name of an art asset of the Discord application, like acme, or an https:// address",
		);
	const discord = discordClientId
		? { clientId: discordClientId, logo: discordLogo }
		: undefined;

	// Where error reports go: a Sentry or GlitchTip project's DSN. No default,
	// so a build made from this code reports to nobody unless it says so
	const errorDsn = value("BRAND_ERROR_DSN", "");
	if (
		errorDsn &&
		!/^https:\/\/[^\s/@:]+@[^\s/@]+(\/[^\s/]+)*\/\d+$/.test(errorDsn)
	)
		fail(
			"BRAND_ERROR_DSN",
			"use a Sentry or GlitchTip project's DSN, like https://key@errors.example.com/1",
		);

	// No brand, LaunchLeg included, updates unless it names its own server
	const endpoint = value("BRAND_UPDATER_ENDPOINT", "");
	const pubkey = value("BRAND_UPDATER_PUBKEY", "");
	if (endpoint && !pubkey)
		fail(
			"BRAND_UPDATER_PUBKEY",
			"an updater endpoint needs the public key its updates are signed with",
		);
	if (endpoint && !/^https:\/\//.test(endpoint))
		fail("BRAND_UPDATER_ENDPOINT", "use an https:// address");
	// A second address, for players who choose nightly builds
	const nightly = value("BRAND_UPDATER_NIGHTLY_ENDPOINT", "");
	if (nightly && !endpoint)
		fail(
			"BRAND_UPDATER_NIGHTLY_ENDPOINT",
			"nightly updates need BRAND_UPDATER_ENDPOINT too",
		);
	if (nightly && !/^https:\/\//.test(nightly))
		fail("BRAND_UPDATER_NIGHTLY_ENDPOINT", "use an https:// address");
	const updater = endpoint ? { endpoint, nightly, pubkey } : undefined;

	return {
		name,
		shortName,
		publisher,
		description,
		longDescription,
		identifier,
		// Checked above: only LaunchLeg itself has its identifier
		rebranded: identifier !== DEFAULT_IDENTIFIER,
		scheme,
		binary,
		folder,
		dataDir,
		userAgent,
		logo,
		icons,
		registry,
		customRegistries,
		customMods,
		customTheme,
		customArtwork,
		cloud,
		cloudUrl,
		hideRegistryUrl,
		sharePage,
		layout,
		startMaximized,
		registryRefreshMinutes,
		updater,
		discord,
		errorDsn,
	};
};

/**
 * The brand as `yarn tauri dev` runs it: an app of its own, so it can run
 * beside an installed build of the same brand. Everything two copies would
 * share gets " Dev" or "-dev": the identifier (which keeps one copy running,
 * see tauri-plugin-single-instance), the name (the window title and the
 * settings, library and webview folders), the default games folder, the
 * folder of Steam sign-ins and the link scheme (a dev run registers it for
 * itself on Windows and Linux). The dev server's page uses it too
 * (vite.config.ts), so its folder and scheme match the window's.
 * @param {ReturnType<typeof resolveBrand>} brand
 * @returns {ReturnType<typeof resolveBrand>}
 */
const devBrand = (brand) => ({
	...brand,
	name: `${brand.name} Dev`,
	shortName: `${brand.shortName} Dev`,
	identifier: `${brand.identifier}.dev`,
	scheme: `${brand.scheme}-dev`,
	folder: `${brand.folder} Dev`,
	dataDir: `${brand.dataDir}-dev`,
	// It opens the installed build, whose scheme is another
	sharePage: "",
});

/**
 * What the web page needs to know, as `__BRAND__` (see src/lib/core/brand.ts).
 * @param {ReturnType<typeof resolveBrand>} brand
 */
const pageBrand = (brand) => ({
	name: brand.name,
	shortName: brand.shortName,
	rebranded: brand.rebranded,
	scheme: brand.scheme,
	folder: brand.folder,
	logo: brand.logo,
	registry: brand.registry,
	customRegistries: brand.customRegistries,
	customMods: brand.customMods,
	customTheme: brand.customTheme,
	customArtwork: brand.customArtwork,
	cloud: brand.cloud,
	cloudUrl: brand.cloudUrl,
	hideRegistryUrl: brand.hideRegistryUrl,
	sharePage: brand.sharePage,
	layout: brand.layout,
	registryRefreshMinutes: brand.registryRefreshMinutes,
	updater: !!brand.updater,
	nightly: !!brand.updater?.nightly,
	discord: !!brand.discord,
	errorReports: !!brand.errorDsn,
});

/**
 * The identifiers of the capability files in src-tauri/capabilities, except
 * the default brand's install folder (default-folder.json).
 * @param {string} root The project folder
 */
const capabilityIds = (root) => {
	const dir = path.join(root, "src-tauri", "capabilities");
	return fs
		.readdirSync(dir)
		.filter((file) => !file.startsWith("."))
		.map((file) => {
			if (!file.endsWith(".json"))
				throw new BrandError(
					`src-tauri/capabilities/${file}: only .json capability files are supported`,
				);
			const { identifier } = JSON.parse(
				fs.readFileSync(path.join(dir, file), "utf8"),
			);
			if (typeof identifier !== "string")
				throw new BrandError(`src-tauri/capabilities/${file}: no identifier`);
			return identifier;
		})
		.filter((identifier) => identifier !== DEFAULT_FOLDER_CAPABILITY)
		.sort();
};

/**
 * The app's folders, named after the app's full name rather than Tauri's
 * default, the identifier: <config>/<name> for settings, the library and
 * registries, and <local data>/<name>/Data for the webview, caches and logs.
 * On Windows <local data>/<name> is where the per-user installer puts the
 * app, hence the Data subfolder. src-tauri/src/system/app_dirs.rs moves folders an
 * older build named after the identifier, and src-tauri/windows/hooks.nsh
 * removes these on an uninstall that deletes app data.
 * @param {string} name The full name, BRAND_NAME
 */
const appDirectories = (name) => ({
	config: `$CONFIG/${name}`,
	data: `$DATA/${name}`,
	localData: `$LOCALDATA/${name}/Data`,
	cache: `$LOCALDATA/${name}/Data/Cache`,
	log: `$LOCALDATA/${name}/Data/Logs`,
});

/**
 * Whether this build leaves out other brands' files in public/ (see
 * brandPublicFiles). Off unless STRIP_OTHER_BRANDS=true, which the release workflow sets, so local builds
 * and dev keep every brand's files at hand. Not a BRAND_ variable: it is how
 * a build is made, not part of a brand, and a brand file can't set it.
 * @param {Record<string, string | undefined>} env
 */
const stripsOtherBrands = (env) => {
	const raw = env.STRIP_OTHER_BRANDS?.trim().toLowerCase() ?? "";
	if (raw === "" || raw === "false") return false;
	if (raw === "true") return true;
	throw new BrandError("STRIP_OTHER_BRANDS: use true or false");
};

/**
 * The Tauri configuration to merge over src-tauri/tauri.conf.json. Arrays
 * replace the original ones whole, so the window is copied and retitled.
 * @param {ReturnType<typeof resolveBrand>} brand
 * @param {any} base The parsed tauri.conf.json
 * @param {string[]} capabilities From capabilityIds
 */
const tauriBrandConfig = (brand, base, capabilities) => ({
	productName: brand.name,
	...(brand.binary !== DEFAULT_BINARY && { mainBinaryName: brand.binary }),
	identifier: brand.identifier,
	app: {
		windows: base.app.windows.map((window) => ({
			...window,
			title: brand.name,
			maximized: brand.startMaximized,
		})),
		appDirectoriesOverride: appDirectories(brand.name),
		security: {
			// Every capability file except default-folder.json, which holds the
			// default brand's install folder; this brand's comes inline
			capabilities: [
				...capabilities,
				{
					identifier: "brand-folder",
					description: "The brand's default install folder",
					windows: ["main"],
					permissions: [
						{
							identifier: "fs:scope",
							allow: [{ path: `$HOME/Games/${brand.folder}/**` }],
						},
					],
				},
			],
		},
	},
	bundle: {
		publisher: brand.publisher,
		shortDescription: brand.description,
		longDescription: brand.longDescription,
		icon: brand.icons,
		createUpdaterArtifacts: !!brand.updater,
		// Written beside this config by scripts/tauri.mjs
		linux: {
			deb: { files: { [metainfoPath(brand)]: METAINFO_FILE } },
			rpm: { files: { [metainfoPath(brand)]: METAINFO_FILE } },
		},
	},
	plugins: {
		"deep-link": { desktop: { schemes: [brand.scheme] } },
		updater: {
			pubkey: brand.updater?.pubkey ?? "",
			endpoints: brand.updater ? [brand.updater.endpoint] : [],
		},
	},
});

/**
 * Values the Rust code reads at compile time (option_env!).
 * @param {ReturnType<typeof resolveBrand>} brand
 */
const rustBrandEnv = (brand) => ({
	BRAND_DATA_DIR: brand.dataDir,
	BRAND_USER_AGENT: brand.userAgent,
	BRAND_DISCORD_CLIENT_ID: brand.discord?.clientId ?? "",
	BRAND_DISCORD_LOGO: brand.discord?.logo ?? "",
	BRAND_ERROR_DSN: brand.errorDsn,
	BRAND_CLOUD_URL: brand.cloudUrl,
	BRAND_UPDATER_NIGHTLY_ENDPOINT: brand.updater?.nightly ?? "",
});

/**
 * The files a build of this brand serves, as paths with "/" slashes that
 * publicFile finds. Each brand keeps its files in a folder of its own
 * (brands/<brand>/ or public/<brand>/), and a build carries only what this brand uses: its logo,
 * its built-in registry when that ships with the app, and every file that
 * registry names by a path the app serves (its images). Files at the top of
 * public/ (registry.schema.json) are for every brand and always ship.
 * @param {ReturnType<typeof resolveBrand>} brand
 * @param {string} root The project folder
 * @returns {string[]}
 */
const brandPublicFiles = (brand, root) => {
	const publicDir = path.join(root, "public");
	const files = new Set(
		fs
			.readdirSync(publicDir, { withFileTypes: true })
			.filter((entry) => entry.isFile() && !entry.name.startsWith("."))
			.map((entry) => entry.name),
	);
	const fromPublic = (served) => served.replace(/^\/+/, "");
	files.add(fromPublic(brand.logo));

	// A hosted registry brings its own images
	if (brand.registry.startsWith("/")) {
		const registryFile = fromPublic(brand.registry);
		files.add(registryFile);
		// Every string in it that is a path the app serves
		const served = [];
		const collect = (value) => {
			if (typeof value === "string") {
				if (/^\/[^/]/.test(value)) served.push(value);
			} else if (value && typeof value === "object")
				for (const item of Object.values(value)) collect(item);
		};
		collect(
			JSON.parse(fs.readFileSync(publicFile(root, registryFile), "utf8")),
		);
		for (const value of served) {
			const relative = path.posix.normalize(
				fromPublic(value.split(/[?#]/)[0]).replace(/\\/g, "/"),
			);
			// A path elsewhere is not the app's to serve
			if (relative === "." || relative.split("/")[0] === "..") continue;
			const full = publicFile(root, relative);
			if (!fs.existsSync(full) || !fs.statSync(full).isFile())
				throw new BrandError(
					`BRAND_REGISTRY: ${registryFile} names ${value}, but ${path.relative(root, full).replace(/\\/g, "/")} is not a file`,
				);
			files.add(relative);
		}
	}
	return [...files].sort();
};

export {
	BrandError,
	brandPublicFiles,
	capabilityIds,
	devBrand,
	loadBrandEnv,
	pageBrand,
	publicFile,
	resolveBrand,
	resolveTheme,
	rustBrandEnv,
	stripsOtherBrands,
	tauriBrandConfig,
	themeRoot,
};
