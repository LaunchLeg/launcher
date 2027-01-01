export interface Brand {
	name: string;
	shortName: string;
	publisher: string;
	description: string;
	longDescription: string;
	identifier: string;
	scheme: string;
	/** Executable file name, without .exe */
	binary: string;
	folder: string;
	dataDir: string;
	userAgent: string;
	/** Path the page serves it at, like /launchleg/logo.svg */
	logo: string;
	/** Icon files, relative to src-tauri/ */
	icons: string[];
	/** Where the built-in registry is read: /<file the app serves> or an https address */
	registry: string;
	/** Whether users may add registries of their own */
	customRegistries: boolean;
	/** Whether users may add mods of their own to an instance */
	customMods: boolean;
	/** Whether users may lay a theme of their own over the brand's */
	customTheme: boolean;
	/** Whether users may give the registries' games pictures of their own */
	customArtwork: boolean;
	/** Whether users may connect a cloud server */
	cloud: boolean;
	/** The only cloud server they may connect; empty for any */
	cloudUrl: string;
	/** Whether the built-in registry's address stays out of logs and report data */
	hideRegistryUrl: boolean;
	/** The web page that opens links to games; empty without one */
	sharePage: string;
	/** How the launcher is laid out: many games, one game's versions, or one game */
	layout: "library" | "versions" | "game";
	/** Whether the window opens maximized */
	startMaximized: boolean;
	/** How often registries refresh while the launcher runs, in minutes */
	registryRefreshMinutes: number;
	/** `nightly`: where the nightly channel looks; empty without one */
	updater: { endpoint: string; nightly: string; pubkey: string } | undefined;
	/** The Discord application for the activity, and the logo in its corner */
	discord: { clientId: string; logo: string } | undefined;
	/** The DSN error reports go to; empty without */
	errorDsn: string;
}

export interface PageBrand {
	name: string;
	shortName: string;
	scheme: string;
	folder: string;
	logo: string;
	registry: string;
	customRegistries: boolean;
	customMods: boolean;
	customTheme: boolean;
	customArtwork: boolean;
	cloud: boolean;
	cloudUrl: string;
	hideRegistryUrl: boolean;
	sharePage: string;
	layout: "library" | "versions" | "game";
	registryRefreshMinutes: number;
	updater: boolean;
	nightly: boolean;
	discord: boolean;
	errorReports: boolean;
}

export class BrandError extends Error {}

export function resolveBrand(
	env: Record<string, string | undefined>,
	root: string,
): Brand;

/** The brand as `yarn tauri dev` runs it, beside an installed build */
export function devBrand(brand: Brand): Brand;

export function pageBrand(brand: Brand): PageBrand;

export function loadBrandEnv(
	mode: string,
	root: string,
): Record<string, string>;

export function capabilityIds(root: string): string[];

export function brandPublicFiles(brand: Brand, root: string): string[];

/** The file behind a path the app serves: in brands/<name>/ or public/ */
export function publicFile(root: string, served: string): string;

/** The CSS file of the build's theme */
export function resolveTheme(
	env: Record<string, string | undefined>,
	root: string,
): string;

/** The variables a theme sets on the page, as a :root rule; empty without any */
export function themeRoot(css: string): string;

export function stripsOtherBrands(
	env: Record<string, string | undefined>,
): boolean;

export function tauriBrandConfig(
	brand: Brand,
	base: unknown,
	capabilities: string[],
): Record<string, unknown>;

export function rustBrandEnv(brand: Brand): Record<string, string>;
