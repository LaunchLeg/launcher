import { registryApps } from "#lib/tools/core.js";
import type {
	AppDetails,
	RegistryDetails,
	ToolDetails,
} from "#schema/registry.js";

/**
 * Which registry images are kept on disk (src-tauri/src/registry/assets.rs):
 * only an installed game's. Its app images (logo, card, background, icon)
 * while any instance of it is installed, and an instance's background while
 * that instance is. Everything else shows from its https address.
 */

/** Installed instance tags by app id. */
type Installed = ReadonlyMap<string, ReadonlySet<string>>;

/** Kept files' addresses by app id, then by asset key. */
type KeptAssets = Record<string, Record<string, string>>;

interface WantedAsset {
	appId: string;
	key: string;
	url: string;
}

const isRemoteUrl = (url: string): boolean =>
	url.startsWith("http://") || url.startsWith("https://");

/** Whether an image can be kept: the backend fetches over https only. */
const isKeepable = (url: string): boolean => url.startsWith("https://");

/**
 * The asset key an instance's image is kept under. Keys take only lowercase
 * letters, digits and underscores (src-tauri/src/registry/assets.rs), so every other
 * character of the tag is written as _<hex>_: two tags never share a key, and
 * the "instance_" prefix keeps them apart from the app's own.
 */
const instanceAssetKey = (tag: string, assetKey: string) =>
	`instance_${tag.replace(/[^a-z0-9]/g, (c) => `_${c.codePointAt(0)?.toString(16)}_`)}_${assetKey}`;

const appAssetKeys = (app: AppDetails) =>
	Object.keys(app.assets) as Array<keyof AppDetails["assets"]>;

/** The images of `registry` to keep for what is installed. */
const wantedAssets = (
	registry: RegistryDetails,
	installed: Installed,
): WantedAsset[] =>
	registryApps(registry).flatMap((app) => {
		const tags = installed.get(app.id);
		if (!tags?.size) return [];
		const wanted: WantedAsset[] = [];
		for (const key of appAssetKeys(app)) {
			const url = app.assets[key];
			if (url && isKeepable(url)) wanted.push({ appId: app.id, key, url });
		}
		// Of an instance's images only the background is shown
		for (const instance of app.instances) {
			const url = instance.assets?.background;
			if (tags.has(instance.version) && url && isKeepable(url))
				wanted.push({
					appId: app.id,
					key: instanceAssetKey(instance.version, "background"),
					url,
				});
		}
		return wanted;
	});

/** Whether every image in `wanted` has a kept file. */
const allKept = (wanted: WantedAsset[], kept: KeptAssets): boolean =>
	wanted.every(({ appId, key }) => kept[appId]?.[key]);

/** The app with the addresses of its kept images in place of theirs. */
const withKeptAssets = (
	app: AppDetails,
	kept: KeptAssets | undefined,
): AppDetails => {
	const files = kept?.[app.id];
	if (!files) return app;
	const assets = { ...app.assets };
	for (const key of appAssetKeys(app)) {
		const file = files[key];
		if (file) assets[key] = file;
	}
	return {
		...app,
		assets,
		instances: app.instances.map((instance) => {
			const file = files[instanceAssetKey(instance.version, "background")];
			return file && instance.assets
				? { ...instance, assets: { ...instance.assets, background: file } }
				: instance;
		}),
	};
};

/** The tool with its kept images in place, as withKeptAssets does for an app. */
const withKeptToolAssets = (
	tool: ToolDetails,
	kept: KeptAssets | undefined,
): ToolDetails => {
	const files = kept?.[tool.id];
	if (!files) return tool;
	const assets = { ...tool.assets };
	for (const key of ["logo", "card", "background", "icon"] as const) {
		const file = files[key];
		if (file && assets[key]) assets[key] = file;
	}
	return { ...tool, assets };
};

/** The registry with each app's kept images in place: see withKeptAssets. */
const registryWithKeptAssets = (
	registry: RegistryDetails,
	kept: KeptAssets | undefined,
): RegistryDetails =>
	kept
		? {
				...registry,
				apps: registry.apps.map((app) => withKeptAssets(app, kept)),
				tools: registry.tools?.map((tool) => withKeptToolAssets(tool, kept)),
			}
		: registry;

export {
	allKept,
	type Installed,
	instanceAssetKey,
	isRemoteUrl,
	type KeptAssets,
	registryWithKeptAssets,
	type WantedAsset,
	wantedAssets,
	withKeptAssets,
};
