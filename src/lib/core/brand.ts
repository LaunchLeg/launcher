/**
 * The launcher's branding, fixed when it is built from the BRAND_* variables
 * (see scripts/brand.mjs and .env.example).
 */
const BRAND = {
	/** The launcher's full name, like "LaunchLeg" */
	name: __BRAND__.name,
	/** The short name, like "LaunchLeg" */
	shortName: __BRAND__.shortName,
	/** Whether this is another brand than LaunchLeg, which then credits it */
	rebranded: __BRAND__.rebranded,
	/** The scheme of its links, like "launchleg" for launchleg:// */
	scheme: __BRAND__.scheme,
	/** The default install folder's name, under <home>/Games */
	folder: __BRAND__.folder,
	/** The logo's path on the page */
	logo: __BRAND__.logo,
	/** Where the built-in registry is read: /<file in public/> or an https address */
	registry: __BRAND__.registry,
	/** Whether users may add registries of their own; without, only the built-in one is shown */
	customRegistries: __BRAND__.customRegistries,
	/** Whether users may add mods of their own to an instance; without, only the registries' are offered */
	customMods: __BRAND__.customMods,
	/** Whether users may lay a theme of their own over the brand's */
	customTheme: __BRAND__.customTheme,
	/** Whether users may give the registries' games a cover and background of their own */
	customArtwork: __BRAND__.customArtwork,
	/** Whether users may connect a cloud server that keeps their saves and settings */
	cloud: __BRAND__.cloud,
	/** The only cloud server they may connect; empty for any they enter */
	cloudUrl: __BRAND__.cloudUrl,
	/** Whether the built-in registry's address stays out of logs, report data and clouds */
	hideRegistryUrl: __BRAND__.hideRegistryUrl,
	/** The web page that opens links to games; empty to share the scheme's own links */
	sharePage: __BRAND__.sharePage,
	/**
	 * How the launcher is laid out (see src/components/shell/sidebar.tsx):
	 * - library: Library, Browse and the games in the library
	 * - versions: the built-in registry's games, each with its versions
	 * - game: the built-in registry's games alone, in a narrow sidebar
	 */
	layout: __BRAND__.layout,
	/** How often registries refresh while the launcher runs, in minutes */
	registryRefreshMinutes: __BRAND__.registryRefreshMinutes,
	/** Whether the build has an update server to check */
	updater: __BRAND__.updater,
	/** Whether the player may choose nightly builds as updates */
	nightly: __BRAND__.nightly,
	/** Whether the build has a Discord application to show the user's activity with */
	discord: __BRAND__.discord,
	/** Whether the build has a server to send error reports to */
	errorReports: __BRAND__.errorReports,
} as const;

/** A registry's address to show or hand on; none for a built-in one the brand hides. */
const publicRegistryUrl = (url: string | undefined): string | undefined =>
	BRAND.hideRegistryUrl && url === BRAND.registry ? undefined : url;

/** The project every brand is built from, credited in the settings of the others. */
const PROJECT = {
	name: "LaunchLeg",
	url: "https://github.com/LaunchLeg/launcher",
} as const;

export { PROJECT, publicRegistryUrl };
export default BRAND;
