import BRAND from "#lib/core/brand.js";
import type { AppSettings } from "#schema/library.js";
import type { AppDetails } from "#schema/registry.js";

/*
 * How the player shows a game: its own name and pictures over the registry's.
 * Only what the launcher shows changes. What works by the name, such as
 * finding the game's file or its shortcuts, uses the registry's.
 */

interface Look {
	name?: string;
	// Addresses the page shows them by
	cover?: string;
	background?: string;
}

/**
 * The games with a look of their own, by app id. Pictures picked before stay
 * unused in a brand that doesn't allow them (BRAND_CUSTOM_ARTWORK).
 */
const customLooks = (
	settings: Readonly<Record<string, AppSettings>>,
	pictureUrl: (appId: string, file: string) => string,
): Record<string, Look> =>
	Object.fromEntries(
		Object.entries(settings).flatMap(([appId, { customName, ...pictures }]) => {
			const { customCover, customBackground } = BRAND.customArtwork
				? pictures
				: {};
			return customName || customCover || customBackground
				? [
						[
							appId,
							{
								name: customName,
								cover: customCover && pictureUrl(appId, customCover),
								background:
									customBackground && pictureUrl(appId, customBackground),
							},
						],
					]
				: [];
		}),
	);

const listedNames = new WeakMap<object, string>();

/** The name the game's registry gives it, whatever the player calls it. */
const listedName = (app: Pick<AppDetails, "name">): string =>
	listedNames.get(app) ?? app.name;

const withLook = (app: AppDetails, look: Look | undefined): AppDetails => {
	if (!look) return app;
	const { name, cover, background } = look;
	const shown: AppDetails = {
		...app,
		name: name ?? app.name,
		assets: {
			...app.assets,
			...(cover && { card: cover }),
			...(background && { background }),
		},
		// A version's own background would hide the one picked
		instances: background
			? app.instances.map((instance) =>
					instance.assets?.background
						? { ...instance, assets: { ...instance.assets, background } }
						: instance,
				)
			: app.instances,
	};
	listedNames.set(shown, listedName(app));
	return shown;
};

export type { Look };
export { customLooks, listedName, withLook };
