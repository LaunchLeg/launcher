import { useTranslations } from "use-intl";
import { useAuth } from "#components/providers/auth.js";
import { useProvidersInUse } from "#components/providers/registry.js";
import { PendingBar } from "#components/settings/draft.js";
import FullscreenRows from "#components/settings/fullscreen.js";
import { hasFullscreen } from "#components/shell/fullscreen.js";
import { SettingsSection } from "#components/ui/settings.js";
import { useCompatStatus } from "#lib/launch/compat.js";
import AboutSection from "#pages/settings/sections/about.js";
import BackgroundSection from "#pages/settings/sections/background.js";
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

/**
 * The launcher-wide settings: each section shows its part of one draft (see
 * sections/launcherDraft). `onStorage` opens the disk space page.
 */
const LauncherSettings = ({ onStorage }: { onStorage: () => void }) => {
	const t = useTranslations();
	const providers = useProvidersInUse();
	const auth = useAuth();
	const compat = useCompatStatus();
	const { draft, limits, waiting, applying, apply } = useLauncherSettings(
		compat.linux,
	);

	return (
		<div className="flex flex-col gap-6">
			<DisplaySection draft={draft} />
			{hasFullscreen && (
				<SettingsSection title={t("fullscreen.settings.group")}>
					<FullscreenRows />
				</SettingsSection>
			)}
			<BackgroundSection draft={draft} />
			<InstallFolderSection draft={draft} onStorage={onStorage} />
			<SaveBackupsSection />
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

			<CompatSections draft={draft} compat={compat} />
			<RegistriesSection draft={draft} />
			<DataSection />
			<LogsSection />
			<ErrorReportsSection />
			<AboutSection draft={draft} />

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
