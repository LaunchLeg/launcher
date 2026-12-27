import { useState } from "react";
import { useTranslations } from "use-intl";
import { useDownload } from "#components/providers/download.js";
import { useUpdates } from "#components/providers/updates.js";
import Tabs from "#components/ui/tabs.js";
import { useDownloadActivity } from "#lib/download/activity.js";
import AfterDownloadsSection from "#pages/settings/sections/afterDownloads.js";
import ActivitySections from "#pages/settings/sections/downloadActivity.js";
import DrivesSection from "#pages/settings/sections/drives.js";
import HistorySection from "#pages/settings/sections/history.js";
import QueueSection from "#pages/settings/sections/queue/index.js";
import SeedingSection from "#pages/settings/sections/seeding.js";
import UpdatesSection from "#pages/settings/sections/updates.js";
import { isPending } from "#schema/download.js";

/** The queue, how fast it goes, and where it goes to. */
const Queue = ({ onSettings }: { onSettings: () => void }) => {
	const { downloadState, holdOf } = useDownload();
	const { points, stats, itemRates } = useDownloadActivity();

	const pending = downloadState.filter(isPending);
	const active = pending.some((i) => !holdOf(i));

	return (
		<div className="flex flex-col gap-6">
			<QueueSection rates={itemRates} />
			{/* Figures and charts only while there is something to show */}
			{active && (
				<ActivitySections pending={pending} points={points} stats={stats} />
			)}
			<SeedingSection />
			<DrivesSection pending={pending} stats={stats} />
			<AfterDownloadsSection onSettings={onSettings} />
		</div>
	);
};

type DownloadsTab = "queue" | "updates" | "history";

/**
 * The Downloads page: what runs now, what has an update, and what came
 * lately. When downloads run is up to the launcher's settings, which
 * `onSettings` opens.
 */
const DownloadsSettings = ({ onSettings }: { onSettings: () => void }) => {
	const t = useTranslations();
	const { updates } = useUpdates();
	const { downloadState } = useDownload();
	// The sidebar counts the updates while the queue is empty
	const [tab, setTab] = useState<DownloadsTab>(() =>
		updates.length && !downloadState.length ? "updates" : "queue",
	);

	return (
		<Tabs<DownloadsTab>
			label={t("settings.downloads.tabs.label")}
			value={tab}
			onChange={setTab}
			className="gap-5"
			tabs={[
				{ id: "queue", label: t("settings.downloads.queue.title") },
				{
					id: "updates",
					label: t("updates.title"),
					badge: updates.length || undefined,
				},
				{ id: "history", label: t("settings.downloads.history.title") },
			]}
		>
			{tab === "queue" && <Queue onSettings={onSettings} />}
			{tab === "updates" && <UpdatesSection />}
			{tab === "history" && <HistorySection />}
		</Tabs>
	);
};

export default DownloadsSettings;
