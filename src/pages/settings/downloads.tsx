import { useDownload } from "#components/providers/download.js";
import { useDownloadActivity } from "#lib/download/activity.js";
import ActivitySections from "#pages/settings/sections/downloadActivity.js";
import DownloadHoursSection from "#pages/settings/sections/downloadHours.js";
import DrivesSection from "#pages/settings/sections/drives.js";
import QueueSection from "#pages/settings/sections/queue/index.js";
import SeedingSection from "#pages/settings/sections/seeding.js";
import UpdatesSection from "#pages/settings/sections/updates.js";
import { isPending } from "#schema/download.js";

/** The Downloads page: the queue, how fast it goes, and where it goes to. */
const DownloadsSettings = () => {
	const { downloadState, holdOf } = useDownload();
	const { points, stats, itemRates } = useDownloadActivity();

	const pending = downloadState.filter(isPending);
	const active = pending.some((i) => !holdOf(i));

	return (
		<div className="flex flex-col gap-6">
			<UpdatesSection />
			<QueueSection rates={itemRates} />
			{/* Figures and charts only while there is something to show */}
			{active && (
				<ActivitySections pending={pending} points={points} stats={stats} />
			)}
			<DownloadHoursSection />
			<SeedingSection />
			<DrivesSection pending={pending} stats={stats} />
		</div>
	);
};

export default DownloadsSettings;
