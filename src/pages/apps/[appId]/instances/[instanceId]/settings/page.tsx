import {
	RiApps2Fill,
	RiApps2Line,
	RiArrowLeftSLine,
	RiFolderTransferLine,
	RiHardDrive3Fill,
	RiHardDrive3Line,
	RiPuzzle2Fill,
	RiPuzzle2Line,
} from "@remixicon/react";
import { useTranslations } from "use-intl";
import { Link, useLocation, useParams } from "wouter";
import { useDownload } from "#components/providers/download.js";
import { useInstance } from "#components/providers/instance.js";
import { draftScope, useHasDraft } from "#components/settings/draft.js";
import Button from "#components/ui/button.js";
import AppLogo from "#components/ui/logo.js";
import { Notice } from "#components/ui/settings.js";
import { shownVersion } from "#lib/library/renamed.js";
import { instanceMods } from "#lib/mods/enabled.js";
import { hasModsSection } from "#lib/mods/local.js";
import { isSection, type SettingsSection } from "#lib/system/links.js";
import { TOOL_VERSION } from "#lib/tools/core.js";
import InstanceSettings from "#pages/apps/[appId]/instances/[instanceId]/settings/instance.js";
import ModsSettings from "#pages/apps/[appId]/instances/[instanceId]/settings/mods/index.js";
import InstanceLayout from "#pages/apps/[appId]/layout.js";
import AppSettingsSection from "#pages/apps/[appId]/settings/app.js";
import DownloadsSettings from "#pages/settings/downloads.js";
import LauncherSettings from "#pages/settings/launcher.js";
import {
	backLinkClass,
	LauncherSections,
	NavItem,
	type NavItemProps,
	SettingsBody,
	SettingsSidebar,
	useSectionLabels,
} from "#pages/settings/shell.js";
import StorageSettings from "#pages/settings/storage.js";
import { isPending } from "#schema/download.js";

// An instance's settings: its own sections, its app's, and the launcher-wide
// ones. The open section is part of the route (settings/<section>), so a
// link can open one.

const SettingsScreen = () => {
	const [, setLocation] = useLocation();
	const {
		appId,
		instanceId,
		section: param,
	} = useParams<{
		appId: string;
		instanceId: string;
		section?: string;
	}>();
	const section: SettingsSection =
		param && isSection(param) ? param : "instance";
	// Replaces the history entry: going back leaves settings, not the last
	// section
	const select = (key: SettingsSection) =>
		setLocation(`/settings/${key}`, { replace: true });
	const t = useTranslations();
	const labels = useSectionLabels(true);

	// The Mods section shows up when the registry offers mods for this
	// instance's variant, or the instance is in the library and the brand lets
	// the user add mods of their own to it
	const { appData, instanceData, entry } = useInstance(appId, instanceId);
	const mods = instanceMods(appData, instanceData, entry);
	const hasMods = hasModsSection({
		registryMods: mods.registryMods,
		inLibrary: !!entry && !entry.own,
	});
	// Nothing about its files can change while they move
	const { downloadState } = useDownload();
	const moving = downloadState.some(
		(item) =>
			item.moveTo && isPending(item) && item.installDir === entry?.installPath,
	);
	const active = section === "mods" && !hasMods ? "instance" : section;
	// Unapplied changes stay with their section while another one is open
	const pendingIn = {
		instance: useHasDraft(draftScope(appId, instanceId, "instance")),
		mods: useHasDraft(draftScope(appId, instanceId, "mods")),
		app: useHasDraft(draftScope(appId, instanceId, "app")),
	};

	const modCount = mods.registryMods + mods.localMods;
	const versionLabel = entry?.own
		? t("library.own.label")
		: t("version.label", {
				version: instanceData ? shownVersion(instanceData) : instanceId,
			});
	const versionName =
		instanceData?.name === appData?.name ? undefined : instanceData?.name;

	const item = (
		key: keyof typeof pendingIn,
		[icon, activeIcon]: [NavItemProps["icon"], NavItemProps["activeIcon"]],
		meta?: string,
	) => (
		<NavItem
			label={labels[key]}
			icon={icon}
			activeIcon={activeIcon}
			active={active === key}
			onSelect={() => select(key)}
			meta={meta}
			pending={pendingIn[key]}
		/>
	);

	const sidebar = (
		<SettingsSidebar>
			<Link
				// The instance page: routes here are relative to it
				to="/"
				className={backLinkClass}
			>
				<RiArrowLeftSLine className="size-4 shrink-0 text-fg-faint" />
				{appData && (
					<AppLogo
						src={appData.assets.logo}
						cover={appData.assets.card}
						name={appData.name}
						className="size-8"
					/>
				)}
				<div className="flex min-w-0 flex-col">
					<span className="truncate text-sm leading-5 font-medium text-fg">
						{appData?.name ?? `v${instanceId}`}
					</span>
					<span className="truncate text-xs leading-4 text-fg-faint tabular-nums">
						{instanceId === TOOL_VERSION
							? t("version.tool")
							: versionName
								? `${versionName}, ${versionLabel}`
								: versionLabel}
					</span>
				</div>
			</Link>
			<div className="flex flex-col gap-0.5">
				{item("instance", [RiHardDrive3Line, RiHardDrive3Fill])}
				{hasMods &&
					item(
						"mods",
						[RiPuzzle2Line, RiPuzzle2Fill],
						// None yet: the section is where the user adds their own
						modCount ? `${mods.enabled.length}/${modCount}` : undefined,
					)}
			</div>
			{appData && (
				<div className="flex flex-col gap-0.5">
					<span className="truncate px-2.5 pb-1 text-xs text-fg-faint">
						{appData.name}
					</span>
					{item("app", [RiApps2Line, RiApps2Fill])}
				</div>
			)}
			<LauncherSections inGame active={active} onSelect={select} />
		</SettingsSidebar>
	);

	return (
		<InstanceLayout sidebar={sidebar}>
			<SettingsBody section={active} inGame>
				{moving && (active === "instance" || active === "mods") && (
					<Notice
						icon={<RiFolderTransferLine />}
						action={
							<Button size="sm" onClick={() => select("downloads")}>
								{t("move.progress")}
							</Button>
						}
					>
						{t("move.in_progress")}
					</Notice>
				)}
				{active === "instance" && !moving && <InstanceSettings />}
				{active === "mods" && !moving && <ModsSettings />}
				{active === "app" && <AppSettingsSection />}
				{active === "launcher" && (
					<LauncherSettings onStorage={() => select("storage")} />
				)}
				{active === "storage" && <StorageSettings />}
				{active === "downloads" && (
					<DownloadsSettings
						onSettings={() =>
							setLocation("/settings/launcher?tab=downloads", { replace: true })
						}
					/>
				)}
			</SettingsBody>
		</InstanceLayout>
	);
};

export default SettingsScreen;
