import { useTranslations } from "use-intl";
import { useLibrary } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import { shownVersion } from "#lib/library/renamed.js";
import { type DownloadItem, DownloadStatus } from "#schema/download.js";

/** Everything going into one game's folder. */
interface Group {
	installDir: string;
	game: string;
	instance?: string;
	items: DownloadItem[];
}

// A patch rewrites game files: cancelling then would stop it halfway
const cancellable = (group: Group) =>
	!group.items.some((i) => i.status === DownloadStatus.Patching);

/** The queue's items by folder, in queue order: the first group is what runs now. */
const useQueueGroups = (listed: DownloadItem[]): Group[] => {
	const t = useTranslations();
	const { entries } = useLibrary();
	const { apps } = useRegistry();

	const groups: Group[] = [];
	for (const item of listed) {
		let group = groups.find((g) => g.installDir === item.installDir);
		if (!group) {
			const entry = entries.find((e) => e.installPath === item.installDir);
			const app = entry
				? apps.find((a) => a.id === entry.appId)
				: apps.find((a) =>
						a.instances.some((i) => i.version === item.instanceId),
					);
			const instance = app?.instances.find(
				(i) => i.version === item.instanceId,
			);
			group = {
				installDir: item.installDir,
				game: entry?.appName ?? app?.name ?? item.instanceId,
				instance:
					entry?.instanceName ??
					instance?.name ??
					t("version.label", {
						version: instance ? shownVersion(instance) : item.instanceId,
					}),
				items: [],
			};
			groups.push(group);
		}
		group.items.push(item);
	}
	return groups;
};

export type { Group };
export { cancellable, useQueueGroups };
