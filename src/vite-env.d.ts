/// <reference types="vite/client" />

// The build's theme stylesheet, aliased in vite.config.ts
declare module "#theme";

// The build's branding (BRAND_*), defined in vite.config.ts; read it through
// #lib/brand.js
declare const __BRAND__: {
	name: string;
	shortName: string;
	rebranded: boolean;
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
};
