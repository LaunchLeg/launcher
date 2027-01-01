import {
	RiArrowRightUpLine,
	RiDeleteBinLine,
	RiDiscordFill,
	RiFolderOpenLine,
	RiPlayFill,
	RiSettings3Line,
	RiShareLine,
	RiStackLine,
	RiStarLine,
	RiStarOffLine,
} from "@remixicon/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useTranslations } from "use-intl";
import { useLocation } from "wouter";
import { openGameCollections } from "#components/dialogs/collections.js";
import { openShareGame } from "#components/dialogs/shareGame.js";
import { openUninstallGame } from "#components/dialogs/uninstallGame.js";
import { useLibrary } from "#components/providers/library.js";
import { useLibraryGames } from "#components/providers/libraryGames.js";
import { useDeepLinks } from "#components/providers/links.js";
import { useRegistry } from "#components/providers/registry.js";
import useShelf from "#components/shell/shelf.js";
import type { MenuEntry } from "#components/ui/contextMenu.js";
import BRAND from "#lib/core/brand.js";
import { toLauncherError } from "#lib/core/errors.js";
import { openPath } from "#lib/system/open.js";
import { canShare } from "#lib/system/share.js";
import type { AppDetails } from "#schema/registry.js";

interface GameMenuOptions {
	// One version of it, as the sidebar lists them; else the one it opens
	instanceId?: string;
	// What the list it is in adds, before uninstalling and the settings
	extra?: MenuEntry[];
}

/**
 * The right-click menu of a game or tool, wherever it is listed: launch it
 * (or open it while it runs), its install folder, a link to share, its
 * Discord, uninstalling it and, always last, its settings. Its page is what
 * a plain click opens. Only what applies right now is listed.
 */
const useGameMenu = () => {
	const t = useTranslations();
	const [, navigate] = useLocation();
	const { requestLaunch } = useDeepLinks();
	const { getEntry } = useLibrary();
	const { registryOf, isUnlisted } = useRegistry();
	const { byApp, downloads, isPlaying, isStarting, isInstalled } =
		useLibraryGames();
	const { isFavourite, canSort, toggleFavourite } = useShelf();

	return (
		app: AppDetails,
		{ instanceId, extra = [] }: GameMenuOptions = {},
	): MenuEntry[] => {
		const game = byApp.get(app.id);
		const version = instanceId ?? game?.instanceId;
		const href = version
			? `~/apps/${app.id}/instances/${version}`
			: `~/apps/${app.id}`;
		const entry = version ? getEntry(app.id, version) : undefined;
		const installed = !!version && isInstalled(app.id, version);
		const playing = isPlaying(app.id);
		const busy = downloads.has(app.id) || isStarting(app.id);

		const entries: MenuEntry[] = [];
		if (playing)
			entries.push({
				label: t("common.open"),
				icon: RiArrowRightUpLine,
				primary: true,
				onSelect: () => navigate(href),
			});
		else if (installed && version && !busy)
			entries.push({
				label: t("version.launch"),
				icon: RiPlayFill,
				primary: true,
				onSelect: () => requestLaunch(app.id, version),
			});
		if (entry && installed)
			entries.push({
				label: t("menu.open_folder"),
				icon: RiFolderOpenLine,
				onSelect: () =>
					openPath(entry.installPath).catch((err) => {
						throw toLauncherError(err, "errors.launcher.open_folder_failed");
					}),
			});
		if (canSort(app.id)) {
			const favourite = isFavourite(app.id);
			entries.push({
				label: favourite ? t("favourites.remove") : t("favourites.add"),
				icon: favourite ? RiStarOffLine : RiStarLine,
				onSelect: () => toggleFavourite(app.id),
			});
			// Filters of the library, which only its layout has
			if (BRAND.layout === "library")
				entries.push({
					label: t("collections.menu"),
					icon: RiStackLine,
					onSelect: () => openGameCollections(app),
				});
		}
		// The player's own games are only on this computer
		if (canShare(registryOf(app.id)))
			entries.push({
				label: t("share.menu"),
				icon: RiShareLine,
				onSelect: () =>
					openShareGame(
						app,
						instanceId &&
							app.instances.length > 1 &&
							!isUnlisted(app.id, instanceId)
							? instanceId
							: undefined,
					),
			});
		const discord = app.links?.discord;
		if (discord)
			entries.push({
				label: t("version.actions.discord"),
				icon: RiDiscordFill,
				onSelect: () => openUrl(discord),
			});
		if (extra.length) entries.push("separator", ...extra);
		if (entry) {
			if (entries.length) entries.push("separator");
			if (!playing && !busy)
				entries.push({
					label: entry.own
						? t("library.own.remove.label")
						: t("selection.uninstall"),
					icon: RiDeleteBinLine,
					danger: true,
					onSelect: () => openUninstallGame(app, entry),
				});
			entries.push({
				label: t("version.actions.settings"),
				icon: RiSettings3Line,
				onSelect: () => navigate(`${href}/settings`),
			});
		}
		return entries;
	};
};

export default useGameMenu;
