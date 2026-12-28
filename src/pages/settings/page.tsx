import { RiArrowLeftSLine } from "@remixicon/react";
import { Link, useLocation, useParams } from "wouter";
import { useNoSidebar } from "#components/shell/games.js";
import Sidebar from "#components/shell/sidebar.js";
import BrandMark from "#components/ui/brand.js";
import DownloadsSettings from "#pages/settings/downloads.js";
import LauncherSettings from "#pages/settings/launcher.js";
import {
	backLinkClass,
	LauncherSections,
	SettingsBody,
	SettingsSidebar,
} from "#pages/settings/shell.js";
import StorageSettings from "#pages/settings/storage.js";

/**
 * The launcher-wide sections on their own, without an instance:
 * /settings/launcher, /settings/downloads and /settings/storage, next to the launcher's
 * sidebar, which links to both. An instance's settings show the same two
 * next to its own, and the sidebar links there from an instance's page. A launcher without a sidebar (one game, one version)
 * brings the two sections and a way back to the game instead.
 */
const LauncherSettingsScreen = () => {
	const [, setLocation] = useLocation();
	const { section: param } = useParams<{ section?: string }>();
	const section =
		param === "downloads" || param === "storage" ? param : "launcher";
	const noSidebar = useNoSidebar();
	if (noSidebar === undefined) return null;

	return (
		<div className="flex h-screen flex-row font-body">
			{noSidebar ? (
				<SettingsSidebar>
					<Link to="~/apps" className={backLinkClass}>
						<RiArrowLeftSLine className="size-4 shrink-0 text-fg-faint" />
						<BrandMark imgClassName="size-7" labelClassName="text-base" />
					</Link>
					<LauncherSections
						active={section}
						// Replaces the history entry: going back leaves settings
						onSelect={(key) =>
							setLocation(`~/settings/${key}`, { replace: true })
						}
					/>
				</SettingsSidebar>
			) : (
				<Sidebar page={section === "downloads" ? "downloads" : "settings"} />
			)}
			<main className="@container flex h-full min-w-0 grow flex-col">
				<SettingsBody section={section}>
					{section === "launcher" && (
						<LauncherSettings
							onStorage={() => setLocation("~/settings/storage")}
						/>
					)}
					{section === "storage" && <StorageSettings />}
					{section === "downloads" && (
						<DownloadsSettings
							onSettings={() =>
								setLocation("~/settings/launcher?tab=downloads", {
									replace: true,
								})
							}
						/>
					)}
				</SettingsBody>
			</main>
		</div>
	);
};

export default LauncherSettingsScreen;
