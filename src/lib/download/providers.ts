import { allTasks } from "#lib/tasks/resolve.js";
import { registryApps } from "#lib/tools/core.js";
import {
	type DownloadConfig,
	type InstanceDetails,
	isDownloadTask,
	type RegistryDetails,
} from "#schema/registry.js";

/** What downloads a source's files. Each has settings of its own. */
type Provider = "steam" | "torrent" | "http";

// A site's page, a release, a build and a request only lead to a file, which then
// comes over HTTP like one a registry gives the address of
const PROVIDERS: Record<DownloadConfig["source"], Provider> = {
	steam: "steam",
	torrent: "torrent",
	https: "http",
	page: "http",
	release: "http",
	request: "http",
	actions: "http",
};

/**
 * Everything a registry lists to download, for any variant and option: for
 * instances, mods and mod versions. The registry's own objects.
 */
const registryDownloads = (
	registry: Pick<RegistryDetails, "apps" | "tools">,
): DownloadConfig[] =>
	registryApps(registry)
		.flatMap((app) => [
			...app.instances.flatMap((instance) => allTasks([instance.tasks])),
			...(app.mods ?? []).flatMap((mod) =>
				allTasks([
					mod.tasks,
					...(mod.versions ?? []).map((version) => version.tasks ?? []),
				]),
			),
		])
		.filter(isDownloadTask);

/** What a version can be downloaded with, any option of its choices included. */
const instanceProviders = ({
	tasks,
}: Pick<InstanceDetails, "tasks">): Provider[] => [
	...new Set(
		allTasks([tasks])
			.filter(isDownloadTask)
			.map(({ source }) => PROVIDERS[source]),
	),
];

/**
 * The providers that can come up, so whose settings are worth showing: what
 * the added registries download with. Installing, verifying and updating
 * all download what a registry lists now.
 */
const providersInUse = (
	registries: Pick<RegistryDetails, "apps">[],
): ReadonlySet<Provider> =>
	new Set(
		registries
			.flatMap(registryDownloads)
			.map((download) => PROVIDERS[download.source]),
	);

export type { Provider };
export { instanceProviders, providersInUse, registryDownloads };
