import { useMemo } from "react";
import { useLocale, useTranslations } from "use-intl";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import BRAND from "#lib/core/brand.js";
import type { LibraryGame } from "#lib/library/catalog.js";
import { playTimeText } from "#lib/library/playtime.js";
import type { LibraryEntry } from "#schema/library.js";
import type { AppDetails } from "#schema/registry.js";

/**
 * Whether Browse is left out: in a layout without a Library
 * (BRAND_LAYOUT versions or game), once the registry has a game to show
 * instead. Until then Browse is where the launcher says it has none yet.
 */
const useWithoutBrowse = (): boolean => {
	const { apps } = useRegistry();
	return BRAND.layout !== "library" && apps.length > 0;
};

/**
 * Whether the launcher goes without its sidebar: outside the library layout
 * (BRAND_LAYOUT), a registry with one game that lists one version leaves
 * nothing to pick, so the game's page fills the window. Undefined while the
 * registry loads.
 */
const useNoSidebar = (openInstanceId?: string): boolean | undefined => {
	const { apps, loading } = useRegistry();
	const { entries } = useLibrary();
	if (loading) return undefined;
	return (
		BRAND.layout !== "library" &&
		apps.length === 1 &&
		listedInstances(apps[0], entries, openInstanceId).length <= 1
	);
};

/** The page a game opens: its instance in the library, or its own choice. */
const gameHref = (app: AppDetails, game: LibraryGame | undefined) =>
	game ? `~/apps/${app.id}/instances/${game.instanceId}` : `~/apps/${app.id}`;

/**
 * The instances a game lists to switch between: hidden ones are left out,
 * by the registry or the user, unless it is the one open.
 */
const listedInstances = (
	app: AppDetails,
	entries: LibraryEntry[],
	openTag: string | undefined,
) =>
	app.instances.filter((instance) => {
		const hiddenByUser =
			entries.find(
				(e) => e.appId === app.id && e.instanceId === instance.version,
			)?.hidden ?? false;
		return (
			!(hiddenByUser || (instance.hidden ?? false)) ||
			instance.version === openTag
		);
	});

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
	["year", 365 * 24 * 3600_000],
	["month", 30 * 24 * 3600_000],
	["day", 24 * 3600_000],
	["hour", 3600_000],
	["minute", 60_000],
];

/** "yesterday", "3 days ago" and the like, in the display language. */
const useTimeAgo = () => {
	const t = useTranslations();
	const language = useLocale();
	const format = useMemo(
		() => new Intl.RelativeTimeFormat(language, { numeric: "auto" }),
		[language],
	);
	return (ms: number) => {
		const elapsed = Math.max(0, Date.now() - ms);
		for (const [unit, size] of UNITS)
			if (elapsed >= size)
				return format.format(-Math.floor(elapsed / size), unit);
		return t("library.just_now");
	};
};

/** How long a game was played, like "2.5 hr"; undefined under a minute. */
const usePlayTime = () => {
	const language = useLocale();
	return (seconds: number | undefined) => playTimeText(seconds, language);
};

export {
	gameHref,
	listedInstances,
	useNoSidebar,
	usePlayTime,
	useTimeAgo,
	useWithoutBrowse,
};
