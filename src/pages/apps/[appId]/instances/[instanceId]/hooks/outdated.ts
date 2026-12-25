import { useEffect, useRef, useState } from "react";
import { useLibrary } from "#components/providers/library.js";
import { useUpdates } from "#components/providers/updates.js";
import { outdatedDownloads } from "#lib/download/checksums.js";
import { entryVariant } from "#lib/instance/variants.js";
import { type LaunchTarget, trackedDownloads } from "#lib/launch/instance.js";
import type { DownloadOptions } from "#schema/download.js";

interface OutdatedOptions extends LaunchTarget {
	installed: boolean;
	downloadsIdle: boolean;
}

/** The files of an installed instance a newer version is out of. */
const useOutdated = ({
	appId,
	instanceId,
	appData,
	instanceData,
	installed,
	downloadsIdle,
}: OutdatedOptions): DownloadOptions[] => {
	const library = useLibrary();
	const { policyOf } = useUpdates();
	const never = policyOf(appId, instanceId) === "never";
	const libraryEntry = library.getEntry(appId, instanceId);
	// Kept with the instance it is of: another one's never shows for this
	const [found, setFound] = useState<{
		key: string;
		outdated: DownloadOptions[];
	}>();
	const outdated =
		found?.key === `${appId}/${instanceId}` ? found.outdated : [];
	const updateCheck = useRef(0);
	// Checked again when the registry refreshes, the entry's records change or
	// a download into the instance finished
	useEffect(() => {
		const run = ++updateCheck.current;
		const os = entryVariant(libraryEntry);
		if (!installed || !libraryEntry || !os || !downloadsIdle || never) {
			setFound(undefined);
			return;
		}
		outdatedDownloads(
			trackedDownloads(
				{ appId, instanceId, appData, instanceData },
				libraryEntry,
				os,
				libraryEntry.installPath,
			),
			libraryEntry,
		)
			.then((outdated) => {
				if (run === updateCheck.current)
					setFound({ key: `${appId}/${instanceId}`, outdated });
			})
			.catch((err) => console.warn("Checking for updates failed:", err));
	}, [
		appId,
		instanceId,
		appData,
		instanceData,
		libraryEntry,
		installed,
		downloadsIdle,
		never,
	]);

	return outdated;
};

export default useOutdated;
