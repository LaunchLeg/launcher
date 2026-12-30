import { type ReactNode, useId, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "use-intl";
import { useLocation, useSearch } from "wouter";
import { useAuth } from "#components/providers/auth.js";
import { useProvidersInUse } from "#components/providers/registry.js";
import { PendingBar } from "#components/settings/draft.js";
import FullscreenRows from "#components/settings/fullscreen.js";
import { REVEAL_EVENT } from "#components/settings/goTo.js";
import { hasFullscreen } from "#components/shell/fullscreen.js";
import { SettingsSection } from "#components/ui/settings.js";
import { TabList, tabPanel } from "#components/ui/tabs.js";
import BRAND from "#lib/core/brand.js";
import { useCompatStatus } from "#lib/launch/compat.js";
import AboutSection from "#pages/settings/sections/about.js";
import BackgroundSection from "#pages/settings/sections/background.js";
import CloudSection from "#pages/settings/sections/cloud.js";
import CompatSections from "#pages/settings/sections/compat.js";
import DataSection from "#pages/settings/sections/data.js";
import DisplaySection from "#pages/settings/sections/display.js";
import DownloadHoursSection from "#pages/settings/sections/downloadHours.js";
import ErrorReportsSection from "#pages/settings/sections/errorReports.js";
import InstallFolderSection from "#pages/settings/sections/installFolder.js";
import { useLauncherSettings } from "#pages/settings/sections/launcherDraft.js";
import LogsSection from "#pages/settings/sections/logs.js";
import RegistriesSection from "#pages/settings/sections/registries.js";
import SaveBackupsSection from "#pages/settings/sections/saveBackups.js";
import SteamSection from "#pages/settings/sections/steam.js";
import TorrentsSection from "#pages/settings/sections/torrents.js";
import WebSection from "#pages/settings/sections/web.js";

const TABS = ["general", "downloads", "registries", "advanced"] as const;
type LauncherTab = (typeof TABS)[number];

/**
 * The open tab, kept in the address (`?tab=`): a link can open one, and going
 * back from the disk space page returns to it.
 */
const useLauncherTab = () => {
	const [location, navigate] = useLocation();
	const asked = new URLSearchParams(useSearch()).get("tab");
	const tab = TABS.find((id) => id === asked) ?? "general";
	const open = (next: LauncherTab) =>
		navigate(`${location}?tab=${next}`, { replace: true });
	return [tab, open] as const;
};

/**
 * The launcher-wide settings, on tabs: each section shows its part of one
 * draft (see sections/launcherDraft). The closed tabs stay on the page,
 * hidden, for the search and the command palette to find their settings.
 * `onStorage` opens the disk space page.
 */
const LauncherSettings = ({ onStorage }: { onStorage: () => void }) => {
	const t = useTranslations();
	const providers = useProvidersInUse();
	const auth = useAuth();
	const compat = useCompatStatus();
	const { draft, limits, waiting, applying, apply } = useLauncherSettings(
		compat.linux,
	);
	const base = useId();
	const [tab, openTab] = useLauncherTab();
	const page = useRef<HTMLDivElement>(null);

	// A setting that is gone to opens its tab first, to be scrolled to
	useLayoutEffect(() => {
		const element = page.current;
		if (!element) return;
		const reveal = (event: Event) => {
			const panel = (event.target as HTMLElement).closest<HTMLElement>(
				"[data-tab]",
			);
			const next = TABS.find((id) => id === panel?.dataset.tab);
			if (next && next !== tab) flushSync(() => openTab(next));
		};
		element.addEventListener(REVEAL_EVENT, reveal);
		return () => element.removeEventListener(REVEAL_EVENT, reveal);
	});

	const labels: Record<LauncherTab, string> = {
		general: t("settings.tabs.general"),
		downloads: t("settings.tabs.downloads"),
		registries: t("settings.launcher.registry.header"),
		advanced: t("settings.sections.advanced"),
	};
	const panels: Record<LauncherTab, ReactNode> = {
		general: (
			<>
				<DisplaySection draft={draft} />
				{hasFullscreen && (
					<SettingsSection title={t("fullscreen.settings.group")}>
						<FullscreenRows />
					</SettingsSection>
				)}
				<BackgroundSection draft={draft} />
				{BRAND.cloud && <CloudSection />}
				<AboutSection draft={draft} />
			</>
		),
		downloads: (
			<>
				<InstallFolderSection draft={draft} onStorage={onStorage} />
				<DownloadHoursSection />
				{/* Each download provider's settings, only where an added registry
				    uses it (see useProvidersInUse). Steam's also while signed in:
				    signing out has no other place. */}
				{(providers.has("steam") || auth.account) && (
					<SteamSection draft={draft} />
				)}
				{providers.has("torrent") && <TorrentsSection draft={draft} />}
				{/* Also what a site's page or a release leads to. Shown too while its
				    limit is set: a mod the user adds from an address keeps to it,
				    whatever the registries use. */}
				{(providers.has("http") || limits.http !== undefined) && (
					<WebSection draft={draft} />
				)}
			</>
		),
		registries: <RegistriesSection draft={draft} />,
		advanced: (
			<>
				<SaveBackupsSection />
				<CompatSections draft={draft} compat={compat} />
				<DataSection />
				<LogsSection />
				<ErrorReportsSection />
			</>
		),
	};

	return (
		<div ref={page} className="flex flex-col gap-5">
			<TabList
				base={base}
				label={t("settings.tabs.launcher")}
				value={tab}
				onChange={openTab}
				tabs={TABS.map((id) => ({ id, label: labels[id] }))}
			/>
			{TABS.map((id) => (
				<div
					key={id}
					{...(id === tab && tabPanel(base, id))}
					data-tab={id}
					hidden={id !== tab}
					className="flex min-w-0 flex-col gap-6"
				>
					{panels[id]}
				</div>
			))}

			<PendingBar
				count={waiting}
				applying={applying}
				onDiscard={draft.discard}
				onApply={apply}
			/>
		</div>
	);
};

export default LauncherSettings;
