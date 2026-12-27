import { platform } from "@tauri-apps/plugin-os";
import { useEffect, useState } from "react";
import BRAND from "#lib/core/brand.js";
import { invokeCommand } from "#lib/core/errors.js";
import type { Translate } from "#lib/core/i18n.js";
import { listedName } from "#lib/library/look.js";
import { launchLink } from "#lib/system/links.js";
import type { AppDetails, InstanceDetails } from "#schema/registry.js";

/**
 * Desktop, Start menu and Steam library shortcuts that start an instance
 * through its launch link (src-tauri/src/system/shortcuts.rs). The menu is the
 * Start menu on Windows and the applications menu on Linux; other systems have
 * no shortcuts. Steam is a place only where someone uses it (see
 * useShortcutPlaces).
 */
type ShortcutPlace = "desktop" | "menu" | "steam";
const SHORTCUT_PLACES: readonly ShortcutPlace[] = ["desktop", "menu", "steam"];

const isShortcutPlace = (place: unknown): place is ShortcutPlace =>
	(SHORTCUT_PLACES as readonly unknown[]).includes(place);

const shortcutsSupported = () => {
	const os = platform();
	return os === "windows" || os === "linux";
};

/** The places a shortcut can go on this computer. */
const useShortcutPlaces = (): readonly ShortcutPlace[] => {
	const [steam, setSteam] = useState(false);
	useEffect(() => {
		if (!shortcutsSupported()) return;
		let stale = false;
		invokeCommand<boolean>("steam_shortcuts_ready")
			.then((ready) => {
				if (!stale) setSteam(!!ready);
			})
			.catch((err) => console.warn("Looking for Steam failed:", err));
		return () => {
			stale = true;
		};
	}, []);
	if (!shortcutsSupported()) return [];
	return SHORTCUT_PLACES.filter((place) => place !== "steam" || steam);
};

/** What a place is called on this system. */
const shortcutPlaceLabel = (t: Translate, place: ShortcutPlace) =>
	place === "steam"
		? t("shortcuts.steam")
		: place === "desktop"
			? t("shortcuts.desktop")
			: platform() === "windows"
				? t("shortcuts.start_menu")
				: t("shortcuts.app_menu");

// The sizes the picture is drawn at: Windows picks one for each view, Linux
// takes the biggest
const ICON_SIZES = [256, 48, 32, 16];
const LOAD_TIMEOUT_MS = 10_000;

const loadImage = (src: string) =>
	new Promise<HTMLImageElement>((resolve, reject) => {
		const image = new Image();
		// Kept copies come from the asset protocol, another origin that allows
		// this one: without it the canvas could not be read
		image.crossOrigin = "anonymous";
		const timer = setTimeout(
			() => reject(new Error("timed out")),
			LOAD_TIMEOUT_MS,
		);
		image.onload = () => {
			clearTimeout(timer);
			resolve(image);
		};
		image.onerror = () => {
			clearTimeout(timer);
			reject(new Error(`could not load ${src}`));
		};
		image.src = src;
	});

/** The image as square PNGs at each size, centered, base64-encoded. */
const drawIcons = (image: HTMLImageElement): string[] => {
	// An SVG without a size of its own reads as 0 by 0: drawn square
	const width = image.naturalWidth || 1;
	const height = image.naturalHeight || 1;
	return ICON_SIZES.map((size) => {
		const canvas = document.createElement("canvas");
		canvas.width = size;
		canvas.height = size;
		const context = canvas.getContext("2d");
		if (!context) throw new Error("no canvas");
		context.imageSmoothingQuality = "high";
		const scale = size / Math.max(width, height);
		const drawnWidth = width * scale;
		const drawnHeight = height * scale;
		context.drawImage(
			image,
			(size - drawnWidth) / 2,
			(size - drawnHeight) / 2,
			drawnWidth,
			drawnHeight,
		);
		// Throws when the image came from a server that doesn't allow it
		return canvas
			.toDataURL("image/png")
			.replace(/^data:image\/png;base64,/, "");
	});
};

// The pictures Steam shows a game with, and which of the app's is cut to each
const STEAM_ART = {
	portrait: { width: 600, height: 900, from: ["background", "card"] },
	wide: { width: 920, height: 430, from: ["card", "background"] },
	hero: { width: 1920, height: 620, from: ["background", "card"] },
} as const;

/** The image filling a width and height, cut around its middle, as a base64 JPEG. */
const drawCover = (image: HTMLImageElement, width: number, height: number) => {
	const canvas = document.createElement("canvas");
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext("2d");
	if (!context) throw new Error("no canvas");
	context.imageSmoothingQuality = "high";
	const from = [image.naturalWidth || 1, image.naturalHeight || 1] as const;
	const scale = Math.max(width / from[0], height / from[1]);
	const drawn = [from[0] * scale, from[1] * scale] as const;
	context.drawImage(
		image,
		(width - drawn[0]) / 2,
		(height - drawn[1]) / 2,
		...drawn,
	);
	return canvas
		.toDataURL("image/jpeg", 0.9)
		.replace(/^data:image\/jpeg;base64,/, "");
};

/** The game's pictures in the Steam library; those that could be drawn. */
const steamArt = async (app: AppDetails): Promise<Record<string, string>> => {
	const art: Record<string, string> = {};
	for (const [name, { width, height, from }] of Object.entries(STEAM_ART)) {
		for (const asset of from) {
			const src = app.assets[asset];
			if (!src) continue;
			try {
				art[name] = drawCover(await loadImage(src), width, height);
				break;
			} catch (err) {
				console.warn("Drawing a picture for Steam failed:", err);
			}
		}
	}
	return art;
};

/**
 * The shortcut's picture: the app's `icon`, else its `logo`, else the
 * launcher's logo, as the page shows them. None when no image could be
 * drawn: the launcher's own icon is used then.
 */
const shortcutIcons = async (app: AppDetails): Promise<string[]> => {
	for (const src of [app.assets.icon, app.assets.logo, BRAND.logo]) {
		if (!src) continue;
		try {
			return drawIcons(await loadImage(src));
		} catch (err) {
			console.warn("Drawing the shortcut's picture failed:", err);
		}
	}
	return [];
};

/**
 * The game's name under the shortcut: the one its registry gives it, as
 * Windows' shortcuts are found again by it, with the instance's own
 * name, or its tag when the app has others, so two never share a file name.
 */
const shortcutName = (app: AppDetails, instance: InstanceDetails) => {
	const name =
		instance.name?.trim() ||
		(app.instances.length > 1 ? instance.version : undefined);
	const game = listedName(app);
	return name && name !== game ? `${game} (${name})` : game;
};

const shortcutTarget = (app: AppDetails, instance: InstanceDetails) => ({
	appId: app.id,
	instanceId: instance.version,
	name: shortcutName(app, instance),
	link: launchLink(app.id, instance.version),
});

/** Makes the instance's shortcuts in `places`, or makes them again with the current name and picture. */
const createShortcuts = async (
	app: AppDetails,
	instance: InstanceDetails,
	places: readonly ShortcutPlace[],
) => {
	if (!places.length || !shortcutsSupported()) return;
	await invokeCommand<void>("create_shortcuts", {
		shortcut: {
			...shortcutTarget(app, instance),
			icons: await shortcutIcons(app),
			...(places.includes("steam") && { steamArt: await steamArt(app) }),
		},
		places,
	});
};

/** Where the instance has a shortcut. */
const shortcutPlaces = async (
	app: AppDetails,
	instance: InstanceDetails,
): Promise<ShortcutPlace[]> => {
	if (!shortcutsSupported()) return [];
	return invokeCommand<ShortcutPlace[]>("shortcut_places", {
		target: shortcutTarget(app, instance),
	});
};

/** Removes the instance's shortcuts from `places`, all of them by default. */
const removeShortcuts = async (
	app: AppDetails,
	instance: InstanceDetails,
	places: readonly ShortcutPlace[] = SHORTCUT_PLACES,
) => {
	if (!shortcutsSupported()) return;
	await invokeCommand<void>("remove_shortcuts", {
		target: shortcutTarget(app, instance),
		places,
	});
};

export type { ShortcutPlace };
export {
	createShortcuts,
	isShortcutPlace,
	removeShortcuts,
	shortcutName,
	shortcutPlaceLabel,
	shortcutPlaces,
	shortcutsSupported,
	useShortcutPlaces,
};
