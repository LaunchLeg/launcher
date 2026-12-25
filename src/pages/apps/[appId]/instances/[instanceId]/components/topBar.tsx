import {
	RiDiscordFill,
	RiGlobalLine,
	RiLayoutGridLine,
	RiMoreLine,
	RiSettings3Line,
} from "@remixicon/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useTranslations } from "use-intl";
import { Link } from "wouter";
import FavouriteButton from "#components/shell/favourite.js";
import { useNoSidebar } from "#components/shell/games.js";
import LauncherUpdate from "#components/shell/launcherUpdate.js";
import BrandMark from "#components/ui/brand.js";
import { useContextMenu } from "#components/ui/contextMenu.js";
import type { AppDetails } from "#schema/registry.js";

// Quiet controls that sit on the instance artwork
const overlayAction =
	"flex h-10 cursor-pointer flex-row items-center justify-center gap-1.5 text-sm rounded-icon-button border border-line-overlay bg-surface/90 text-fg-soft shadow-(--shadow-overlay) transition-colors duration-150 ease-out-quint outline-none hover:border-line-hover hover:bg-raised hover:text-fg-strong focus-visible:ring-2 focus-visible:ring-focus/60";

interface TopBarProps {
	app: AppDetails;
	instanceId: string;
	// The cards under the name are being arranged
	customizing: boolean;
	onCustomize: () => void;
}

/** The buttons over the instance's artwork. */
const TopBar = ({ app, instanceId, customizing, onCustomize }: TopBarProps) => {
	const { id: appId, links } = app;
	const t = useTranslations();
	const noSidebar = useNoSidebar(instanceId);
	const { website, discord } = links ?? {};
	const moreMenu = useContextMenu()(() => [
		...(website
			? [
					{
						label: t("version.actions.website"),
						icon: RiGlobalLine,
						onSelect: () => openUrl(website),
					},
				]
			: []),
		...(discord
			? [
					{
						label: t("version.actions.discord"),
						icon: RiDiscordFill,
						onSelect: () => openUrl(discord),
					},
				]
			: []),
		...(website || discord ? ["separator" as const] : []),
		{
			label: customizing ? t("cards.done") : t("cards.customize"),
			icon: RiLayoutGridLine,
			onSelect: onCustomize,
		},
	]);
	return (
		<header className="relative flex-row items-center justify-between gap-4 p-4 [display:var(--instance-header-display)]">
			{/* Without a sidebar, the brand shows here */}
			{noSidebar ? (
				<span className="flex h-10 flex-row items-center rounded-icon-button border border-line-overlay bg-surface/90 px-3 shadow-(--shadow-overlay)">
					<BrandMark imgClassName="size-6" labelClassName="text-sm" />
				</span>
			) : (
				<span />
			)}
			<nav
				aria-label={t("a11y.game_nav")}
				className="flex flex-row items-center gap-1.5"
			>
				{noSidebar && <LauncherUpdate />}
				<FavouriteButton appId={appId} className={`${overlayAction} w-10`} />
				<button
					type="button"
					className={`${overlayAction} pr-3 pl-2.5`}
					aria-haspopup="menu"
					onClick={moreMenu}
				>
					<RiMoreLine className="size-5" />
					{t("version.actions.more")}
				</button>
				<Link to="/settings" className={`${overlayAction} pr-3 pl-2.5`}>
					<RiSettings3Line className="size-5" />
					{t("version.actions.settings")}
				</Link>
			</nav>
		</header>
	);
};

export default TopBar;
